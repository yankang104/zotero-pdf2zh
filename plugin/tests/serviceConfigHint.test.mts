import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import type { LLMApiData } from "../src/modules/llmApiManager.ts";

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
    source + "\nexports.bindPrefEvents = bindPrefEvents;",
);
const managerModule = compileModule(
    fs.readFileSync(
        new URL("../src/modules/llmApiManager.ts", import.meta.url),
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
    const controls: Record<string, object> = {
        service,
        serviceSelect,
        next_service: nextService,
        next_serviceSelect: nextServiceSelect,
        serviceConfigHint: hint,
    };
    for (const button of ["add", "activate"]) {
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
        get document() {
            if (this.closed) throw new Error("Preferences window is closed");
            return document;
        },
    };
    let editorResult: Omit<LLMApiData, "key">;
    const context = vm.createContext({
        addon: {
            data: {
                llmApis: { map: new Map(), cachedKeys: [] },
                prefs: {
                    window,
                    tableHelper: {
                        treeInstance: {
                            selection: { selected: [0] },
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
                        result?: object;
                    },
                ) => {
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
        const exports: Record<string, () => void> = {};
        vm.runInContext(`(function(require, exports) {${code}\n})`, context)(
            (name: string) => imports[name] ?? {},
            exports,
        );
        return exports;
    };
    const module = loadModule(preferenceModule, {
        "../../package.json": { config: { addonRef: "pdf2zh" } },
        "../utils/prefs": {
            getPref: (key: string) => prefs[key],
            setPref: (key: string, value: unknown) => (prefs[key] = value),
        },
        "./llmApiManager": loadModule(managerModule),
    });
    module.bindPrefEvents();
    module.loadLLMApisFromPrefs();
    return {
        prefs,
        service,
        serviceSelect,
        nextService,
        nextServiceSelect,
        hint,
        activate: () => listeners.get("activate")!(),
        closePreferences() {
            window.closed = true;
        },
        save: (data: Omit<LLMApiData, "key">) => {
            editorResult = data;
            return listeners.get("add")!();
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

test("saving an active custom API selects it for PDF2zh_next", async () => {
    const ui = preferences("pdf2zh_next");
    await ui.save(gatewayApi);
    assert.equal(ui.prefs.next_service, "my-gateway");
    assert.equal(ui.nextServiceSelect.value, "my-gateway");
    assert.equal(ui.nextService.value, "my-gateway");
    assert.equal(ui.prefs.service, "bing");
    assert.equal(ui.hint.style.display, "none");
});

test("the active API protocol determines which engine can select a custom service", async () => {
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
        assert.equal(
            ui.prefs.next_service,
            engine === "pdf2zh_next" ? "my-gateway" : "openai",
        );
        assert.equal(JSON.parse(String(ui.prefs.llmApis))[1].apiType, apiType);
    }
});

test("saving an active custom API after Preferences closes still saves the service", async () => {
    const ui = preferences("pdf2zh");
    const save = ui.save(gatewayApi);
    ui.closePreferences();
    await save;
    assert.equal(ui.prefs.service, "my-gateway");
    assert.equal(ui.prefs.next_service, "openai");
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

test("activating an API from the table selects it for PDF2zh 1.x", () => {
    const ui = preferences("pdf2zh", [deepSeekApi]);
    ui.activate();
    assert.equal(ui.prefs.service, "deepseek");
    assert.equal(ui.serviceSelect.value, "deepseek");
    assert.equal(ui.service.value, "deepseek");
    assert.equal(ui.prefs.next_service, "openai");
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
    assert.equal(ui.prefs.next_service, "openai");
    assert.equal(JSON.parse(String(ui.prefs.llmApis))[0].activate, true);
});

const modelScopeApi = {
    ...deepSeekApi,
    key: "MODELSCP",
    service: "modelscope",
    model: "test-model",
};

test("legacy PDF2zh keeps its selected service when native modelscope is activated", () => {
    const ui = preferences("pdf2zh", [modelScopeApi]);
    ui.activate();
    assert.equal(ui.prefs.service, "bing");
    assert.equal(ui.serviceSelect.value, "bing");
    assert.equal(JSON.parse(String(ui.prefs.llmApis))[0].activate, true);
});

test("PDF2zh_next selects its native modelscope service", () => {
    const ui = preferences("pdf2zh_next", [modelScopeApi]);
    ui.activate();
    assert.equal(ui.prefs.next_service, "modelscope");
});

test("legacy PDF2zh can select an OpenAI-compatible API named modelscope", () => {
    const ui = preferences("pdf2zh", [
        { ...modelScopeApi, apiType: "openai-compatible" },
    ]);
    ui.activate();
    assert.equal(ui.prefs.service, "modelscope");
});

test("Wenyi continues to look for a DeepSeek API after a custom API is saved", async () => {
    const ui = preferences("wenyi");
    await ui.save(gatewayApi);
    assert.equal(ui.prefs.service, "bing");
    assert.equal(ui.prefs.next_service, "openai");
    assert.equal(ui.hint.style.display, "block");
});
