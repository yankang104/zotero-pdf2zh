import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import type { LLMApiData } from "../src/modules/llmApiManager.ts";
import * as apiUrl from "../src/modules/llmApiUrl.ts";
import * as failover from "../src/modules/pdf2zhFailover.ts";

const source = fs.readFileSync(
    new URL("../src/modules/preferenceScript.ts", import.meta.url),
    "utf8",
);
const body = source.slice(
    source.indexOf("function updateServiceConfigHint()"),
    source.indexOf("function refreshServiceOptions("),
);
function visible(
    service: string,
    api?: { activate: boolean; apiKey: string },
    engine = "pdf2zh_next",
) {
    const hint = { style: { display: "" } };
    const prefs = { engine, service, next_service: service };
    const context = vm.createContext({
        addon: {
            data: {
                prefs: { window: { document: { getElementById: () => hint } } },
            },
        },
        config: { addonRef: "pdf2zh" },
        getPref: (key: string) => prefs[key],
        llmApiManager: {
            getActiveLLMApiByService: (name: string) =>
                name === service && api?.activate ? api : undefined,
        },
    });
    vm.runInContext(
        ts.transpileModule(body + "\nupdateServiceConfigHint();", {})
            .outputText,
        context,
    );
    return hint.style.display === "block";
}
test("missing, blank and inactive keys show a reminder; active keys hide it", () => {
    for (const service of [
        "deepseek",
        "zhipu",
        "openailiked",
        "custom-provider",
    ]) {
        assert.equal(visible(service), true);
        assert.equal(visible(service, { activate: true, apiKey: "  " }), true);
        assert.equal(
            visible(service, { activate: false, apiKey: "synthetic" }),
            true,
        );
        assert.equal(
            visible(service, { activate: true, apiKey: "synthetic" }),
            false,
        );
    }
});
test("keyless services do not ask for an API key", () => {
    for (const service of [
        "siliconflowfree",
        "bing",
        "google",
        "ollama",
        "xinference",
        "claudecode",
    ])
        assert.equal(visible(service), false);
});
test("legacy and Wenyi engines check their own selected service", () => {
    assert.equal(visible("deepseek", undefined, "wenyi"), true);
    assert.equal(visible("deepl", undefined, "pdf2zh"), true);
});

function compileModule(text: string) {
    return ts.transpileModule(text, {
        compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
        },
    }).outputText;
}

const preferenceModule = compileModule(
    source +
        "\nObject.assign(exports, {bindPrefEvents, openLLMApiEditDialog, getRowData});",
);
const managerModule = compileModule(
    fs.readFileSync(
        new URL("../src/modules/llmApiManager.ts", import.meta.url),
        "utf8",
    ),
);

const repositoryModule = compileModule(
    fs.readFileSync(
        new URL("../src/modules/llmApiPreferences.ts", import.meta.url),
        "utf8",
    ),
);

function serviceMenu(initial: string, listed: string[]) {
    const builtInItems = listed.map((value) => ({ value }));
    const customItems = new Map<string, ReturnType<typeof appendItem>>();
    const items = () => [...builtInItems, ...customItems.values()];
    function appendItem(_label: string, value: string) {
        const item = {
            value,
            setAttribute() {},
            remove() {
                customItems.delete(value);
            },
        };
        customItems.set(value, item);
        return item;
    }
    let selected = initial;
    return {
        get value() {
            return selected;
        },
        set value(value: string) {
            selected = items().some((item) => item.value === value)
                ? value
                : "";
        },
        get itemCount() {
            return items().length;
        },
        getItemAtIndex: (index: number) => items()[index],
        querySelectorAll: () => [...customItems.values()],
        appendItem,
        addEventListener() {},
    };
}

function preferences(engine: string, savedApis: LLMApiData[] = []) {
    const prefs: Record<string, unknown> = {
        engine,
        service: "bing",
        next_service: "openai",
        llmApis: JSON.stringify(savedApis),
    };
    const service = { value: "bing", addEventListener() {} };
    const nextService = { value: "openai", addEventListener() {} };
    const serviceSelect = serviceMenu("bing", [
        "bing",
        "deepseek",
        "modelscope",
    ]);
    const nextServiceSelect = serviceMenu("openai", [
        "openai",
        "deepseek",
        "AliyunDashScope",
        "modelscope",
    ]);
    const hint = { style: { display: "" } };
    const listeners = new Map<string, () => void | Promise<void>>();
    const confirmations: string[] = [];
    let consent = false;
    const preview = { textContent: "", hidden: false };
    const toggle = {
        disabled: false,
        checked: false,
        addEventListener(event: string, listener: () => void) {
            if (event === "command") listeners.set("failover", listener);
        },
    };
    const pool = {
        value: "",
        addEventListener(event: string, listener: () => void) {
            if (event === "input") listeners.set("pool", listener);
        },
    };
    const split = { disabled: false };
    const controls: Record<string, object> = {
        accountPoolId: pool,
        poolBatchSplit: split,
        service,
        serviceSelect,
        next_service: nextService,
        next_serviceSelect: nextServiceSelect,
        serviceConfigHint: hint,
        llmFailover: toggle,
        llmFailoverPreview: preview,
    };
    for (const button of ["add", "activate", "totop"]) {
        controls[`llmapi-${button}`] = {
            addEventListener(event: string, listener: () => void) {
                if (event === "command") listeners.set(button, listener);
            },
        };
    }
    const document = {
        getElementById: (id: string) =>
            controls[id.replace(/^zotero-prefpane-pdf2zh-/, "")] ?? null,
        querySelector: () => null,
    };
    const window = {
        closed: false,
        confirm(message: string) {
            confirmations.push(message);
            return consent;
        },
        get document() {
            if (this.closed) throw new Error("Preferences window is closed");
            return document;
        },
    };
    let editorResult: Omit<LLMApiData, "key">;
    let openedApi: Omit<LLMApiData, "key">;
    let probeBaseUrl: string;
    const selection = {
        selected: [0],
        select(index: number) {
            this.selected = [index];
        },
    };
    const context = vm.createContext({
        addon: {
            data: {
                llmApis: { map: new Map(), cachedKeys: [] },
                prefs: {
                    window,
                    tableHelper: {
                        treeInstance: {
                            selection,
                            invalidate() {},
                        },
                    },
                },
            },
        },
        Zotero: {
            Promise: { defer: () => Promise.withResolvers() },
            Utilities: { generateObjectKey: () => "CREATED1" },
            getMainWindow: () => ({
                openDialog: (
                    _url: string,
                    _name: string,
                    _features: string,
                    args: {
                        _initPromise: PromiseWithResolvers<void>;
                        isEdit: boolean;
                        data: Omit<LLMApiData, "key">;
                        resolveApiBaseUrl: typeof apiUrl.resolveApiBaseUrl;
                        result?: object;
                    },
                ) => {
                    openedApi = args.data;
                    probeBaseUrl = args.resolveApiBaseUrl(args.data, "probe");
                    args.result = {
                        success: true,
                        data: editorResult,
                        isEdit: args.isEdit,
                    };
                    args._initPromise.resolve();
                    return { closed: true, addEventListener() {} };
                },
            }),
        },
        ztoolkit: { log() {} },
        setTimeout,
    });
    const loadModule = (
        code: string,
        imports: Record<string, unknown> = {},
    ) => {
        const exports: Record<string, any> = {};
        vm.runInContext(`(function(require, exports) {${code}\n})`, context)(
            (name: string) => imports[name] ?? {},
            exports,
        );
        return exports;
    };
    let llmApiWrites = 0;
    const dependencies = {
        "../../package.json": { config: { addonRef: "pdf2zh" } },
        "../utils/prefs": {
            getPref: (key: string) => prefs[key],
            setPref: (key: string, value: unknown) => {
                if (key === "llmApis") llmApiWrites++;
                return (prefs[key] = value);
            },
        },
        "./llmApiManager": loadModule(managerModule),
        "./llmApiUrl": apiUrl,
        "./pdf2zhFailover": failover,
        "../utils/locale": {
            getString: (name: string, options?: { args: object }) =>
                [name, ...Object.values(options?.args ?? {})].join(" "),
        },
    };
    const repository = loadModule(repositoryModule, dependencies);
    const module = loadModule(preferenceModule, {
        ...dependencies,
        "./llmApiPreferences": repository,
    });
    module.bindPrefEvents();
    repository.loadLLMApisFromPrefs();
    return {
        repository,
        getRowData: module.getRowData,
        get probeBaseUrl() {
            return probeBaseUrl;
        },
        get llmApiWrites() {
            return llmApiWrites;
        },
        manager: dependencies["./llmApiManager"].llmApiManager,
        cache: context.addon.data.llmApis,
        prefs,
        service,
        serviceSelect,
        nextService,
        nextServiceSelect,
        hint,
        preview,
        confirmations,
        toggle,
        split,
        setPool(id: string) {
            pool.value = id;
            listeners.get("pool")?.();
        },
        setFailover(enabled: boolean, agree = true) {
            consent = agree;
            toggle.checked = enabled;
            listeners.get("failover")?.();
        },
        pin(index: number) {
            selection.select(index);
            listeners.get("totop")!();
        },
        activate: () => listeners.get("activate")!(),
        closePreferences() {
            window.closed = true;
        },
        save: (data: Omit<LLMApiData, "key">) => {
            editorResult = data;
            return listeners.get("add")!();
        },
        async edit(key: string, data: Omit<LLMApiData, "key">) {
            editorResult = data;
            await module.openLLMApiEditDialog(key);
            return openedApi;
        },
    };
}

const deepSeekApi = {
    key: "DEEPSEEK",
    service: "deepseek",
    model: "deepseek-v4-flash",
    apiKey: "test-key",
    apiUrl: "https://api.example.test/v1",
    activate: false,
    extraData: {},
};
const gatewayApi = {
    service: "my-gateway",
    apiType: "openai-compatible",
    model: "test-model",
    apiKey: "test-key",
    apiUrl: "https://gateway.example.test/v1",
    activate: true,
    extraData: {},
} satisfies Omit<LLMApiData, "key">;

test("clearing preferences drops the active provider, both maps and cached row keys", () => {
    const ui = preferences("pdf2zh_next", [{ ...deepSeekApi, activate: true }]);
    assert.equal(
        ui.repository.getActiveProvider("deepseek").apiKey,
        "test-key",
    );
    assert.equal(
        ui.cache.map.get(deepSeekApi.key),
        ui.manager.getLLMApi(deepSeekApi.key),
    );
    assert.deepEqual([...ui.cache.cachedKeys], [deepSeekApi.key]);
    ui.prefs.llmApis = "";
    const active = ui.repository.getActiveProvider("deepseek");
    assert.equal(active, null);
    assert.equal(ui.manager.getAllLLMApis().length, 0);
    assert.equal(ui.cache.map.size, 0);
    assert.equal(ui.cache.cachedKeys.length, 0);
});

test("retired DeepSeek aliases migrate once and preserve explicit thinking options", () => {
    const ui = preferences("pdf2zh_next", [
        {
            ...deepSeekApi,
            model: "deepseek-reasoner",
            extraData: { deepseek_reasoning_effort: "high" },
        },
        {
            ...deepSeekApi,
            key: "second",
            model: "deepseek-chat",
            extraData: {
                deepseek_thinking_mode: "enabled",
                deepseek_reasoning_effort: "max",
            },
        },
    ]);
    assert.equal(ui.llmApiWrites, 1);
    assert.deepEqual(JSON.parse(String(ui.prefs.llmApis)), [
        { ...deepSeekApi, extraData: { deepseek_thinking_mode: "disabled" } },
        {
            ...deepSeekApi,
            key: "second",
            extraData: {
                deepseek_thinking_mode: "enabled",
                deepseek_reasoning_effort: "max",
            },
        },
    ]);
    const saved = ui.prefs.llmApis;
    ui.repository.loadLLMApisFromPrefs();
    assert.equal(ui.llmApiWrites, 1);
    assert.equal(ui.prefs.llmApis, saved);
});

test("the dialog receives a working URL resolver and keeps a bare gateway in preferences", async () => {
    const api = { ...gatewayApi, apiUrl: "https://gateway.test" };
    const ui = preferences("pdf2zh_next", [{ ...api, key: "CHAT" }]);
    const opened = await ui.edit("CHAT", api);
    assert.equal(ui.probeBaseUrl, "https://gateway.test/v1");
    assert.equal(opened.apiUrl, api.apiUrl);
    assert.equal(JSON.parse(String(ui.prefs.llmApis))[0].apiUrl, api.apiUrl);
});

test("preferences save, reopen and clear an individual RPM while keeping other entries intact", async () => {
    const ui = preferences("pdf2zh_next", [deepSeekApi]);
    await ui.save({ ...gatewayApi, rpm: 45 });
    const saved = JSON.parse(String(ui.prefs.llmApis));
    assert.equal(saved[1].rpm, 45);
    assert.deepEqual(saved[0], deepSeekApi);
    const reopened = preferences("pdf2zh_next", saved);
    const opened = await reopened.edit(saved[1].key, gatewayApi);
    assert.equal(opened.rpm, 45);
    assert.deepEqual(JSON.parse(String(reopened.prefs.llmApis)), [
        deepSeekApi,
        { ...gatewayApi, key: saved[1].key },
    ]);
});

test("pool overrides the provider reminder and failover without losing the previous preference", () => {
    const ui = preferences("pdf2zh_next");
    ui.setFailover(true);
    ui.setPool("lab");
    assert.equal(ui.toggle.disabled, true);
    assert.equal(ui.preview.hidden, true);
    assert.equal(ui.split.disabled, false);
    assert.equal(ui.hint.style.display, "none");
    ui.setPool("");
    assert.equal(ui.toggle.disabled, false);
    assert.equal(ui.preview.hidden, false);
    assert.equal(ui.prefs.llmFailover, true);
    assert.equal(ui.split.disabled, true);
    assert.equal(ui.hint.style.display, "block");
});

test("failover requires consent only on the first successful enable", () => {
    const ui = preferences("pdf2zh_next");
    assert.equal(ui.toggle.checked, false);
    ui.setFailover(true, false);
    assert.equal(ui.toggle.checked, false);
    assert.notEqual(ui.prefs.llmFailover, true);
    ui.setFailover(true);
    assert.equal(ui.prefs.llmFailover, true);
    assert.equal(ui.confirmations.length, 2);
    assert.match(ui.preview.textContent, /failover-primary/);
    ui.setFailover(false);
    assert.equal(ui.preview.hidden, true);
    ui.setFailover(true);
    assert.equal(ui.confirmations.length, 2);
    assert.equal(ui.prefs.llmFailover, true);
});

test("failover preview follows primary, activation and pinning without exposing credentials", async () => {
    const ui = preferences("pdf2zh_next", [
        deepSeekApi,
        {
            ...deepSeekApi,
            service: "openai",
            key: "main",
            activate: true,
            model: "gpt-test",
        },
        {
            ...deepSeekApi,
            service: "gemini",
            key: "bad",
            activate: true,
            apiKey: "",
        },
        { ...deepSeekApi, service: "bing", key: "free", activate: true },
    ]);
    ui.setFailover(true);
    assert.equal(ui.preview.hidden, false);
    assert.match(ui.preview.textContent, /failover-no-backup/);
    for (const reason of ["disabled", "incompatible", "incomplete"]) {
        assert.match(ui.preview.textContent, new RegExp(reason));
    }
    ui.activate();
    await ui.save(gatewayApi);
    assert.equal(ui.prefs.next_service, "openai");
    assert.equal(ui.nextServiceSelect.value, "openai");
    assert.match(
        ui.preview.textContent,
        /openai.*gpt-test.*deepseek.*my-gateway/s,
    );
    assert.doesNotMatch(
        ui.preview.textContent,
        /test-key|example\.test|failover-no-backup/,
    );
    ui.pin(4);
    assert.match(ui.preview.textContent, /openai.*my-gateway.*deepseek/s);
    assert.deepEqual(
        Array.from(
            ui.repository.getProviderCandidates("openai"),
            (api: LLMApiData) => api.service,
        ),
        ["openai", "my-gateway", "deepseek"],
    );
    assert.match(ui.preview.textContent, /failover-count 3/);
    assert.equal(ui.prefs.next_service, "openai");
});

test("failover still permits only one active model per service and never replaces a missing primary", () => {
    const ui = preferences("pdf2zh_next", [
        deepSeekApi,
        { ...deepSeekApi, key: "old", activate: true, model: "old" },
    ]);
    ui.setFailover(true);
    ui.activate();
    assert.equal(ui.prefs.next_service, "openai");
    const saved = JSON.parse(String(ui.prefs.llmApis));
    assert.deepEqual(
        saved.map((api: LLMApiData) => api.activate),
        [true, false],
    );
    assert.match(ui.preview.textContent, /failover-primary/);
});

test("saving an active custom API selects it for PDF2zh_next", async () => {
    const ui = preferences("pdf2zh_next");
    await ui.save(gatewayApi);
    assert.equal(ui.prefs.next_service, "my-gateway");
    assert.equal(ui.nextServiceSelect.value, "my-gateway");
    assert.equal(ui.nextService.value, "my-gateway");
    assert.equal(ui.prefs.service, "bing");
    assert.equal(ui.hint.style.display, "none");
});

test("Next selects active custom services regardless of the previously saved engine", async () => {
    for (const [engine, apiType] of [
        ["pdf2zh_next", "openai-responses"],
        ["pdf2zh", "anthropic-messages"],
    ] as const) {
        const ui = preferences(engine, [
            { ...gatewayApi, key: "CHAT", activate: false },
        ]);
        await ui.save({ ...gatewayApi, apiType });
        assert.equal(ui.serviceSelect.querySelectorAll().length, 0);
        assert.equal(
            ui.nextServiceSelect.querySelectorAll()[0]?.value,
            "my-gateway",
        );
        assert.equal(ui.prefs.service, "bing");
        assert.equal(ui.prefs.next_service, "my-gateway");
        assert.equal(JSON.parse(String(ui.prefs.llmApis))[1].apiType, apiType);
    }
});

test("saving an active custom API after Preferences closes still saves the service", async () => {
    const ui = preferences("pdf2zh");
    const save = ui.save(gatewayApi);
    ui.closePreferences();
    await save;
    assert.equal(ui.prefs.service, "bing");
    assert.equal(ui.prefs.next_service, "my-gateway");
    assert.equal(JSON.parse(String(ui.prefs.llmApis))[0].activate, true);
});

test("saving an active built-in API after Preferences closes still selects it", async () => {
    const ui = preferences("pdf2zh_next");
    const save = ui.save({ ...deepSeekApi, activate: true });
    ui.closePreferences();
    await save;
    assert.equal(ui.prefs.next_service, "deepseek");
    assert.equal(ui.prefs.service, "bing");
});

test("activating an API from the table selects it for Next after upgrading", () => {
    const ui = preferences("pdf2zh", [deepSeekApi]);
    ui.activate();
    assert.equal(ui.prefs.service, "bing");
    assert.equal(ui.nextServiceSelect.value, "deepseek");
    assert.equal(ui.nextService.value, "deepseek");
    assert.equal(ui.prefs.next_service, "deepseek");
    assert.equal(JSON.parse(String(ui.prefs.llmApis))[0].activate, true);
});

test("saving an inactive API keeps the current translation service", async () => {
    const ui = preferences("pdf2zh_next");
    await ui.save({ ...gatewayApi, activate: false });
    assert.equal(ui.prefs.next_service, "openai");
    assert.equal(ui.nextServiceSelect.value, "openai");
});

test("deactivating an API keeps the current translation service", () => {
    const ui = preferences("pdf2zh", [{ ...deepSeekApi, activate: true }]);
    ui.activate();
    assert.equal(ui.prefs.service, "bing");
    assert.equal(JSON.parse(String(ui.prefs.llmApis))[0].activate, false);
});

test("activating a built-in API uses the current engine's listed services", () => {
    const ui = preferences("pdf2zh", [
        { ...deepSeekApi, service: "AliyunDashScope", model: "test-model" },
    ]);
    ui.activate();
    assert.equal(ui.prefs.service, "bing");
    assert.equal(ui.prefs.next_service, "AliyunDashScope");
    assert.equal(JSON.parse(String(ui.prefs.llmApis))[0].activate, true);
});

const modelScopeApi = {
    ...deepSeekApi,
    key: "MODELSCP",
    service: "modelscope",
    model: "test-model",
};

test("stale engine preferences cannot prevent activating native modelscope", () => {
    const ui = preferences("pdf2zh", [modelScopeApi]);
    ui.activate();
    assert.equal(ui.prefs.service, "bing");
    assert.equal(ui.nextServiceSelect.value, "modelscope");
    assert.equal(JSON.parse(String(ui.prefs.llmApis))[0].activate, true);
});

test("PDF2zh_next selects its native modelscope service", () => {
    const ui = preferences("pdf2zh_next", [modelScopeApi]);
    ui.activate();
    assert.equal(ui.prefs.next_service, "modelscope");
});

test("Next can select an OpenAI-compatible API named modelscope", () => {
    const ui = preferences("pdf2zh", [
        { ...modelScopeApi, apiType: "openai-compatible" },
    ]);
    ui.activate();
    assert.equal(ui.prefs.next_service, "modelscope");
});

test("a stale Wenyi preference cannot override the selected custom API", async () => {
    const ui = preferences("wenyi");
    await ui.save(gatewayApi);
    assert.equal(ui.prefs.service, "bing");
    assert.equal(ui.prefs.next_service, "my-gateway");
    assert.equal(ui.hint.style.display, "none");
});

test("the existing service column identifies the selected OpenAI protocol without renaming the profile", async () => {
    const profile = {
        ...gatewayApi,
        service: "openai",
        key: "OPENAI",
        apiType: undefined,
    };
    const ui = preferences("pdf2zh", [profile]);
    assert.equal(ui.getRowData(0).service, "openai · Chat");
    await ui.edit("OPENAI", { ...profile, apiType: "openai-responses" });
    assert.equal(ui.getRowData(0).service, "openai · Responses");
    assert.equal(ui.prefs.next_service, "openai");
    assert.equal(
        ui.repository.getActiveProvider("openai").apiType,
        "openai-responses",
    );
    assert.equal(JSON.parse(String(ui.prefs.llmApis)).length, 1);
});
