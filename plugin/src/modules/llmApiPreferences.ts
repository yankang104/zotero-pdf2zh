import { getPref, setPref } from "../utils/prefs";
import { llmApiManager, type LLMApiData } from "./llmApiManager";
import {
    failoverCandidates,
    providerSnapshot,
    type ProviderSnapshot,
} from "./pdf2zhFailover";

export function ensureLLMApiCache() {
    if (!addon.data.llmApis) {
        addon.data.llmApis = {
            map: new Map<string, LLMApiData>(),
            cachedKeys: [],
        };
    }
}

// 更新 LLM API 缓存键列表
function updateCachedLLMApiKeys() {
    if (!addon.data.llmApis) return;
    addon.data.llmApis.cachedKeys = Array.from(addon.data.llmApis.map.keys());
}

// The table and manager share row objects so activation changes reach both.
function cacheLLMApi(api: LLMApiData) {
    llmApiManager.updateLLMApi(api);
    addon.data.llmApis.map.set(api.key, api);
}

function clearLLMApiCache() {
    addon.data.llmApis.map.clear();
    llmApiManager.clear();
    updateCachedLLMApiKeys();
}

export function saveLLMApi(api: LLMApiData) {
    cacheLLMApi(api);
    saveLLMApisToPrefs();
}

export function removeLLMApis(keys: string[]) {
    const sharedServices = new Set<string>();
    for (const key of keys) {
        const api = llmApiManager.getLLMApi(key);
        // Custom protocols use a per-job configuration. Their display names can
        // coincide with built-ins on servers that only accept a service name.
        if (api?.service && (api.apiType ?? "") === "")
            sharedServices.add(api.service);
        llmApiManager.deleteLLMApi(key);
        addon.data.llmApis.map.delete(key);
    }
    saveLLMApisToPrefs();
    return sharedServices;
}

export function toggleLLMApi(key: string) {
    const api = llmApiManager.getLLMApi(key);
    if (!api) return;
    if (api.activate) llmApiManager.deactivateLLMApi(key);
    else llmApiManager.activateLLMApi(key);
    saveLLMApisToPrefs();
    return api;
}

export function pinLLMApi(key: string): boolean {
    const rows = llmApiManager.getAllLLMApis();
    const index = rows.findIndex((api) => api.key === key);
    if (index === -1) return false;
    const [pinned] = rows.splice(index, 1);
    clearLLMApiCache();
    cacheLLMApi(pinned);
    rows.forEach(cacheLLMApi);
    saveLLMApisToPrefs();
    return true;
}

// 保存 LLM APIs 到偏好设置
function saveLLMApisToPrefs() {
    updateCachedLLMApiKeys();
    setPref(
        "llmApis",
        JSON.stringify(Array.from(addon.data.llmApis.map.values())),
    );
}

function migrateLegacyDeepSeekConfig(llmApi: LLMApiData): boolean {
    if (llmApi.service !== "deepseek") return false;
    if (
        llmApi.model !== "deepseek-chat" &&
        llmApi.model !== "deepseek-reasoner"
    ) {
        return false;
    }

    llmApi.model = "deepseek-v4-flash";
    llmApi.extraData = llmApi.extraData || {};

    // Retired names only identify saved data to migrate. Do not infer a new
    // thinking choice from them; preserve an explicit choice or default off.
    if (!("deepseek_thinking_mode" in llmApi.extraData)) {
        llmApi.extraData.deepseek_thinking_mode = "disabled";
        delete llmApi.extraData.deepseek_reasoning_effort;
    }
    return true;
}

// 从偏好设置加载 LLM APIs
export function loadLLMApisFromPrefs() {
    // Empty or invalid preferences must not leave a previously active key usable.
    ensureLLMApiCache();
    clearLLMApiCache();
    const llmApisJson = getPref("llmApis");
    if (!llmApisJson || typeof llmApisJson !== "string") {
        ztoolkit.log("No valid data found in prefs");
        return;
    }
    try {
        const llmApisArray = JSON.parse(llmApisJson);
        if (Array.isArray(llmApisArray)) {
            let migratedLegacyDeepSeek = false;
            // 加载数据到addon.data.llmApis和llmApiManager
            llmApisArray.forEach((llmApi: LLMApiData) => {
                if (llmApi.key && llmApi.service) {
                    if (migrateLegacyDeepSeekConfig(llmApi)) {
                        migratedLegacyDeepSeek = true;
                    }
                    // 为旧数据设置默认值
                    if (llmApi.activate === undefined) {
                        llmApi.activate = false;
                    }
                    if (!llmApi.extraData) {
                        llmApi.extraData = {};
                    }
                    cacheLLMApi(llmApi);
                }
            });
            updateCachedLLMApiKeys();
            if (migratedLegacyDeepSeek) {
                saveLLMApisToPrefs();
                ztoolkit.log(
                    "Migrated retired DeepSeek aliases to DeepSeek V4 Flash",
                );
            }
        } else {
            ztoolkit.log("Parsed data is not an array");
        }
    } catch (error) {
        clearLLMApiCache();
        // JSON parser errors can quote input containing credentials.
        ztoolkit.log(
            "Error loading LLM APIs from prefs:",
            error instanceof Error ? error.name : "Unknown error",
        );
    }
    ztoolkit.log(
        "LLM API configuration count:",
        addon.data.llmApis?.map.size ?? 0,
    );
}

export function getActiveProvider(service: string): ProviderSnapshot | null {
    loadLLMApisFromPrefs();
    const api = llmApiManager.getActiveLLMApiByService(service);
    return api ? providerSnapshot(api) : null;
}

export function getProviderCandidates(service: string): ProviderSnapshot[] {
    loadLLMApisFromPrefs();
    const { primary, backups } = failoverCandidates(
        service,
        llmApiManager.getAllLLMApis(),
    );
    // Never silently promote a backup when the selected service is missing.
    return primary ? [primary, ...backups].map(providerSnapshot) : [];
}
