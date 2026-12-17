import { getString } from "../utils/locale";
import { resolveApiBaseUrl } from "./llmApiUrl";
import { supportsFailover, type ProviderSnapshot } from "./pdf2zhFailover";
import {
    needsDeepSeekFlashPatch,
    supportsDeepSeekFlashPatch,
} from "./pdf2zhDeepSeekFlash";
import {
    FileProcessingError,
    isLoopbackServer,
    type ServerCapabilities,
} from "./pdf2zhServerErrors";
import { supportsTableMode } from "./pdf2zhTableMode";
import type { ServerConfig } from "./pdf2zhTypes";
import { wenyiModelOptions } from "./wenyiConfig";

export function checkProviders(
    plan: ProviderSnapshot[] | null | undefined,
    capabilities: ServerCapabilities,
) {
    if (
        plan?.some((api) => api.rpm !== undefined) &&
        capabilities.llmRpm !== true
    ) {
        throw new FileProcessingError(getString("operation-error-rpm-server"));
    }
    if (!plan || plan.length < 2) return;
    if (!supportsFailover(plan, capabilities)) {
        throw new FileProcessingError(
            getString("operation-error-failover-server"),
        );
    }
    if (
        plan.some(needsDeepSeekFlashPatch) &&
        !supportsDeepSeekFlashPatch(capabilities)
    ) {
        throw new FileProcessingError(
            getString("operation-error-flash-server"),
        );
    }
}

interface RequestInput {
    fileData: { fileName: string; base64: string };
    config: ServerConfig;
    translatesPdf: boolean;
    providers: ProviderSnapshot[];
}

interface PdfRequest {
    requestBody: Record<string, unknown>;
    // No table option: leave the server's existing notice state alone.
    tableFallback?: boolean;
}

// Return null only when a direct submission needs a health query. The caller
// retries construction with the same snapshots, never a second preference read.
export function buildPdfRequest(
    input: RequestInput,
    capabilities: ServerCapabilities,
): PdfRequest;
export function buildPdfRequest(
    input: RequestInput,
    capabilities?: ServerCapabilities,
): PdfRequest | null;
export function buildPdfRequest(
    { fileData, config, translatesPdf, providers }: RequestInput,
    capabilities?: ServerCapabilities,
): PdfRequest | null {
    const {
        recoverableJobs: _jobs,
        serverCapabilities: _caps,
        failoverPlan: _plan,
        layoutLibraryId,
        tableMode,
        ...requestConfig
    } = config;
    const requestBody: Record<string, unknown> = {
        fileName: fileData.fileName,
        fileContent: fileData.base64,
        ...requestConfig,
        asyncJob: true,
    };
    if (
        translatesPdf &&
        config.engine === "pdf2zh_next" &&
        !config.accountPool &&
        isLoopbackServer(config.serverUrl) &&
        Number.isSafeInteger(layoutLibraryId) &&
        (layoutLibraryId ?? 0) > 0
    ) {
        requestBody.layoutLibraryId = layoutLibraryId;
    }
    if (config.accountPool) {
        if (
            !isLoopbackServer(config.serverUrl) ||
            (capabilities && capabilities.accountPool !== true) ||
            config.engine !== "pdf2zh_next" ||
            !translatesPdf ||
            !Number.isSafeInteger(config.accountPool.libraryId) ||
            (config.accountPool.libraryId ?? 0) < 1
        ) {
            throw new FileProcessingError(
                getString("operation-error-pool-server"),
            );
        }
        if (!capabilities) return null;
        if (config.accountPool.ids && capabilities.multiAccountPool !== true) {
            throw new FileProcessingError(
                getString("operation-error-pool-upgrade"),
            );
        }
    }
    const resolved = config.accountPool
        ? []
        : translatesPdf
          ? providers.map((api) => ({
                ...api,
                apiUrl: resolveApiBaseUrl(api, "translation"),
            }))
          : providers;
    const [provider] = resolved;
    const plan =
        config.engine === "pdf2zh_next" &&
        translatesPdf &&
        config.failoverPlan !== null
            ? resolved
            : null;
    if (config.engine === "wenyi") {
        if (
            provider?.service !== "deepseek" ||
            typeof provider.apiKey !== "string" ||
            !provider.apiKey.trim()
        ) {
            throw new FileProcessingError(
                getString("operation-error-wenyi-key-required"),
            );
        }
        // Only authentication and the two shared thinking controls apply.
        requestBody.wenyi = {
            ...config.wenyi,
            model: wenyiModelOptions(provider.extraData),
        };
        requestBody.llm_api = {
            service: "deepseek",
            apiKey: provider.apiKey.trim(),
        };
        return { requestBody };
    }

    const apiType = provider?.apiType;
    const usesCustomChat = apiType === "openai-compatible";
    const native = apiType && !usesCustomChat;
    if (native && !translatesPdf) {
        // The Server validates the selected service even for PDF-only jobs.
        requestBody[config.engine === "pdf2zh" ? "service" : "next_service"] =
            "bing";
    } else if (provider) {
        if (native && config.engine !== "pdf2zh_next") {
            throw new FileProcessingError(
                getString("custom-service-protocol-engine-required"),
            );
        }
        // Do not strip RPM from the caller's snapshot.
        const { rpm: _rpm, ...withoutRpm } = provider;
        requestBody.llm_api = plan ? provider : withoutRpm;
    }

    const requestedTableMode = config.engine === "pdf2zh_next" && tableMode;
    const wantsFlashPatch =
        config.engine === "pdf2zh_next" &&
        needsDeepSeekFlashPatch(requestBody.llm_api);
    const wantsNativeProtocol = native && translatesPdf;
    const needsCapabilities =
        (plan && (plan.length > 1 || plan[0]?.rpm !== undefined)) ||
        requestedTableMode ||
        wantsFlashPatch ||
        usesCustomChat ||
        wantsNativeProtocol;
    if (!needsCapabilities) return { requestBody };
    if (!capabilities) return null;
    checkProviders(plan, capabilities);
    if (plan && plan.length > 1) {
        requestBody.llm_failover = true;
        requestBody.llm_fallbacks = plan.slice(1);
    }
    if (usesCustomChat && capabilities.customServices !== true) {
        throw new FileProcessingError(
            getString("custom-service-server-required"),
        );
    }
    if (
        wantsNativeProtocol &&
        (!Array.isArray(capabilities.llmApiProtocols) ||
            !capabilities.llmApiProtocols.includes(apiType))
    ) {
        throw new FileProcessingError(
            getString("custom-service-protocol-server-required"),
        );
    }
    if (wantsFlashPatch && !supportsDeepSeekFlashPatch(capabilities)) {
        throw new FileProcessingError(
            getString("operation-error-flash-server"),
        );
    }
    if (!requestedTableMode) return { requestBody };
    const tableFallback = !supportsTableMode(requestedTableMode, capabilities);
    if (!tableFallback) requestBody.tableMode = requestedTableMode;
    return { requestBody, tableFallback };
}
