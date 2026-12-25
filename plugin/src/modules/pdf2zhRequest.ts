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
    responsesBridge?: ProviderSnapshot;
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
        translatesPdf && config.failoverPlan !== null ? resolved : null;
    const apiType = provider?.apiType;
    const usesCustomChat = apiType === "openai-compatible";
    const native = apiType && !usesCustomChat;
    if (native && !translatesPdf) {
        // The Server validates the selected service even for PDF-only jobs.
        requestBody.next_service = "bing";
    } else if (provider) {
        // Do not strip RPM from the caller's snapshot.
        const { rpm: _rpm, ...withoutRpm } = provider;
        requestBody.llm_api = plan ? provider : withoutRpm;
    }

    const requestedTableMode = tableMode;
    const wantsFlashPatch = needsDeepSeekFlashPatch(requestBody.llm_api);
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
    let responsesBridge: ProviderSnapshot | undefined;
    if (
        wantsNativeProtocol &&
        (!Array.isArray(capabilities.llmApiProtocols) ||
            !capabilities.llmApiProtocols.includes(apiType))
    ) {
        if (
            apiType !== "openai-responses" ||
            !isLoopbackServer(config.serverUrl) ||
            resolved.length !== 1
        ) {
            throw new FileProcessingError(
                getString("custom-service-protocol-server-required"),
            );
        }
        responsesBridge = provider;
        // Only the temporary, local credentials may be sent to an old Server.
        delete requestBody.llm_api;
        requestBody.next_service = "openailiked";
    }
    if (wantsFlashPatch && !supportsDeepSeekFlashPatch(capabilities)) {
        throw new FileProcessingError(
            getString("operation-error-flash-server"),
        );
    }
    if (!requestedTableMode) return { requestBody, responsesBridge };
    const tableFallback = !supportsTableMode(requestedTableMode, capabilities);
    if (!tableFallback) requestBody.tableMode = requestedTableMode;
    return { requestBody, tableFallback, responsesBridge };
}
