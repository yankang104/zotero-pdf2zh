import type { LLMApiData } from "./llmApiManager";
import type { ServerCapabilities } from "./pdf2zhServerErrors";

// Only model adapters supported by Next's failover runner belong here.
const aliases = new Map([
    ["openailiked", "openaicompatible"],
    ["AliyunDashScope", "aliyundashscope"],
    ["ModelScope", "modelscope"],
    ["silicon", "siliconflow"],
    ["azure-openai", "azureopenai"],
]);
const builtins = new Set([
    ...aliases.values(),
    "deepseek",
    "openai",
    "gemini",
    "zhipu",
    "grok",
    "groq",
    "ollama",
    "xinference",
]);
const protocols = new Set([
    "openai-compatible",
    "openai-responses",
    "anthropic-messages",
]);

// Only Next adapters whose requests and retries share the same limiter.
const rpmEngines = new Set([
    "openai",
    "openaicompatible",
    "aliyundashscope",
    "deepseek",
    "modelscope",
    "zhipu",
    "gemini",
    "grok",
    "groq",
]);
export const rpmServices = [...rpmEngines, ...aliases.keys()].filter(
    (service) => rpmEngines.has(engineName({ service })),
);

type Exclusion = "disabled" | "incomplete" | "incompatible";

function engineName(api: Pick<LLMApiData, "service" | "apiType">) {
    return api.apiType
        ? "openaicompatible"
        : (aliases.get(api.service) ?? api.service);
}

function configured(value: unknown): value is string {
    return (
        typeof value === "string" &&
        !["", "null", "none"].includes(value.trim().toLowerCase())
    );
}

function validEndpoint(value: string) {
    try {
        const URLConstructor =
            typeof URL === "undefined" ? ztoolkit.getGlobal("URL") : URL;
        const url = new URLConstructor(value.trim());
        return (
            /^https?:\/\//i.test(value.trim()) &&
            !!url.hostname &&
            !url.username &&
            !url.password &&
            url.port !== "0"
        );
    } catch {
        return false;
    }
}

function exclusion(api: LLMApiData): Exclusion | undefined {
    if (api.activate !== true) return "disabled";
    const engine = engineName(api);
    if (
        (api.apiType ? !protocols.has(api.apiType) : !builtins.has(engine)) ||
        typeof api.service !== "string" ||
        api.service.includes("://") ||
        /\p{C}/u.test(api.service)
    ) {
        return "incompatible";
    }
    const local = engine === "ollama" || engine === "xinference";
    const needsHost =
        local || engine === "openaicompatible" || engine === "azureopenai";
    if (
        !configured(api.service) ||
        !configured(api.model) ||
        (!local && !configured(api.apiKey)) ||
        (needsHost && !configured(api.apiUrl)) ||
        (api.apiUrl && !validEndpoint(api.apiUrl)) ||
        (api.extraData &&
            (typeof api.extraData !== "object" || Array.isArray(api.extraData)))
    )
        return "incomplete";
}

/** Preferences and requests must agree on the order and excluded entries. */
export function failoverCandidates(
    selected: string,
    entries: Iterable<LLMApiData>,
) {
    let primary: LLMApiData | undefined;
    const backups: LLMApiData[] = [];
    const excluded: { api: LLMApiData; reason: Exclusion }[] = [];
    for (const api of entries) {
        const reason = exclusion(api);
        if (reason) excluded.push({ api, reason });
        else if (api.service === selected) primary = api;
        else backups.push(api);
    }
    return { primary, backups, excluded };
}

export function providerSnapshot(api: LLMApiData) {
    const rpm = api.rpm;
    const supportsRpm = api.apiType
        ? protocols.has(api.apiType)
        : rpmServices.includes(api.service);
    // Keep the editor's native OpenAI fields intact when switching protocols.
    const extraData = JSON.parse(JSON.stringify(api.extraData || {}));
    if (api.service === "openai" && api.apiType === "openai-responses") {
        for (const field of [
            "timeout",
            "temperature",
            "send_temperature",
            "send_temprature",
            "enable_json_mode",
            "reasoning_effort",
            "send_reasoning_effort",
        ]) {
            const key = `openai_${field}`;
            if (!Object.hasOwn(extraData, key)) continue;
            const target = `openai_compatible_${field.replace("temprature", "temperature")}`;
            extraData[target] ??= extraData[key];
            delete extraData[key];
        }
    }
    return {
        service: api.service,
        model: api.model,
        apiType: api.apiType,
        configMode: "replace" as const,
        apiUrl: api.apiUrl || "",
        apiKey: api.apiKey || "",
        ...(supportsRpm &&
            rpm !== undefined &&
            Number.isSafeInteger(rpm) &&
            rpm > 0 && { rpm }),
        // Entries originate from JSON preferences. Copy nested parameters too.
        extraData,
    };
}

export type ProviderSnapshot = ReturnType<typeof providerSnapshot>;

export function supportsFailover(
    apis: ProviderSnapshot[],
    caps: ServerCapabilities,
) {
    const services = caps.llmFailoverServices;
    if (
        caps.llmFailover !== true ||
        !Array.isArray(services) ||
        !services.every((service) => typeof service === "string")
    )
        return false;
    return apis.every((api) => {
        if (
            !services.includes(engineName(api)) &&
            (api.apiType || !services.includes(api.service))
        )
            return false;
        if (api.apiType === "openai-compatible" && caps.customServices !== true)
            return false;
        if (!api.apiType) return true;
        return (
            Array.isArray(caps.llmApiProtocols) &&
            caps.llmApiProtocols.includes(api.apiType)
        );
    });
}
