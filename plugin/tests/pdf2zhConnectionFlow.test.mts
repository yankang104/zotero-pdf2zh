import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as tableMode from "../src/modules/pdf2zhTableMode.ts";
import * as flash from "../src/modules/pdf2zhDeepSeekFlash.ts";
import * as failover from "../src/modules/pdf2zhFailover.ts";
import * as titleFormat from "../src/modules/pdf2zhTitleFormat.ts";

import * as attachmentUtils from "../src/modules/pdf2zhAttachmentUtils.ts";
import * as errorCatalog from "../src/modules/errorCatalog.ts";
import * as serverErrors from "../src/modules/pdf2zhServerErrors.ts";
import * as poolSelection from "../src/modules/pdf2zhPool.ts";

// Execute the actual helper with Zotero/UI and network boundaries replaced.
// This verifies that guidance is wired into translation, not only a formatter.
function moduleSource(filename: string) {
    return ts.transpileModule(
        readFileSync(
            new URL("../src/modules/" + filename, import.meta.url),
            "utf8",
        ),
        {
            compilerOptions: {
                module: ts.ModuleKind.CommonJS,
                target: ts.ScriptTarget.ES2022,
            },
        },
    ).outputText;
}
const source = moduleSource("pdf2zhHelper.ts");
const providerModules = [
    "responsesBridge",
    "llmApiUrl",
    "llmApiManager",
    "llmApiPreferences",
    "pdf2zhRequest",
].map((name) => ["./" + name, moduleSource(name + ".ts")]);
const processorSource = moduleSource("pdf2zhFileProcessor.ts");
const attachmentImportSource = moduleSource("pdf2zhAttachmentImport.ts");
const taskClientSource = moduleSource("pdf2zhTaskClient.ts");
const clientRequestId = "AlphaZoteroRequest0123456789Beta";
const pdfTypes = { exports: {} };
runInNewContext(moduleSource("pdf2zhTypes.ts"), pdfTypes);

class PanelNode {
    children: PanelNode[] = [];
    parent?: PanelNode;
    style: Record<string, string> = {};
    textContent = "";
    hidden = false;
    disabled = false;
    id = "";
    listeners = new Map<string, () => void>();
    append(...nodes: PanelNode[]) {
        for (const node of nodes) {
            this.children.push(node);
            node.parent = this;
        }
    }
    remove() {
        if (this.parent)
            this.parent.children = this.parent.children.filter(
                (n) => n !== this,
            );
    }
    setAttribute(name: string, value: string) {
        Object.assign(this, { [name]: value });
    }
    addEventListener(name: string, handler: () => void) {
        this.listeners.set(name, handler);
    }
    click() {
        if (!this.disabled) this.listeners.get("click")?.();
    }
    visible(): PanelNode[] {
        return this.hidden || this.style.display === "none"
            ? []
            : [this, ...this.children.flatMap((n) => n.visible())];
    }
}

function uploadClock() {
    let now = 0;
    let nextTimer = 0;
    const timers = new Map<number, { at: number; fire: () => void }>();
    const scheduled: number[] = [];
    return {
        scheduled,
        now: () => now,
        pendingTimers: () => timers.size,
        setTimeout(fire: () => void, delay: number) {
            const timer = ++nextTimer;
            timers.set(timer, { at: now + delay, fire });
            scheduled.push(delay);
            return timer;
        },
        clearTimeout(timer: number) {
            timers.delete(timer);
        },
        advance(duration: number) {
            now += duration;
            for (const [id, timer] of timers) {
                if (timer.at <= now) {
                    timers.delete(id);
                    timer.fire();
                }
            }
        },
    };
}

function harness(
    get: (url: string) => Promise<unknown>,
    fetchImpl?: (options: RequestInit, url: string) => Promise<unknown>,
    glossary?: string,
    preferences: Record<string, string | boolean> = {},
    clock?: ReturnType<typeof uploadClock>,
) {
    // glossary 参数同时充当「设置里已存的内容」(新流程) 与旧路径 pref 的值:
    // 新流程下 helper 直接读 glossaryCsv pref, 不再触达 readGlossaryFile。
    const alerts: string[] = [];
    const logs: unknown[][] = [];
    const saved = new Map<string, string>();
    const stack = new PanelNode();
    const panels: PanelNode[] = [];
    const panelArgs = (key: string) => {
        const matches = panels
            .flatMap((panel) => panel.visible())
            .filter((node) => node.textContent.startsWith(key + " "));
        assert.equal(matches.length, 1, key);
        return JSON.parse(matches[0].textContent.slice(key.length + 1));
    };
    const doc = {
        documentElement: stack,
        createElementNS: (_namespace: string, tag: string) => {
            const node = new PanelNode();
            if (tag === "section") panels.push(node);
            return node;
        },
        getElementById: (id: string) =>
            id === "zotero-pane-stack"
                ? stack
                : stack.visible().find((n) => n.id === id),
    };
    const selectedItems = [1, 2, 3].map((id) => ({ id }));
    const parents = new Map<number, { getField(field: string): string }>();
    const opened: number[] = [];
    const localFile = { bytes: new Uint8Array(), removed: [] as string[] };
    const calls = { batch: 0, files: 0, posts: 0, health: 0 };
    const translate = (
        key: string,
        options?: { args?: Record<string, unknown> },
    ) => `${key}${options?.args ? ` ${JSON.stringify(options.args)}` : ""}`;
    // The serialized preferences are independent of both runtime maps.
    const apis = new Map<string, any>();
    const notices: string[] = [];
    const poolToken = "offline-token";
    const dependencies: Record<string, unknown> = {
        "../utils/prefs": {
            getPref: (key: string) => {
                if (key === "llmApis") {
                    return JSON.stringify(
                        Array.from(apis, ([key, api]) => ({ ...api, key })),
                    );
                }
                return key === "glossaryCsv"
                    ? glossary
                    : (preferences[key] ?? false);
            },
            setPref: (key: string, value: string) => saved.set(key, value),
        },
        "../utils/locale": { getString: translate },
        "../../package.json": { version: "test" },
        "./pdf2zhAttachmentUtils": attachmentUtils,
        "./pdf2zhTableMode": tableMode,
        "./pdf2zhDeepSeekFlash": flash,
        "./pdf2zhFailover": failover,
        "./pdf2zhTitleFormat": titleFormat,
        "./errorCatalog": errorCatalog,
        "./pdf2zhGlossary": {
            readGlossaryFile: async () => "source,target\nattention,注意力\n",
        },
        "./pdf2zhTypes": pdfTypes.exports,
        "./pdf2zhServerErrors": {
            ...serverErrors,
            readPoolAuthorization: async () => `Bearer ${poolToken}`,
            fetchPoolCatalog: async (url: string) => {
                const response = (await get(`${url}/api/account-pools`)) as any;
                return response.data;
            },
        },
        "./pdf2zhPool": poolSelection,
        axios: {
            default: {
                post: async (url: string, data: unknown) => {
                    const response: any = await fetchImpl?.(
                        { method: "POST", body: JSON.stringify(data) },
                        url,
                    );
                    return {
                        status: response.status,
                        data: JSON.parse(await response.text()),
                    };
                },
                get: async (url: string) => {
                    if (url.endsWith("/health")) calls.health++;
                    return get(url);
                },
            },
        },
    };
    const context = {
        addon: {
            data: {
                config: { addonRef: "pdf2zh-yk" },
                llmApis: { map: new Map<string, any>() },
            },
        },
        exports: {} as Record<string, any>,
        require: (name: string) => {
            assert.ok(name in dependencies, `Unmocked dependency: ${name}`);
            return dependencies[name];
        },
        IOUtils: {
            read: async () => localFile.bytes,
            remove: async (path: string) => {
                localFile.removed.push(path);
            },
        },
        Error,
        URL,
        TypeError,
        setTimeout,
        Date: clock
            ? class extends Date {
                  static now() {
                      return clock.now();
                  }
              }
            : Date,
        fetch: async (url: string, options: RequestInit) => {
            calls.posts++;
            return fetchImpl?.(options, url);
        },
        PathUtils: { filename: () => "paper.pdf" },
        Zotero: {
            Items: { get: (id: number) => parents.get(id) },
            Reader: { open: (id: number) => opened.push(id) },
            Attachments: {} as {
                importFromFile: (options: any) => Promise<unknown>;
            },
            File: { getValidFileName: (name: string) => name },
            Promise: { delay: async (delay: number) => clock?.advance(delay) },
            Utilities: { randomString: () => clientRequestId },
        },
        ztoolkit: {
            log: (...args: unknown[]) => logs.push(args),
            ProgressWindow: class {
                createLine(line: { text: string }) {
                    notices.push(line.text);
                    return this;
                }
                changeLine() {}
                show() {}
                close() {}
            },
            getGlobal(key: string) {
                if (key === "alert") {
                    return (message: string) => alerts.push(message);
                }
                if (key === "window") {
                    return {
                        document: doc,
                        alert: (message: string) => alerts.push(message),
                        AbortController,
                        crypto: globalThis.crypto,
                        URL,
                        fetch: context.fetch,
                        setTimeout: clock?.setTimeout ?? setTimeout,
                        clearTimeout: clock?.clearTimeout ?? clearTimeout,
                    };
                }
                return { getSelectedItems: () => selectedItems };
            },
        },
    };
    for (const [name, code] of providerModules) {
        const mod = { ...context, exports: {} };
        runInNewContext(code, mod);
        dependencies[name] = mod.exports;
    }
    const taskClient = { ...context, exports: {} };
    runInNewContext(taskClientSource, taskClient);
    dependencies["./pdf2zhTaskClient"] = taskClient.exports;
    const attachmentModule = { ...context, exports: {} };
    runInNewContext(attachmentImportSource, attachmentModule);
    dependencies["./pdf2zhAttachmentImport"] = attachmentModule.exports;
    const processorModule = { ...context, exports: {} as Record<string, any> };
    runInNewContext(processorSource, processorModule);
    dependencies["./pdf2zhFileProcessor"] = processorModule.exports;
    const processor = processorModule.exports.FileProcessor.getInstance();
    processor.addEventListener((event: string) => {
        if (event === "batchStarted") calls.batch++;
    });
    runInNewContext(source, context);
    const helper = context.exports.PDF2zhHelperFactory;
    const readServerConfig = helper.getServerConfig.bind(helper);
    helper.getServerConfig = () => ({
        serverUrl: "http://localhost:8890/",
        engine: "pdf2zh_next",
        mono: "true",
    });
    const validatePDFAttachment = helper.validatePDFAttachment.bind(helper);
    helper.validatePDFAttachment = async (attachment: { id: number }) => ({
        attachment,
        filepath: "/tmp/paper.pdf",
    });
    const importer = helper.attachmentImporter;
    const importResponse = importer.importTranslatedAttachments.bind(importer);
    importer.importTranslatedAttachments = async () => {};
    helper.prepareFileData = async () => {
        calls.files++;
        return { fileName: "paper.pdf", base64: "test-pdf" };
    };
    return {
        helper,
        zotero: context.Zotero as any,
        bridge: dependencies["./responsesBridge"] as any,
        processor,
        stack,
        saved,
        panelArgs,
        alerts,
        logs,
        calls,
        getActiveProvider: (dependencies["./llmApiPreferences"] as any)
            .getActiveProvider,
        notices,
        buildPdfRequest: (dependencies["./pdf2zhRequest"] as any)
            .buildPdfRequest,
        importResponse,
        importer,
        parents,
        opened,
        readServerConfig,
        validatePDFAttachment,
        selectedItems,
        localFile,
        attachments: context.Zotero.Attachments,
        serverOperations: dependencies["./pdf2zhServerErrors"] as {
            readPoolAuthorization: () => Promise<string>;
        },
        timer: context.Zotero.Promise,
        apis,
        cache: context.addon.data.llmApis.map,
    };
}

test("a persistent panel can collapse, skip a waiting PDF and cancel just the active task", async () => {
    const requests: string[] = [];
    let polls = 0;
    const { helper, stack, alerts, calls } = harness(
        async (url) => {
            if (url.endsWith("/health"))
                return {
                    status: 200,
                    data: { status: "ok", version: "4.1.8" },
                };
            const find = (key: string) =>
                stack.visible().filter((n) => n.textContent === key);
            if (polls++ === 0) {
                assert.equal(find("operation-progress-cancel").length, 3);
                find("operation-progress-collapse")[0].click();
                assert.equal(find("operation-progress-cancel").length, 0);
                find("operation-progress-expand")[0].click();
                const buttons = find("operation-progress-cancel");
                buttons[1].click();
                buttons[0].click();
                buttons[0].click();
                return {
                    status: 200,
                    data: {
                        tasks: [
                            {
                                taskId: "first",
                                state: "cancelling",
                                canCancel: false,
                            },
                        ],
                    },
                };
            }
            if (polls === 2) {
                assert.ok(find("operation-progress-cancelling").length);
                return {
                    status: 200,
                    data: { tasks: [{ taskId: "first", state: "cancelled" }] },
                };
            }
            return {
                status: 200,
                data: {
                    tasks: [
                        {
                            taskId: "last",
                            state: "succeeded",
                            fileList: ["ok.pdf"],
                        },
                    ],
                },
            };
        },
        async (options, url) => {
            const cancel = url.endsWith("/api/task/cancel");
            requests.push(
                cancel
                    ? `cancel:${JSON.parse(String(options.body)).taskId}`
                    : "upload",
            );
            return {
                ok: true,
                status: 200,
                text: async () =>
                    JSON.stringify(
                        cancel
                            ? { status: "success", state: "cancelling" }
                            : {
                                  status: "accepted",
                                  taskId:
                                      requests.length === 1 ? "first" : "last",
                                  canCancel: true,
                              },
                    ),
            };
        },
        undefined,
        { showProgress: true },
    );
    let imports = 0;
    helper.attachmentImporter.importTranslatedAttachments = async () => {
        imports++;
    };
    await helper.processWorker("mono");
    assert.deepEqual(alerts, []);
    assert.deepEqual(requests, ["upload", "cancel:first", "upload"]);
    assert.equal(calls.files, 2);
    assert.equal(imports, 1);
});

test("a rejected cancellation can be retried without waiting for another poll", async () => {
    const rejected = Promise.withResolvers<void>();
    let attempts = 0;
    let polls = 0;
    const { helper, stack, selectedItems, alerts } = harness(
        async (url) => {
            if (url.endsWith("/health"))
                return {
                    status: 200,
                    data: { status: "ok", version: "4.1.8" },
                };
            const cancel = () =>
                stack
                    .visible()
                    .find(
                        (node) =>
                            node.textContent === "operation-progress-cancel",
                    );
            if (++polls === 1) {
                cancel()?.click();
                return {
                    status: 200,
                    data: {
                        tasks: [
                            {
                                taskId: "job",
                                state: "running",
                                canCancel: true,
                            },
                        ],
                    },
                };
            }
            rejected.resolve();
            await new Promise((resolve) => setImmediate(resolve));
            cancel()?.click();
            return {
                status: 200,
                data: { tasks: [{ taskId: "job", state: "cancelled" }] },
            };
        },
        async (_, url) => {
            if (url.endsWith("/api/task/cancel") && ++attempts === 1) {
                await rejected.promise;
                return {
                    status: 503,
                    text: async () => '{"status":"error","message":"busy"}',
                };
            }
            return {
                status: 200,
                ok: true,
                text: async () =>
                    url.endsWith("/translate")
                        ? '{"status":"accepted","taskId":"job","canCancel":true}'
                        : '{"status":"success"}',
            };
        },
        undefined,
        { showProgress: true },
    );
    selectedItems.length = 1;
    await helper.processWorker("mono");
    assert.equal(attempts, 2);
    assert.match(alerts[0], /busy/);
});

test("finishing a second batch leaves the first batch visible and cancellable", async () => {
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    let uploads = 0;
    const { helper, stack, selectedItems, alerts } = harness(
        async (url) => {
            if (url.endsWith("/health"))
                return {
                    status: 200,
                    data: { status: "ok", version: "4.1.8" },
                };
            started.resolve();
            await finish.promise;
            return {
                status: 200,
                data: { tasks: [{ taskId: "slow", state: "cancelled" }] },
            };
        },
        async () => ({
            ok: true,
            status: 200,
            text: async () =>
                JSON.stringify(
                    ++uploads === 1
                        ? {
                              status: "accepted",
                              taskId: "slow",
                              canCancel: true,
                          }
                        : { status: "success", fileList: ["fast.pdf"] },
                ),
        }),
        undefined,
        { showProgress: true },
    );
    selectedItems.length = 1;
    const first = helper.processWorker("mono");
    await started.promise;
    await helper.processWorker("dual");
    assert.equal(
        stack
            .visible()
            .filter((node) => node.textContent === "operation-progress-cancel")
            .length,
        1,
    );
    finish.resolve();
    await first;
    assert.deepEqual(alerts, []);
    assert.equal(stack.children.length, 0);
});

test("retired engine preferences use the existing Next service and side-by-side output", () => {
    for (const engine of ["pdf2zh", "wenyi"]) {
        const { readServerConfig } = harness(
            async () => ({}),
            undefined,
            undefined,
            {
                engine,
                service: "bing",
                next_service: "My Gateway",
                skipLastPages: "2",
            },
        );
        const cfg = readServerConfig("dual");
        assert.equal(cfg.engine, "pdf2zh_next");
        assert.equal(cfg.next_service, "My Gateway");
        assert.equal(cfg.skipLastPages, "2");
        assert.equal(cfg.dual, "true");
        assert.equal(cfg.compare, "false");
        for (const key of [
            "service",
            "wenyi",
            "babeldoc",
            "skipSubsetFonts",
            "fontFile",
        ])
            assert.ok(!(key in cfg));
    }
});

test("Next sends saved per-role typography even with a retired engine preference", () => {
    const typography = '{"heading":{"scale":1.15,"latin_family":"serif"}}';
    for (const engine of ["pdf2zh_next", "pdf2zh", "wenyi"]) {
        const { readServerConfig } = harness(
            async () => ({}),
            undefined,
            undefined,
            { engine, typography },
        );
        assert.equal(readServerConfig("mono").typography, typography);
    }
    const { readServerConfig } = harness(
        async () => ({}),
        undefined,
        undefined,
        { engine: "pdf2zh_next" },
    );
    assert.equal(readServerConfig("mono").typography, undefined);
});

test("an explicitly reset typography profile is sent to Next", () => {
    const { readServerConfig } = harness(
        async () => ({}),
        undefined,
        undefined,
        {
            engine: "pdf2zh_next",
            typography: "{}",
        },
    );
    assert.equal(readServerConfig("mono").typography, "{}");
});

test("Server off: one popup for a batch, no PDF read or translation POST", async () => {
    const { helper, calls, alerts } = harness(async () => {
        throw new TypeError("NetworkError when attempting to fetch resource.");
    });
    await helper.processWorker("mono");
    // The configured loopback port and each of the other nine ports are checked once.
    assert.deepEqual(calls, { batch: 0, files: 0, posts: 0, health: 10 });
    assert.equal(alerts.length, 1);
    assert.match(alerts[0], /server-error-unreachable-help/);
    assert.match(alerts[0], /server-error-phase-check/);
});

test("custom glossary is included in translation requests only on a supporting Server", async () => {
    const bodies: Record<string, unknown>[] = [];
    const connected = harness(
        async () => ({
            status: 200,
            data: {
                status: "ok",
                version: "4.1.8",
                supportsGlossaryUpload: true,
            },
        }),
        async (options) => {
            bodies.push(JSON.parse(String(options.body)));
            return {
                ok: true,
                status: 200,
                text: async () => '{"status":"success"}',
            };
        },
        "source,target\nattention,注意力\n",
    );
    await connected.helper.processWorker("mono");
    assert.equal(bodies.length, 3);
    assert.equal(connected.calls.health, 1);
    for (const body of bodies) {
        // 新流程: glossaryCsv pref 里存的就是选取时读入的内容,
        // 请求体原样携带, 全程不读磁盘。
        assert.equal(body.glossaryCsv, "source,target\nattention,注意力\n");
    }
    const old = harness(
        async () => ({ status: 200, data: { status: "ok", version: "4.1.7" } }),
        undefined,
        "source,target\nattention,注意力\n",
    );
    await old.helper.processWorker("dual");
    assert.equal(old.calls.posts, 0);
    assert.match(old.alerts[0], /glossary-error-server/);
});

test("selecting a parent and its PDF submits the attachment once and keeps distinct same-name attachments", async () => {
    const submitted: number[] = [];
    const { helper, selectedItems, validatePDFAttachment, calls } = harness(
        async () => ({
            status: 200,
            data: {
                status: "ok",
                version: "4.1.8",
                supportsGlossaryUpload: true,
            },
        }),
        async () => ({
            ok: true,
            text: async () => '{"status":"success","fileList":["out.pdf"]}',
        }),
        "source,target\na,b",
    );
    const attachment = (id: number) => ({
        id,
        isAttachment: () => true,
        getFilePath: () => "/tmp/paper.pdf",
    });
    const first = attachment(11);
    const second = attachment(12);
    const parent = {
        id: 10,
        isAttachment: () => false,
        isRegularItem: () => true,
        getBestAttachment: async () => first,
    };
    selectedItems.splice(0, selectedItems.length, parent, first, second);
    helper.validatePDFAttachment = validatePDFAttachment;
    helper.safeExists = async () => true;
    helper.prepareFileData = async (item: { id: number }) => {
        submitted.push(item.id);
        return { fileName: "paper.pdf", base64: "test-pdf" };
    };
    await helper.processWorker("mono");
    assert.deepEqual(submitted, [11, 12]);
    assert.equal(calls.posts, 2);
});

test("each menu choice submits one edition per original PDF despite saved output settings from older versions", async () => {
    const preferences = {
        engine: "pdf2zh_next",
        new_serverip: "http://localhost:8890",
        mono: false,
        dual: false,
        "mono-cut": true,
        "dual-cut": true,
        "crop-compare": true,
        compare: true,
        noMono: true,
        noDual: true,
        dualMode: "TB",
        "wenyi.mono": "false",
        "wenyi.bilingual": "false",
    };
    const requests: Array<{ url: string; body: any }> = [];
    const { helper, alerts, readServerConfig, selectedItems, apis } = harness(
        async () => ({
            status: 200,
            data: {
                status: "ok",
                version: "4.1.8",
                supportsGlossaryUpload: true,
            },
        }),
        async (options, url) => {
            requests.push({ url, body: JSON.parse(String(options.body)) });
            return {
                ok: true,
                text: async () =>
                    '{"status":"success","fileList":["test.pdf"]}',
            };
        },
        "source,target\na,b",
        preferences,
    );
    helper.getServerConfig = readServerConfig;
    apis.set("active", {
        service: "deepseek",
        apiKey: "test-key",
        activate: true,
    });
    selectedItems.splice(1);
    for (const [engine, babeldoc, output, expected] of [
        ["pdf2zh_next", false, "mono", "mono"],
        ["pdf2zh_next", false, "dual", "dual"],
        ["pdf2zh", false, "mono", "mono"],
        ["pdf2zh", false, "dual", "dual"],
        ["pdf2zh", true, "dual", "dual"],
        ["wenyi", false, "mono", "mono"],
        ["wenyi", false, "dual", "dual"],
    ] as const) {
        preferences.engine = engine;
        Object.assign(preferences, { babeldoc });
        requests.length = 0;
        await helper.processWorker(output);
        assert.deepEqual(alerts, []);
        assert.equal(requests.length, 1, `${engine} ${output}`);
        const [{ url, body }] = requests;
        assert.match(url, /\/translate$/);
        assert.deepEqual(
            [
                "mono",
                "dual",
                "compare",
                "mono_cut",
                "dual_cut",
                "crop_compare",
            ].filter((key) => body[key] === "true"),
            [expected],
        );
        assert.equal(body.noMono, String(output !== "mono"));
        assert.equal(body.noDual, String(output !== "dual"));
        assert.equal(body.dualMode, "LR");
    }
});

test("Next dual results import as one bilingual attachment with the bilingual open preference", async () => {
    const { importer, importResponse, readServerConfig } = harness(
        async () => ({}),
        undefined,
        undefined,
        { engine: "pdf2zh", "dual-open": true },
    );
    const imports: any[] = [];
    importer.fetchAndAttachPDF = async (attachment: any) => {
        imports.push(attachment);
    };
    const config = readServerConfig("dual");
    const task = {
        fileName: "paper.pdf",
        item: { id: 1 },
        config,
        endpoint: "translate",
    };
    await importResponse(task, {
        status: "success",
        fileList: ["paper-mono.pdf", "paper.zh.dual.pdf"],
        filePaths: ["/test/paper-mono.pdf", "/test/paper.zh.dual.pdf"],
    });
    assert.deepEqual(
        imports.map(({ type, localPath, options }) => [
            type,
            localPath,
            options.openAfterProcess,
        ]),
        [["dual", "/test/paper.zh.dual.pdf", true]],
    );
    await assert.rejects(
        importResponse(task, {
            status: "success",
            fileList: ["paper-mono.pdf"],
        }),
        /operation-error-output-mismatch/,
    );
    assert.equal(imports.length, 1);
});

const partial = {
    outcome: "partial",
    translated: 8,
    unresolved: 2,
    pages: [2, 5],
};

test("polling imports only the partial PDF and reports untranslated and empty selections", async () => {
    const records = [
        {
            state: "failed",
            error: "untranslated",
            quality: {
                outcome: "untranslated",
                translated: 0,
                unresolved: 3,
                pages: [4, 7],
            },
            result: {
                status: "error",
                errorCode: "NO_TRANSLATED_TEXT",
                userMessage: "未译",
                hint: "核对",
            },
        },
        {
            state: "failed",
            error: "empty",
            quality: {
                outcome: "no_content",
                translated: 0,
                unresolved: 0,
                pages: [],
            },
            result: {
                status: "error",
                errorCode: "NO_TRANSLATABLE_CONTENT",
                userMessage: "无正文",
                hint: "选择页面",
            },
        },
        {
            state: "succeeded",
            quality: partial,
            result: {
                status: "success",
                fileList: ["result-mono.pdf"],
                quality: partial,
            },
        },
    ];
    let submitted = 0;
    const { helper, importResponse, alerts, panelArgs, stack } = harness(
        async (url) =>
            url.endsWith("/health")
                ? {
                      status: 200,
                      data: {
                          status: "ok",
                          version: "4.1.8",
                          recoverableJobs: true,
                      },
                  }
                : {
                      status: 200,
                      data: {
                          task: {
                              ...records[submitted - 1],
                              taskId: String(submitted),
                          },
                      },
                  },
        async () => ({
            ok: true,
            status: 200,
            text: async () =>
                JSON.stringify({
                    status: "accepted",
                    taskId: String(++submitted),
                }),
        }),
        undefined,
        { showProgress: true },
    );
    const imported: number[] = [];
    helper.attachmentImporter.importTranslatedAttachments = importResponse;
    helper.attachmentImporter.fetchAndAttachPDF = async ({ item }: any) =>
        imported.push(item.id);
    await helper.processWorker("mono");
    assert.deepEqual(imported, [3]);
    assert.deepEqual(alerts, []);
    const details = stack
        .visible()
        .filter((n) => n.textContent === "operation-progress-details");
    assert.equal(details.length, 2);
    details[0].click();
    details[1].click();
    assert.equal(alerts.length, 2);
    assert.match(alerts[0], /3 paragraphs.*pages 4, 7/);
    assert.match(alerts[1], /no translatable text/i);
    assert.deepEqual(panelArgs("operation-panel-partial"), {
        translated: 8,
        total: 10,
        unresolved: 2,
        pages: "2, 5",
    });
    assert.deepEqual(panelArgs("operation-batch-completed"), {
        kind: "partial",
        succeeded: 0,
        partial: 1,
        failed: 2,
        cancelled: 0,
        notSubmitted: 0,
    });
});

test("synchronous and recovered file deliveries retain coverage without guessing it for older engines", async () => {
    for (const quality of [
        partial,
        { outcome: "complete", translated: 10, unresolved: 0, pages: [] },
        undefined,
    ]) {
        const { helper } = harness(
            async () => ({
                status: 200,
                data: {
                    tasks: [
                        {
                            taskId: "t1",
                            state: "succeeded",
                            fileList: ["paper-mono.pdf"],
                            quality,
                        },
                    ],
                },
            }),
            async () => ({
                ok: true,
                status: 200,
                text: async () =>
                    JSON.stringify({
                        status: "success",
                        fileList: ["paper-mono.pdf"],
                        quality,
                    }),
            }),
        );
        const config = helper.getServerConfig();
        const recovered = await helper.waitForAcceptedTask(config, "t1");
        assert.deepEqual(recovered.quality, quality);
        const outcome = await helper.processSingleFile({
            fileName: "paper.pdf",
            item: {},
            config,
            endpoint: "translate",
        });
        assert.equal(outcome, quality === partial ? "partial" : "succeeded");
    }
});

test("a synchronous coverage failure with no raw engine message is reported without importing", async () => {
    const { helper, selectedItems, alerts } = harness(
        async () => ({ status: 200, data: { status: "ok", version: "4.1.8" } }),
        async () => ({
            ok: false,
            status: 422,
            text: async () =>
                JSON.stringify({
                    status: "error",
                    errorCode: "NO_TRANSLATED_TEXT",
                    quality: {
                        outcome: "untranslated",
                        translated: 0,
                        unresolved: 1,
                        pages: [6],
                    },
                    userMessage: "正文未译",
                    hint: "请核对",
                }),
        }),
    );
    selectedItems.length = 1;
    helper.attachmentImporter.importTranslatedAttachments = () =>
        assert.fail("failed translation reached the importer");
    await helper.processWorker("mono");
    assert.equal(alerts.length, 1);
    assert.match(alerts[0], /1 paragraph on source page 6/);
});

test("a restored provider failure still shows the rate-limit guidance", async () => {
    const { helper } = harness(async () => ({
        status: 200,
        data: {
            task: {
                taskId: "t1",
                state: "failed",
                result: {
                    errorCode: "API_RATE_LIMIT",
                    userMessage: "超限",
                    hint: "降低 QPS",
                },
            },
        },
    }));
    await assert.rejects(
        helper.waitForAcceptedTask(
            { ...helper.getServerConfig(), recoverableJobs: true },
            "t1",
        ),
        /HTTP 429[\s\S]*lower the request rate/,
    );
});

test("restored provider windows reach the task dialog without the failed command", async () => {
    const { helper } = harness(async () => ({
        status: 200,
        data: {
            task: {
                taskId: "t1",
                state: "failed",
                error: "CalledProcessError: private-command",
                result: {
                    errorCode: "API_RATE_LIMIT",
                    rateLimit: { requests: 12, window: 1, unit: "minute" },
                },
            },
        },
    }));
    await assert.rejects(
        helper.waitForAcceptedTask(
            { ...helper.getServerConfig(), recoverableJobs: true },
            "t1",
        ),
        (error: Error) => {
            assert.match(error.message, /12 requests per minute\b/);
            assert.doesNotMatch(
                error.message,
                /private-command|CalledProcessError/,
            );
            return true;
        },
    );
});

test("failed attachment import counts as failure even for a partial translation", async () => {
    const { helper, importResponse, alerts, panelArgs, selectedItems } =
        harness(
            async () => ({
                status: 200,
                data: { status: "ok", version: "4.1.8" },
            }),
            async () => ({
                ok: true,
                status: 200,
                text: async () =>
                    JSON.stringify({
                        status: "success",
                        fileList: ["paper-mono.pdf"],
                        quality: partial,
                    }),
            }),
            undefined,
            { showProgress: true },
        );
    selectedItems.length = 1;
    helper.attachmentImporter.importTranslatedAttachments = importResponse;
    helper.attachmentImporter.retryDelay = 0;
    helper.downloadTranslatedFile = async () => new Uint8Array();
    helper.attachmentImporter.writeTempPdf = async () => "/tmp/result.pdf";
    helper.attachmentImporter.addAttachment = async () => false;
    await helper.processWorker("mono");
    assert.equal(alerts.length, 1);
    assert.match(alerts[0], /operation-error-import-no-item/);
    assert.deepEqual(panelArgs("operation-batch-completed"), {
        kind: "failed",
        succeeded: 0,
        partial: 0,
        failed: 1,
        cancelled: 0,
        notSubmitted: 0,
    });
});

test("a mixed batch runs in order, categorizes each file once and skips unstarted files", async () => {
    const { processor } = harness(async () => ({}));
    const events: string[] = [];
    const processed: string[] = [];
    const updates: string[] = [];
    let completed;
    processor.addEventListener((event: string, data: unknown) => {
        events.push(event);
        if (event === "batchCompleted") completed = data;
    });
    const names = [
        "cancel.pdf",
        "fail.pdf",
        "skip.pdf",
        "partial.pdf",
        "ok.pdf",
    ];
    const result = await processor.processBatch(
        names.map((fileName) => ({ fileName, endpoint: "translate" })),
        async ({ fileName }: { fileName: string }) => {
            processed.push(fileName);
            switch (fileName) {
                case "cancel.pdf":
                    return "cancelled";
                case "fail.pdf":
                    throw new serverErrors.FileProcessingError("failed");
                case "partial.pdf":
                    return "partial";
                default:
                    return "succeeded";
            }
        },
        ({ phase, current, total }: any) =>
            updates.push([phase, current, total].join("/")),
        (index: number) => index === 2,
    );
    assert.deepEqual(processed, [
        "cancel.pdf",
        "fail.pdf",
        "partial.pdf",
        "ok.pdf",
    ]);
    assert.deepEqual(updates, ["file-failed/2/5", "file-cancelled/3/5"]);
    assert.deepEqual(
        { ...result },
        {
            total: 5,
            succeeded: 1,
            partial: 1,
            failed: 1,
            cancelled: 2,
            notSubmitted: 0,
        },
    );
    assert.deepEqual(events, ["batchStarted", "batchCompleted"]);
    assert.equal(completed, result);
});

function importingBatch() {
    const run = harness(
        async () => ({ status: 200, data: { status: "ok", version: "4.1.8" } }),
        async () => ({
            ok: true,
            status: 200,
            text: async () =>
                JSON.stringify({
                    status: "success",
                    fileList: ["paper-mono.pdf"],
                    filePaths: ["/output/paper-mono.pdf"],
                }),
        }),
        undefined,
        { showProgress: true },
    );
    run.selectedItems.length = 2;
    for (const item of run.selectedItems)
        Object.assign(item, { isAttachment: () => false, getField: () => "" });
    const { helper } = run;
    helper.attachmentImporter.importTranslatedAttachments = run.importResponse;
    helper.attachmentImporter.retryDelay = 0;
    const attempts = { downloads: 0, local: 0, imports: 0 };
    helper.downloadTranslatedFile = async () => {
        attempts.downloads++;
        return new Uint8Array();
    };
    helper.attachmentImporter.writeTempPdf = async () => "/temp/result.pdf";
    helper.safeExists = async () => {
        attempts.local++;
        return false;
    };
    return { ...run, attempts };
}

test("a TypeError from Zotero importFromFile stops the batch on the first attempt", async () => {
    const { helper, calls, alerts, localFile, attachments, attempts } =
        importingBatch();
    const bug = new TypeError("broken Zotero importer");
    attachments.importFromFile = async () => {
        attempts.imports++;
        throw bug;
    };
    await assert.rejects(
        helper.processWorker("mono"),
        (error: unknown) => error === bug,
    );
    assert.deepEqual(attempts, { downloads: 1, local: 0, imports: 1 });
    assert.equal(calls.posts, 1);
    assert.deepEqual(alerts, []);
    assert.deepEqual(localFile.removed, ["/temp/result.pdf"]);
});

test("a Zotero library failure does not redownload or retry local import, and the next file can succeed", async () => {
    const { helper, attachments, attempts, alerts, panelArgs, stack } =
        importingBatch();
    attachments.importFromFile = async () => {
        if (++attempts.imports === 1) throw new Error("read-only library");
        return { id: 5 };
    };
    await helper.processWorker("mono");
    assert.deepEqual(attempts, { downloads: 2, local: 0, imports: 2 });
    assert.deepEqual(alerts, []);
    stack
        .visible()
        .find((n) => n.textContent === "operation-progress-details")!
        .click();
    assert.match(alerts[0], /read-only library/);
    stack
        .visible()
        .find((n) => n.textContent === "operation-progress-close")!
        .click();
    assert.equal(stack.children.length, 0);
    assert.deepEqual(panelArgs("operation-batch-completed"), {
        kind: "mixed",
        succeeded: 1,
        partial: 0,
        failed: 1,
        cancelled: 0,
        notSubmitted: 0,
    });
});

test("partial coverage is still reported with progress disabled", async () => {
    const { helper, selectedItems, alerts } = harness(
        async () => ({ status: 200, data: { status: "ok", version: "4.1.8" } }),
        async () => ({
            ok: true,
            status: 200,
            text: async () =>
                JSON.stringify({
                    status: "success",
                    fileList: ["paper-mono.pdf"],
                    quality: partial,
                }),
        }),
        undefined,
        { showProgress: false },
    );
    selectedItems.length = 1;
    await helper.processWorker("mono");
    assert.equal(alerts.length, 1);
    assert.match(alerts[0], /paper.pdf/);
    assert.match(alerts[0], /"unresolved":2/);
    assert.match(alerts[0], /"pages":"2, 5"/);
});

test("synchronous cancellation without a task ID is counted without polling or importing", async () => {
    const { helper, calls, selectedItems, alerts, panelArgs } = harness(
        async (url) => {
            assert.ok(url.endsWith("/health"));
            return { status: 200, data: { status: "ok", version: "4.1.8" } };
        },
        async () => ({
            ok: true,
            status: 200,
            text: async () => '{"status":"cancelled"}',
        }),
        undefined,
        { showProgress: true },
    );
    selectedItems.length = 1;
    helper.attachmentImporter.importTranslatedAttachments = () =>
        assert.fail("cancelled file was imported");
    await helper.processWorker("mono");
    assert.equal(calls.posts, 1);
    assert.deepEqual(alerts, []);
    assert.deepEqual(panelArgs("operation-batch-completed"), {
        kind: "cancelled",
        succeeded: 0,
        partial: 0,
        failed: 0,
        cancelled: 1,
        notSubmitted: 0,
    });
});

test("failed downloads keep the same attempt budget before importing a local copy", async () => {
    const { helper, localFile } = harness(async () => ({}));
    let downloads = 0;
    let imported = 0;
    helper.downloadTranslatedFile = async () => {
        downloads++;
        throw new serverErrors.ServerRequestError(
            "unreachable",
            "http://localhost",
            "download",
            "offline",
        );
    };
    helper.attachmentImporter.retryDelay = 0;
    helper.safeExists = async () => true;
    localFile.bytes = new TextEncoder().encode("%PDF-1.7 test body\n%%EOF");
    helper.attachmentImporter.writeTempPdf = async () => "/temp/result.pdf";
    helper.attachmentImporter.addAttachment = async () => {
        imported++;
        return true;
    };
    await helper.attachmentImporter.fetchAndAttachPDF({
        fileName: "paper-mono.pdf",
        serverUrl: helper.getServerConfig().serverUrl,
        item: {},
        options: {},
        type: "mono",
        localPath: "/output/paper-mono.pdf",
    });
    assert.equal(downloads, 3);
    assert.equal(imported, 1);
    assert.deepEqual(localFile.removed, ["/temp/result.pdf"]);
});

test("unexpected file errors propagate unchanged and stop the batch", async () => {
    const { helper, alerts, calls } = harness(
        async () => ({ status: 200, data: { status: "ok", version: "4.1.8" } }),
        async () => ({
            ok: true,
            status: 200,
            text: async () => '{"status":"success"}',
        }),
        undefined,
        { showProgress: true },
    );
    const bug = new TypeError("broken importer");
    helper.attachmentImporter.importTranslatedAttachments = async () => {
        throw bug;
    };
    await assert.rejects(
        helper.processWorker("mono"),
        (error: unknown) => error === bug,
    );
    assert.equal(calls.posts, 1);
    assert.deepEqual(alerts, []);
});

test("cancellation in either task list ends polling without an import or error alert", async () => {
    for (const fromHistory of [true, false]) {
        const record = {
            taskId: "t1",
            status: fromHistory ? "cancelled" : "已取消",
            finished: true,
        };
        const { helper, alerts } = harness(
            async (url) => ({
                status: 200,
                data: url.endsWith("/history")
                    ? { history: [record] }
                    : { tasks: fromHistory ? [] : [record] },
            }),
            async () => ({
                ok: true,
                text: async () => '{"status":"accepted","taskId":"t1"}',
            }),
        );
        helper.attachmentImporter.importTranslatedAttachments = () =>
            assert.fail("cancelled task imported files");
        const phases: string[] = [];
        const result = await helper.processSingleFile(
            {
                fileName: "paper.pdf",
                item: {},
                config: helper.getServerConfig(),
                endpoint: "translate",
            },
            ({ phase }: { phase: string }) => phases.push(phase),
        );
        assert.equal(result, "cancelled");
        assert.deepEqual(phases, ["submitting", "accepted", "file-cancelled"]);
        assert.deepEqual(alerts, []);
    }
});

test("an unrelated service cannot receive the selected PDFs", async () => {
    const { helper, calls, alerts } = harness(async () => ({
        status: 200,
        data: "<html>Login</html>",
    }));
    await helper.processWorker("mono");
    assert.equal(calls.batch, 0);
    assert.equal(calls.posts, 0);
    assert.match(alerts[0], /server-error-unexpected-response/);
});

test("a healthy Server is checked only once before starting the batch", async () => {
    const { helper, calls, alerts } = harness(
        async () => ({
            status: 200,
            data: { status: "ok", version: "4.1.7" },
        }),
        async () => ({
            ok: true,
            status: 200,
            text: async () => '{"status":"success"}',
        }),
    );
    await helper.processWorker("mono");
    assert.equal(calls.health, 1);
    assert.equal(calls.batch, 1);
    assert.equal(alerts.length, 0);
});

test("disconnect during submission shows uncertain-submission guidance, without resubmitting", async () => {
    const { helper, calls, alerts, panelArgs } = harness(
        async () => ({ status: 200, data: { status: "ok", version: "4.1.8" } }),
        async () => {
            throw new TypeError("Failed to fetch");
        },
        undefined,
        { showProgress: true },
    );
    helper.attachmentImporter.importTranslatedAttachments = () =>
        assert.fail("disconnected batch imported an attachment");
    await helper.processWorker("mono");
    assert.deepEqual(calls, { health: 1, batch: 1, files: 1, posts: 1 });
    assert.deepEqual(panelArgs("operation-batch-completed"), {
        kind: "disconnected",
        succeeded: 0,
        partial: 0,
        failed: 1,
        cancelled: 0,
        notSubmitted: 2,
    });
    assert.equal(alerts.length, 1);
    assert.match(alerts[0], /server-error-phase-submit/);
    assert.match(alerts[0], /server-error-unreachable-help/);
});

test("a real Server's provider error retains its original explanation", async () => {
    const { helper, alerts, selectedItems } = harness(
        async () => ({ status: 200, data: { status: "ok", version: "4.1.8" } }),
        async () => ({
            ok: false,
            status: 500,
            text: async () =>
                JSON.stringify({
                    status: "error",
                    message: "Invalid API key for translation provider",
                }),
        }),
    );
    selectedItems.length = 1;
    await helper.processWorker("mono");
    assert.equal(alerts.length, 1);
    assert.match(alerts[0], /Invalid API key/);
    assert.doesNotMatch(alerts[0], /server-error-unreachable/);
});

test("repeated polling failures stop waiting and preserve the submitted-task context", async () => {
    let checks = 0;
    const { helper, calls } = harness(async () => {
        checks++;
        throw { code: "ETIMEDOUT", message: "timeout" };
    });
    await assert.rejects(
        helper.waitForAcceptedTask(helper.getServerConfig(), "task-1"),
        (error: unknown) => {
            assert.ok(error instanceof serverErrors.ServerRequestError);
            assert.equal(error.phase, "poll");
            return true;
        },
    );
    assert.equal(checks, 3);
    assert.equal(calls.posts, 0);
});

test("one interrupted poll recovers without losing or resubmitting the task", async () => {
    let checks = 0;
    const { helper, calls } = harness(async () => {
        if (++checks === 1) throw new TypeError("Failed to fetch");
        return {
            status: 200,
            data: {
                tasks: [
                    {
                        taskId: "task-1",
                        finished: true,
                        status: "success",
                        fileList: ["done.pdf"],
                    },
                ],
            },
        };
    });
    const result = await helper.waitForAcceptedTask(
        helper.getServerConfig(),
        "task-1",
    );
    assert.equal(result.status, "success");
    assert.equal(checks, 2);
    assert.equal(calls.posts, 0);
});

test("a recoverable job reads its restored record directly by task ID", async () => {
    const paths: string[] = [];
    const { helper } = harness(async (url) => {
        paths.push(new URL(url).pathname);
        return {
            status: 200,
            data: {
                status: "success",
                task: {
                    taskId: "task-1",
                    state: "succeeded",
                    fileList: ["out.pdf"],
                },
            },
        };
    });
    const result = await helper.waitForAcceptedTask(
        { ...helper.getServerConfig(), recoverableJobs: true },
        "task-1",
    );
    assert.deepEqual(paths, ["/api/tasks/task-1"]);
    assert.equal(result.fileList[0], "out.pdf");
});

test("an unknown recoverable task stops without repeatedly listing jobs", async () => {
    const paths: string[] = [];
    const { helper } = harness(async (url) => {
        paths.push(new URL(url).pathname);
        return {
            status: 404,
            data: { status: "error", errorType: "TaskNotFound" },
        };
    });
    await assert.rejects(
        helper.waitForAcceptedTask(
            { ...helper.getServerConfig(), recoverableJobs: true },
            "task-1",
        ),
        /operation-error-task-missing/,
    );
    assert.deepEqual(paths, ["/api/tasks/task-1"]);
});

test("a lost response retries the same submission ID only on a recoverable Server", async () => {
    const submittedIds: string[] = [];
    const { helper } = harness(
        async () => assert.fail("a synchronous success does not need polling"),
        async (options) => {
            const requestId = (options.headers as Record<string, string>)[
                "X-PDF2zh-Request-Id"
            ];
            submittedIds.push(requestId);
            if (submittedIds.length === 1) throw new TypeError("NetworkError");
            return {
                ok: true,
                status: 200,
                text: async () => '{"status":"success","fileList":["out.pdf"]}',
            };
        },
    );
    const outcome = await helper.sendRequest(
        { fileName: "paper.pdf", base64: "mock" },
        { ...helper.getServerConfig(), recoverableJobs: true },
        "translate",
    );
    assert.equal(outcome.status, "success");
    assert.deepEqual(submittedIds, [clientRequestId, clientRequestId]);
});

test("a stalled recoverable upload aborts after ten minutes and replays with the remaining window", async () => {
    const clock = uploadClock();
    const attempts: RequestInit[] = [];
    const { helper } = harness(
        async () => assert.fail("this synchronous result needs no polling"),
        async (options) => {
            attempts.push(options);
            if (attempts.length === 1) {
                return new Promise((_resolve, reject) =>
                    options.signal?.addEventListener(
                        "abort",
                        () => reject(new Error("Fetch aborted")),
                        { once: true },
                    ),
                );
            }
            return {
                ok: true,
                status: 200,
                text: async () => '{"status":"success","fileList":["out.pdf"]}',
            };
        },
        undefined,
        {},
        clock,
    );
    const submission = helper.sendRequest(
        { fileName: "paper.pdf", base64: "mock" },
        { ...helper.getServerConfig(), recoverableJobs: true },
        "translate",
    );
    assert.deepEqual(clock.scheduled, [600_000]);
    clock.advance(599_999);
    assert.equal(attempts[0].signal?.aborted, false);
    clock.advance(1);
    assert.equal((await submission).status, "success");
    assert.deepEqual(clock.scheduled, [600_000, 29_000]);
    assert.equal(attempts[0].signal?.aborted, true);
    assert.equal(attempts[1].signal?.aborted, false);
    assert.equal(attempts[1].body, attempts[0].body);
    assert.deepEqual(attempts[1].headers, attempts[0].headers);
    assert.equal(clock.pendingTimers(), 0);
});

test("the recoverable submission deadline also aborts stalled response bodies", async () => {
    const clock = uploadClock();
    const signals: AbortSignal[] = [];
    const bodyReading = [
        Promise.withResolvers<void>(),
        Promise.withResolvers<void>(),
    ];
    const { helper, calls } = harness(
        async () => assert.fail("no complete acknowledgement was received"),
        async ({ signal }) => ({
            ok: true,
            status: 200,
            text: () =>
                new Promise((_resolve, reject) => {
                    if (!signal) return;
                    signals.push(signal);
                    signal.addEventListener(
                        "abort",
                        () => reject(new Error("Body aborted")),
                        { once: true },
                    );
                    bodyReading[signals.length - 1].resolve();
                }),
        }),
        undefined,
        {},
        clock,
    );
    const submission = helper.sendRequest(
        { fileName: "paper.pdf", base64: "mock" },
        { ...helper.getServerConfig(), recoverableJobs: true },
        "translate",
    );
    assert.deepEqual(clock.scheduled, [600_000]);
    const rejected = assert.rejects(
        submission,
        (error: unknown) =>
            error instanceof serverErrors.ServerRequestError &&
            error.kind === "timeout" &&
            error.phase === "submit",
    );
    await bodyReading[0].promise;
    clock.advance(600_000);
    await bodyReading[1].promise;
    assert.deepEqual(clock.scheduled, [600_000, 29_000]);
    clock.advance(29_000);
    await rejected;
    assert.equal(calls.posts, 2);
    assert.deepEqual(
        signals.map((signal) => signal.aborted),
        [true, true],
    );
    assert.equal(clock.pendingTimers(), 0);
});

test("a legacy synchronous upload keeps waiting without a deadline or a replay", async () => {
    const clock = uploadClock();
    const pendingResponse = Promise.withResolvers<unknown>();
    const { helper, calls } = harness(
        async () => assert.fail("this synchronous result needs no polling"),
        async (options) => {
            assert.equal(options.signal, undefined);
            return pendingResponse.promise;
        },
        undefined,
        {},
        clock,
    );
    const submission = helper.sendRequest(
        { fileName: "paper.pdf", base64: "mock" },
        helper.getServerConfig(),
        "translate",
    );
    clock.advance(600_001);
    pendingResponse.resolve({
        ok: true,
        status: 200,
        text: async () => '{"status":"success","fileList":["out.pdf"]}',
    });
    assert.equal((await submission).status, "success");
    assert.equal(calls.posts, 1);
    assert.deepEqual(clock.scheduled, []);
});

test("recoverable submission keeps the request body and polls the Server's task ID after repeated disconnects", async () => {
    const taskId = "146356f7-7510-4823-a7d2-102f071220c7";
    const submissions: RequestInit[] = [];
    const polls: string[] = [];
    const progress: string[] = [];
    const { helper } = harness(
        async (url) => {
            polls.push(new URL(url).pathname);
            return {
                status: 200,
                data: {
                    task: { taskId, state: "succeeded", fileList: ["out.pdf"] },
                },
            };
        },
        async (options) => {
            submissions.push(options);
            if (submissions.length === 1) throw new Error("Request timed out");
            if (submissions.length === 2)
                throw new TypeError("Failed to fetch");
            if (submissions.length === 3) {
                return {
                    ok: false,
                    status: 502,
                    text: async () => "Gateway restarting",
                };
            }
            if (submissions.length === 4) {
                return {
                    ok: false,
                    status: 429,
                    text: async () =>
                        '{"status":"error","message":"Queue full"}',
                };
            }
            return {
                ok: true,
                status: 200,
                text: async () =>
                    JSON.stringify({ status: "accepted", taskId }),
            };
        },
    );
    const result = await helper.sendRequest(
        { fileName: "paper.pdf", base64: "mock" },
        { ...helper.getServerConfig(), recoverableJobs: true },
        "translate",
        (event: { phase: string }) => progress.push(event.phase),
    );
    assert.equal(result.fileList[0], "out.pdf");
    assert.equal(submissions.length, 5);
    assert.equal(submissions[2].signal?.aborted, true);
    assert.equal(submissions[3].signal?.aborted, true);
    assert.equal(submissions[4].signal?.aborted, false);
    for (const attempt of submissions) {
        assert.equal(
            (attempt.headers as Record<string, string>)["X-PDF2zh-Request-Id"],
            clientRequestId,
        );
        assert.equal(attempt.body, submissions[0].body);
    }
    assert.deepEqual(polls, [`/api/tasks/${taskId}`]);
    assert.equal(progress.filter((phase) => phase === "accepted").length, 1);
});

test("a recoverable submission reports an initial queue rejection without replaying it", async () => {
    const { helper, calls } = harness(
        async () => assert.fail("a rejected submission has no task to poll"),
        async () => ({
            ok: false,
            status: 429,
            text: async () => '{"status":"error","message":"Queue full"}',
        }),
    );
    await assert.rejects(
        helper.sendRequest(
            { fileName: "paper.pdf", base64: "mock" },
            { ...helper.getServerConfig(), recoverableJobs: true },
            "translate",
        ),
        /Queue full/,
    );
    assert.equal(calls.posts, 1);
});

test("losing the body of an initial 429 does not make the submission ambiguous", async () => {
    const { helper, calls } = harness(
        async () => assert.fail("a rejected submission has no task to poll"),
        async () => ({
            ok: false,
            status: 429,
            text: async () => {
                throw new TypeError("Incomplete response");
            },
        }),
    );
    await assert.rejects(
        helper.sendRequest(
            { fileName: "paper.pdf", base64: "mock" },
            { ...helper.getServerConfig(), recoverableJobs: true },
            "translate",
        ),
        (error: unknown) =>
            error instanceof serverErrors.ServerRequestError &&
            error.status === 429,
    );
    assert.equal(calls.posts, 1);
});

test("a recoverable poll waits through a transient gateway response without another POST", async () => {
    const taskId = "task-1";
    const paths: string[] = [];
    const updates: string[] = [];
    const { helper, calls } = harness(async (url) => {
        paths.push(new URL(url).pathname);
        if (paths.length === 1) {
            return { status: 503, data: "Server restarting" };
        }
        return {
            status: 200,
            data: {
                task: { taskId, state: "succeeded", fileList: ["out.pdf"] },
            },
        };
    });
    const result = await helper.waitForAcceptedTask(
        { ...helper.getServerConfig(), recoverableJobs: true },
        taskId,
        (update: { message: string }) => updates.push(update.message),
    );
    assert.equal(result.fileList[0], "out.pdf");
    assert.deepEqual(paths, ["/api/tasks/task-1", "/api/tasks/task-1"]);
    assert.deepEqual(updates, ["operation-progress-reconnecting"]);
    assert.equal(calls.posts, 0);
});

test("an explicitly running recoverable task does not import stale success metadata", async () => {
    const taskId = "task-1";
    let polls = 0;
    const { helper } = harness(async () => {
        const task =
            ++polls === 1
                ? {
                      taskId,
                      state: "running",
                      status: "success",
                      fileList: ["stale.pdf"],
                  }
                : { taskId, state: "succeeded", fileList: ["out.pdf"] };
        return { status: 200, data: { task } };
    });
    const result = await helper.waitForAcceptedTask(
        { ...helper.getServerConfig(), recoverableJobs: true },
        taskId,
    );
    assert.equal(result.fileList[0], "out.pdf");
    assert.equal(polls, 2);
});

test("cancellation waits for worker cleanup before returning a result", async () => {
    const taskId = "task-1";
    const frames = [
        {
            taskId,
            state: "cancelling",
            status: "success",
            fileList: ["stale.pdf"],
        },
        { taskId, state: "cancelled" },
    ];
    const { helper } = harness(async () => ({
        status: 200,
        data: { task: frames.shift() },
    }));
    const result = await helper.waitForAcceptedTask(
        { ...helper.getServerConfig(), recoverableJobs: true },
        taskId,
    );
    assert.equal(result.status, "cancelled");
    assert.equal(frames.length, 0);
});

test("older Servers can still provide completed tasks through history", async () => {
    const { helper } = harness(async (url) =>
        url.endsWith("/tasks")
            ? { status: 404, data: {} }
            : {
                  status: 200,
                  data: {
                      history: [
                          {
                              taskId: "task-1",
                              finished: true,
                              status: "success",
                              fileList: ["done.pdf"],
                          },
                      ],
                  },
              },
    );
    const result = await helper.waitForAcceptedTask(
        helper.getServerConfig(),
        "task-1",
    );
    assert.equal(result.status, "success");
});

test("custom provider snapshots replace the selected configuration, including removed fields", () => {
    const { getActiveProvider, apis } = harness(async () => ({}));
    const active = {
        service: "Lab Gateway",
        apiType: "openai-compatible",
        activate: true,
        apiKey: "test-only",
        apiUrl: "https://example.test/v1",
        model: "test-model",
        extraData: { one: 1, two: 2, three: 3, four: 4, five: 5 },
    };
    apis.set("lab", active);
    assert.equal(
        Object.keys(getActiveProvider("Lab Gateway").extraData).length,
        5,
    );
    apis.set("lab", { ...active, extraData: { one: false, two: 0 } });
    const snapshot = getActiveProvider("Lab Gateway");
    assert.equal(snapshot.configMode, "replace");
    assert.equal(snapshot.apiType, "openai-compatible");
    assert.deepEqual(snapshot.extraData, { one: false, two: 0 });
});

const failoverHealth = {
    status: "ok",
    version: "test",
    llmFailover: true,
    llmFailoverServices: [
        "openai",
        "openaicompatible",
        "ollama",
        "siliconflow",
    ],
    customServices: true,
    llmApiProtocols: [
        "openai-compatible",
        "openai-responses",
        "anthropic-messages",
    ],
};

function failoverHarness(overrides = {}, enabled = true) {
    const requests: any[] = [];
    const fixture = harness(
        async () => ({
            status: 200,
            data: { ...failoverHealth, ...overrides },
        }),
        async ({ body }) => {
            requests.push(JSON.parse(String(body)));
            return { ok: true, text: async () => '{"status":"success"}' };
        },
        undefined,
        { llmFailover: enabled },
    );
    const { apis, helper } = fixture;
    helper.getServerConfig = () => ({
        serverUrl: "http://localhost:8890/",
        engine: "pdf2zh_next",
        next_service: "openai",
        mono: "true",
    });
    for (const [name, extra] of [
        [
            "Lab",
            { apiType: "openai-responses", extraData: { nested: { n: 5 } } },
        ],
        ["ollama", { apiKey: "" }],
        ["openai", { extraData: { gpt: true } }],
        ["silicon", {}],
        ["Chat", { apiType: "openai-compatible" }],
        ["Claude", { apiType: "anthropic-messages" }],
        ["bing", {}],
        ["siliconflowfree", {}],
        ["qwen-mt", {}],
        ["deepl", {}],
        ["Inactive", { apiType: "openai-compatible", activate: false }],
        ["Empty", { apiType: "openai-compatible", model: " " }],
        ["NoURL", { apiType: "openai-compatible", apiUrl: " " }],
        ["xinference", { apiUrl: "" }],
        ["azure-openai", { apiUrl: "" }],
        ["openailiked", { apiUrl: "" }],
        ["gemini", { apiKey: " " }],
        ["unknown", {}],
        ["Bad protocol", { apiType: "unsupported" }],
    ] as const) {
        apis.set(name, {
            key: `row-${name}`,
            service: name,
            activate: true,
            apiKey: `secret-${name}`,
            apiUrl: "https://private.example.test/v1",
            model: `${name}-model`,
            ...extra,
        });
    }
    const send = (
        endpoint = "translate",
        fileName = "paper.pdf",
        config = {},
    ) =>
        helper.sendRequest(
            { fileName, base64: "offline-fixture" },
            { ...helper.getServerConfig(), ...config },
            endpoint,
        );
    return { ...fixture, requests, send };
}

test("custom Chat gets /v1 on the primary and backup request without changing other providers", async () => {
    const { apis, requests, send } = failoverHarness();
    for (const service of ["Chat", "Lab", "Claude", "openai"]) {
        apis.get(service).apiUrl = "https://gateway.test/";
    }
    await send("translate", "paper.pdf", { next_service: "Chat" });
    await send();
    assert.equal(requests[0].llm_api.apiUrl, "https://gateway.test/v1");
    const { llm_api, llm_fallbacks } = requests[1];
    assert.equal(llm_api.apiUrl, "https://gateway.test/");
    const backups = new Map(
        llm_fallbacks.map((api: any) => [api.service, api.apiUrl]),
    );
    assert.equal(backups.get("Chat"), "https://gateway.test/v1");
    assert.equal(backups.get("Lab"), "https://gateway.test/");
    assert.equal(backups.get("Claude"), "https://gateway.test/");
});

test("custom Chat also defaults to /v1 while PDF-only tools keep the original URL", async () => {
    const { apis, requests, send } = failoverHarness({}, false);
    apis.get("Chat").apiUrl = "https://gateway.test";
    const config = { engine: "pdf2zh_next", next_service: "Chat" };
    await send("translate", "paper.pdf", config);
    await send("crop", "paper.pdf", config);
    assert.equal(requests[0].llm_api.apiUrl, "https://gateway.test/v1");
    assert.equal(requests[1].llm_api.apiUrl, "https://gateway.test");
});

test("single-provider Chat defaults only a bare host, preserving queries and explicit paths", async () => {
    const { apis, requests, send } = failoverHarness({}, false);
    for (const [input, expected] of [
        ["https://gateway.test", "https://gateway.test/v1"],
        [
            "http://[::1]:8080/?tenant=a%2Fb",
            "http://[::1]:8080/v1?tenant=a%2Fb",
        ],
        ["https://gateway.test/v1/", "https://gateway.test/v1/"],
        ["https://gateway.test/custom", "https://gateway.test/custom"],
        [
            "https://gateway.test/chat/completions",
            "https://gateway.test/chat/completions",
        ],
    ]) {
        apis.get("Chat").apiUrl = input;
        await send("translate", "paper.pdf", { next_service: "Chat" });
        assert.equal(requests.at(-1).llm_api.apiUrl, expected);
    }
});

test("Next sends each provider's RPM independently, including aliases and custom protocols", async () => {
    const { apis, send, requests } = failoverHarness({ llmRpm: true });
    apis.get("openai").rpm = 60;
    apis.get("Lab").rpm = 2;
    apis.get("Claude").rpm = 3;
    apis.get("Chat").rpm = 4;
    apis.get("ollama").rpm = 7;
    apis.get("silicon").rpm = 8;
    const submission = send();
    apis.get("Lab").rpm = 99;
    await submission;
    const body = requests[0];
    assert.equal(body.llm_api.rpm, 60);
    assert.deepEqual(body.llm_api.extraData, { gpt: true });
    assert.deepEqual(
        body.llm_fallbacks.map((api: any) => [api.service, api.rpm]),
        [
            ["Lab", 2],
            ["ollama", undefined],
            ["silicon", undefined],
            ["Chat", 4],
            ["Claude", 3],
        ],
    );
});

test("single-provider Next translations apply RPM only on supported adapters", async () => {
    const { apis, send, requests } = failoverHarness({ llmRpm: true }, false);
    for (const service of [
        "openai",
        "openailiked",
        "openaicompatible",
        "AliyunDashScope",
        "aliyundashscope",
        "deepseek",
        "modelscope",
        "ModelScope",
        "zhipu",
        "gemini",
        "grok",
        "groq",
    ]) {
        apis.set(service, { ...apis.get("openai"), service, rpm: 1 });
        await send("translate", "paper.pdf", { next_service: service });
        assert.equal(requests.at(-1).llm_api.rpm, 1, service);
    }
    for (const endpoint of ["compare", "crop-compare"]) {
        await send(endpoint);
        assert.equal(requests.at(-1).llm_api.rpm, 1);
    }
    requests.length = 0;
    await send("crop");
    await send("compare", "paper-dual.pdf");
    for (const service of [
        "ollama",
        "silicon",
        "qwen-mt",
        "azure-openai",
        "deepl",
    ]) {
        apis.get(service).rpm = 8;
        await send("translate", "paper.pdf", { next_service: service });
    }
    for (const body of requests) assert.equal("rpm" in body.llm_api, false);
});

test("a configured primary or backup RPM requires explicit Server support before reading a batch or posting directly", async () => {
    for (const enabled of [true, false]) {
        for (const llmRpm of [undefined, false, "true"]) {
            const { apis, send, helper, calls, alerts } = failoverHarness(
                { llmRpm },
                enabled,
            );
            apis.get(enabled ? "Lab" : "openai").rpm = 5;
            await helper.processWorker("mono");
            assert.match(alerts.join(""), /rpm-server/);
            assert.equal(calls.files, 0);
            await assert.rejects(send(), /rpm-server/);
            assert.equal(calls.posts, 0);
        }
    }
});

test("unset, malformed or inapplicable RPM does not change a legacy single-provider request", async () => {
    const { apis, send, calls, requests } = failoverHarness({}, false);
    apis.get("Lab").rpm = 3;
    for (const rpm of [
        undefined,
        0,
        -1,
        1.5,
        "3",
        true,
        Number.MAX_SAFE_INTEGER + 1,
    ]) {
        apis.get("openai").rpm = rpm;
        await send();
        assert.equal("rpm" in requests.at(-1).llm_api, false);
    }
    assert.equal(calls.health, 0);
});

test("failover sends independent configured providers in list order after the selected primary", async () => {
    const { send, requests, apis, logs, cache } = failoverHarness();
    const submission = send();
    cache.get("Lab").extraData.nested.n = 11;
    apis.get("Lab").extraData.nested.n = 10;
    apis.get("openai").apiKey = "changed-after-submit";
    await submission;
    const body = requests[0];
    assert.equal(body.llm_failover, true);
    assert.equal(body.llm_api.service, "openai");
    assert.equal(body.llm_api.apiKey, "secret-openai");
    assert.deepEqual(body.llm_api.extraData, { gpt: true });
    assert.deepEqual(
        body.llm_fallbacks.map((api: any) => api.service),
        ["Lab", "ollama", "silicon", "Chat", "Claude"],
    );
    assert.deepEqual(body.llm_fallbacks[0], {
        service: "Lab",
        apiKey: "secret-Lab",
        apiType: "openai-responses",
        model: "Lab-model",
        apiUrl: "https://private.example.test/v1",
        extraData: { nested: { n: 5 } },
        configMode: "replace",
    });
    for (const api of [body.llm_api, ...body.llm_fallbacks]) {
        assert.equal(api.configMode, "replace");
        assert.equal("activate" in api || "key" in api, false);
    }
    assert.doesNotMatch(JSON.stringify(body), /secret-Inactive|failoverPlan/);
    assert.doesNotMatch(
        JSON.stringify(logs),
        /secret-|private\.example|offline-fixture/,
    );
});

test("failover blocks unsupported capabilities before any PDF is read or posted", async () => {
    for (const overrides of [
        { llmFailover: "true" },
        { llmFailoverServices: undefined },
        { llmFailoverServices: [...failoverHealth.llmFailoverServices, 1] },
        { llmFailoverServices: ["openai", "ollama", "silicon"] },
        { llmFailoverServices: ["openaicompatible", "ollama", "silicon"] },
        { llmApiProtocols: ["openai-responses"] },
        { llmApiProtocols: ["openai-responses", "anthropic-messages"] },
        { customServices: false },
    ]) {
        const { helper, calls, alerts } = failoverHarness(overrides);
        await helper.processWorker("mono");
        assert.equal(calls.files, 0);
        assert.equal(calls.posts, 0);
        assert.match(alerts.join(""), /failover-server/);
    }
});

test("failover cannot promote a backup when the selected primary is missing or incomplete", async () => {
    const { send, apis, calls } = failoverHarness();
    for (const next_service of [
        "missing",
        "Inactive",
        "NoURL",
        "bing",
        "gemini",
    ]) {
        await assert.rejects(
            send("translate", "paper.pdf", { next_service }),
            /failover-primary/,
        );
    }
    apis.delete("openai");
    await assert.rejects(send(), /failover-primary/);
    assert.equal(calls.posts, 0);
});

test("failover skips saved placeholders, invalid endpoints and malformed options before they reach the Server", async () => {
    const { send, apis, requests } = failoverHarness();
    const original = apis.get("Chat");
    apis.clear();
    apis.set("openai", {
        ...original,
        apiType: undefined,
        service: "openai",
        apiUrl: "",
    });
    for (const [service, fields] of Object.entries({
        Placeholder: { apiKey: " null " },
        MissingModel: { model: "NONE" },
        BadHost: { apiUrl: "https://bad host.example" },
        Port: { apiUrl: "http://localhost:0" },
        UserInfo: { apiUrl: "https://user:pwd@private.example.test/" },
        Malformed: { extraData: [] },
        "https://example.test": {},
    }))
        apis.set(service, { ...original, service, ...fields });
    await send();
    assert.equal("llm_fallbacks" in requests[0], false);
});

test("failover validates an alternate DeepSeek Flash adapter and refuses unsupported direct submissions", async () => {
    const { send, apis, calls } = failoverHarness({
        llmFailoverServices: [
            ...failoverHealth.llmFailoverServices,
            "deepseek",
        ],
    });
    apis.set("deepseek", {
        ...apis.get("openai"),
        service: "deepseek",
        model: "deepseek-flash",
    });
    await assert.rejects(send(), /flash-server/);
    assert.equal(calls.posts, 0);
});

test("Next translates without loading the preferences page and freezes a single provider at preflight", async () => {
    const { helper, apis, calls, requests } = failoverHarness({}, false);
    const snapshot = {
        service: "openai",
        model: "openai-model",
        apiKey: "secret-openai",
        apiUrl: "https://private.example.test/v1",
        configMode: "replace",
        extraData: { gpt: true },
    };
    const prepare = helper.prepareFileData;
    helper.prepareFileData = async () => {
        apis.get("openai").apiKey = "changed-after-preflight";
        return prepare();
    };
    await helper.processWorker("mono");
    assert.equal(calls.health, 1);
    assert.equal(requests.length, 3);
    for (const { llm_api: sent } of requests) assert.deepEqual(sent, snapshot);
});

test("failover reuses the preflight and the original provider snapshot for a batch", async () => {
    const { helper, calls, apis, requests } = failoverHarness();
    helper.attachmentImporter.importTranslatedAttachments = async () =>
        apis.clear();
    await helper.processWorker("mono");
    assert.equal(calls.health, 1);
    assert.equal(requests.length, 3);
    for (const body of requests) {
        assert.equal(body.llm_failover, true);
        assert.equal(body.llm_api.service, "openai");
        assert.equal(body.llm_fallbacks.length, 5);
        assert.equal("failoverPlan" in body, false);
    }
});

test("failover applies only to Next operations translating an original PDF with backups", async () => {
    const { send, apis, requests } = failoverHarness();
    await send("compare");
    await send("crop-compare");
    assert.deepEqual(
        requests.splice(0).map((body) => body.llm_failover),
        [true, true],
    );
    await send("crop");
    await send("compare", "paper-dual.pdf");
    for (const key of apis.keys()) if (key !== "openai") apis.delete(key);
    await send();
    const disabled = failoverHarness({}, false);
    await disabled.send();
    for (const body of [...requests, ...disabled.requests]) {
        assert.equal(body.llm_api.service, "openai");
        assert.equal("llm_failover" in body || "llm_fallbacks" in body, false);
    }
});

const switched = {
    current: "Lab",
    switches: 1,
    round: 1,
    state: "active",
    history: [{ from: "openai", to: "Lab", reason: "quota" }],
    providers: [
        {
            service: "openai",
            requests: 3,
            failures: 1,
            tokens: 156,
            reason: "quota",
        },
        { service: "Lab", requests: 7, failures: 0, tokens: 222, reason: "" },
    ],
};

test("failover progress shows the current provider, reason and retry wait, then summarizes usage", async () => {
    for (const nested of [true, false]) {
        let polls = 0;
        const { helper, calls } = harness(
            async () => {
                const result = {
                    status: "success",
                    fileList: ["paper-mono.pdf"],
                };
                const task =
                    ++polls < 3
                        ? {
                              state: "running",
                              message: "Translating",
                              progress: 35,
                              failover: {
                                  ...switched,
                                  state: polls === 1 ? "active" : "waiting",
                              },
                          }
                        : {
                              state: "succeeded",
                              ...(nested
                                  ? {
                                        result: {
                                            ...result,
                                            failover: switched,
                                        },
                                    }
                                  : { ...result, failover: switched }),
                          };
                return {
                    status: 200,
                    data: { task: { ...task, taskId: "t1" } },
                };
            },
            async () => ({
                ok: true,
                status: 200,
                text: async () => '{"status":"accepted","taskId":"t1"}',
            }),
        );
        const progress: string[] = [];
        await helper.processSingleFile(
            {
                item: {},
                fileName: "paper.pdf",
                endpoint: "translate",
                config: { ...helper.getServerConfig(), recoverableJobs: true },
            },
            (update: unknown) =>
                progress.push(helper.formatJobProgressText(update)),
        );
        assert.equal(calls.posts, 1);
        assert.match(progress[2], /35%.*Translating/);
        assert.match(progress[2], /failover-current.*Lab/);
        assert.match(progress[2], /openai.*Lab.*failover-quota/i);
        assert.match(progress[3], /failover-waiting/);
        assert.match(
            progress.at(-1)!,
            /operation-panel-done.*failover-summary.*Lab/s,
        );
        assert.match(progress.at(-1)!, /openai.*156.*Lab.*222/s);
    }
});

test("failover exhaustion remains actionable for synchronous and recovered jobs without payload logging", async () => {
    const failure = {
        status: "error",
        userMessage: "Check all providers",
        failover: { ...switched, state: "exhausted", round: 2 },
        internal: "private-payload-marker",
    };
    const { helper, logs } = harness(
        async () => ({
            status: 200,
            data: {
                task: {
                    ...failure,
                    taskId: "t1",
                    state: "failed",
                    result: { status: "error" },
                },
            },
        }),
        async () => ({
            ok: false,
            status: 422,
            text: async () => JSON.stringify(failure),
        }),
    );
    const config = { ...helper.getServerConfig(), recoverableJobs: true };
    for (const send of [
        () => helper.waitForAcceptedTask(config, "t1"),
        () =>
            helper.sendRequest(
                { fileName: "paper.pdf", base64: "offline-fixture" },
                config,
                "translate",
            ),
    ]) {
        await assert.rejects(send(), (error: Error) => {
            assert.match(error.message, /failover-exhausted/);
            assert.match(error.message, /Check all providers/);
            assert.match(error.message, /openai.*failover-quota/i);
            return true;
        });
    }
    assert.doesNotMatch(JSON.stringify(logs), /private-payload-marker/);
});

test("failover summary localizes common HTTP failures and keeps unknown reason text private", async () => {
    const failover = {
        ...switched,
        history: [
            { from: "openai", to: "Lab", reason: "502" },
            { from: "Lab", to: "Test", reason: "418" },
            { from: "Test", to: "Next", reason: "private-error-marker" },
        ],
    };
    const { helper } = harness(
        async () => ({}),
        async () => ({
            ok: true,
            status: 200,
            text: async () =>
                JSON.stringify({
                    status: "success",
                    failover,
                    quality: partial,
                }),
        }),
    );
    const progress: string[] = [];
    await helper.processSingleFile(
        {
            item: {},
            fileName: "paper.pdf",
            endpoint: "translate",
            config: helper.getServerConfig(),
        },
        (update: unknown) =>
            progress.push(helper.formatJobProgressText(update)),
    );
    const summary = progress.at(-1)!;
    assert.match(summary, /operation-panel-partial/);
    assert.match(summary, /failover-http-502/);
    assert.match(summary, /HTTP 418/);
    assert.doesNotMatch(summary, /private-error-marker/);
});

test("custom providers are blocked before translation on old Servers and submitted to capable ones", async () => {
    for (const supported of [false, true]) {
        const submitted: any[] = [];
        const { helper, apis } = harness(
            async () => ({
                status: 200,
                data: {
                    status: "ok",
                    version: "4.1.8",
                    customServices: supported,
                },
            }),
            async (options) => {
                submitted.push(JSON.parse(String(options.body)));
                return { ok: true, text: async () => '{"status":"success"}' };
            },
        );
        apis.set("lab", {
            activate: true,
            service: "Lab Gateway",
            apiType: "openai-compatible",
            configMode: "replace",
            apiKey: "test-only",
            apiUrl: "https://example.test/v1",
            model: "test-model",
            extraData: {},
        });
        const send = () =>
            helper.sendRequest(
                { fileName: "paper.pdf", base64: "offline-fixture" },
                { ...helper.getServerConfig(), next_service: "Lab Gateway" },
                "translate",
            );
        if (supported) {
            await send();
            assert.equal(submitted.length, 1);
            assert.equal(submitted[0].llm_api.configMode, "replace");
        } else {
            await assert.rejects(send(), /custom-service-server-required/);
            assert.equal(submitted.length, 0);
        }
    }
});

test("native API protocols require Server support or an available local bridge before submitting the PDF", async () => {
    for (const [apiType, protocols, submit, endpoint = "translate"] of [
        ["openai-responses", undefined, false],
        ["openai-responses", ["anthropic-messages"], false],
        ["openai-responses", ["openai-responses"], true],
        [
            "anthropic-messages",
            ["openai-responses", "anthropic-messages"],
            true,
        ],
        ["openai-responses", undefined, false, "compare"],
        ["anthropic-messages", ["anthropic-messages"], true, "crop-compare"],
    ] as const) {
        const submitted: any[] = [];
        const { helper, calls, apis } = harness(
            async () => ({
                status: 200,
                data: {
                    status: "ok",
                    customServices: true,
                    llmApiProtocols: protocols,
                },
            }),
            async (options) => {
                submitted.push(JSON.parse(String(options.body)).llm_api);
                return { ok: true, text: async () => '{"status":"success"}' };
            },
        );
        apis.set("lab", {
            service: "Lab Gateway",
            activate: true,
            apiType,
            apiKey: "test-only",
            apiUrl: "https://example.test/v1",
            model: "test-model",
            extraData: { openai_compatible_reasoning_effort: "low" },
        });
        const send = helper.sendRequest(
            { fileName: "paper.pdf", base64: "offline-fixture" },
            { ...helper.getServerConfig(), next_service: "Lab Gateway" },
            endpoint,
        );
        if (submit) {
            await send;
            assert.equal(submitted[0]?.apiType, apiType);
            assert.equal(submitted[0]?.configMode, "replace");
        } else {
            await assert.rejects(send, /responses-bridge-unavailable/);
            assert.equal(calls.posts, 0);
        }
        assert.equal(calls.health, 1);
    }
});

test("native API batches reuse the preflight health response", async () => {
    const submitted: Record<string, unknown>[] = [];
    const { helper, calls, alerts, apis } = harness(
        async () => ({
            status: 200,
            data: {
                status: "ok",
                version: "4.1.8",
                llmApiProtocols: ["openai-responses"],
            },
        }),
        async ({ body }) => {
            submitted.push(JSON.parse(String(body)));
            return { ok: true, text: async () => '{"status":"success"}' };
        },
    );
    apis.set("lab", {
        activate: true,
        service: "Lab Gateway",
        apiType: "openai-responses",
        apiKey: "test-only",
        model: "test-model",
    });

    const config = helper.getServerConfig();
    helper.getServerConfig = () => ({ ...config, next_service: "Lab Gateway" });
    await helper.processWorker("mono");

    assert.equal(calls.health, 1);
    assert.equal(submitted.length, 3);
    assert.deepEqual(alerts, []);
    for (const body of submitted) {
        assert.equal(
            (body.llm_api as { apiType: string }).apiType,
            "openai-responses",
        );
        assert.equal("serverCapabilities" in body, false);
    }
});

test("PDF-only operations submit to older Servers without the selected native API", async () => {
    const submitted: { url: string; body: Record<string, unknown> }[] = [];
    const { helper, calls, apis } = harness(
        async () => ({
            status: 200,
            data: { status: "ok", version: "4.1.8", customServices: true },
        }),
        async ({ body }, url) => {
            submitted.push({ url, body: JSON.parse(String(body)) });
            return {
                ok: true,
                text: async () =>
                    '{"status":"success","fileList":["output.pdf"]}',
            };
        },
    );
    apis.set("lab", {
        service: "Lab Gateway",
        activate: true,
        apiType: "anthropic-messages",
        apiKey: "test-only",
        apiUrl: "https://example.test/v1",
        model: "test-model",
    });
    for (const [endpoint, fileName] of [
        ["crop", "paper.pdf"],
        ["compare", "paper-dual.pdf"],
        ["crop-compare", "paper-dual.pdf"],
        ["crop-compare", "paper-dual-cut.pdf"],
        ["crop", "paper-dual.pdf"],
    ] as const) {
        const config = {
            ...helper.getServerConfig(),
            engine: "pdf2zh_next",
            next_service: "Lab Gateway",
        };
        const result = await helper.sendRequest(
            { fileName, base64: "offline-fixture" },
            config,
            endpoint,
        );
        const request = submitted.at(-1)!;
        const serviceField = "next_service";
        assert.equal(result.status, "success");
        assert.equal(request.url, `http://localhost:8890/${endpoint}`);
        assert.equal(Object.hasOwn(request.body, "llm_api"), false);
        assert.equal(request.body[serviceField], "bing");
        assert.equal(config[serviceField], "Lab Gateway");
    }
    assert.equal(calls.health, 0);
    assert.equal(calls.posts, 5);
});

test("local attachment fallback validates PDF bytes before importing into Zotero", async () => {
    const { helper, localFile } = harness(async () => ({}));
    let writes = 0;
    let imports = 0;
    helper.safeExists = async () => true;
    helper.attachmentImporter.writeTempPdf = async () => {
        writes++;
        return "/tmp/test.pdf";
    };
    helper.attachmentImporter.addAttachment = async () => {
        imports++;
        return true;
    };
    const params = {
        localPath: "/output/result.pdf",
        fileName: "result.pdf",
        item: {},
        serverUrl: helper.getServerConfig().serverUrl,
        options: {},
        type: "mono",
    };
    for (const data of [
        "",
        "<html>Gateway error</html>",
        "%PDF-1.7 truncated",
    ]) {
        localFile.bytes = new TextEncoder().encode(data);
        await assert.rejects(
            helper.attachmentImporter.attachFromLocalPath(params),
            /不是完整 PDF/,
        );
    }
    assert.equal(writes, 0);
    assert.equal(imports, 0);
    localFile.bytes = new TextEncoder().encode("%PDF-1.7 test body\n%%EOF");
    assert.equal(
        await helper.attachmentImporter.attachFromLocalPath(params),
        true,
    );
    assert.equal(imports, 1);
    assert.deepEqual(localFile.removed, ["/tmp/test.pdf"]);
});

test("only local single-account Next translation sends an optional layout library ID", () => {
    const { buildPdfRequest, helper, getActiveProvider } = failoverHarness();
    function build(
        serverUrl: string,
        layoutLibraryId: number,
        translatesPdf = true,
    ) {
        return buildPdfRequest({
            fileData: { fileName: "paper.pdf", base64: "offline-fixture" },
            config: {
                ...helper.getServerConfig(),
                engine: "pdf2zh_next",
                serverUrl,
                layoutLibraryId,
                failoverPlan: null,
            },
            translatesPdf,
            providers: [getActiveProvider("openai")],
        }).requestBody;
    }
    const local = "http://127.0.0.1:8891";
    assert.equal(build(local, 9).layoutLibraryId, 9);
    assert.equal("layoutLibraryId" in build(local, 0), false);
    assert.equal("layoutLibraryId" in build(local, 9, false), false);
    assert.equal("layoutLibraryId" in build("https://example.org", 9), false);
});

test("the builder excludes Next RPM and backups from PDF tools without mutating snapshots", () => {
    const { buildPdfRequest, helper, getActiveProvider, apis } =
        failoverHarness();
    apis.get("openai").rpm = 30;
    const provider = Object.freeze(getActiveProvider("openai"));
    const plan = [provider, getActiveProvider("Lab")];
    const result = buildPdfRequest({
        fileData: { fileName: "paper-dual.pdf", base64: "offline-fixture" },
        config: { ...helper.getServerConfig(), failoverPlan: plan },
        translatesPdf: false,
        providers: plan,
    });
    assert.ok(result);
    assert.equal(result.requestBody.llm_api.service, "openai");
    assert.equal("rpm" in result.requestBody.llm_api, false);
    assert.equal("llm_fallbacks" in result.requestBody, false);
    assert.equal("llm_failover" in result.requestBody, false);
    assert.equal("failoverPlan" in result.requestBody, false);
    assert.equal(provider.rpm, 30);
});

test("table fallback is announced once per server until support recovers", async () => {
    const { send, requests, notices, calls } = failoverHarness({}, false);
    for (const tableModes of [[], [], ["fixed"], []]) {
        await send("translate", "paper.pdf", {
            tableMode: "fixed",
            serverCapabilities: { tableModes },
        });
    }
    assert.equal(calls.health, 0);
    assert.deepEqual(
        requests.map((body) => body.tableMode),
        [undefined, undefined, "fixed", undefined],
    );
    assert.deepEqual(notices, [
        "operation-table-native-fallback",
        "operation-table-native-fallback",
    ]);
});

test("single-service translation reads the active provider for each request", async () => {
    const { send, apis, requests, calls } = failoverHarness({}, false);
    for (const apiKey of ["first", "second"]) {
        apis.get("openai").apiKey = apiKey;
        await send("translate", "paper.pdf", {
            engine: "pdf2zh_next",
            next_service: "openai",
        });
        assert.equal(requests.at(-1).llm_api.apiKey, apiKey);
    }
    assert.equal(calls.health, 0);
});

test("a capability-check outage is reported before sending the PDF", async () => {
    const { helper, calls } = harness(async () => ({ status: 503, data: {} }));
    await assert.rejects(
        helper.sendRequest(
            { fileName: "paper.pdf", base64: "offline-fixture" },
            { ...helper.getServerConfig(), tableMode: "fixed" },
            "translate",
        ),
        (error: unknown) => {
            assert.ok(error instanceof serverErrors.ServerRequestError);
            assert.equal(error.phase, "check");
            assert.equal(error.status, 503);
            return true;
        },
    );
    assert.equal(calls.posts, 0);
});

test("an old saved reference preference never affects Next PDF translation", async () => {
    const { helper, calls, readServerConfig } = harness(
        async () => ({ status: 503, data: {} }),
        async ({ body }) => {
            assert.equal(
                Object.hasOwn(JSON.parse(String(body)), "skipReferences"),
                false,
            );
            return {
                ok: true,
                text: async () =>
                    JSON.stringify({
                        status: "success",
                        fileList: ["mono.pdf"],
                    }),
            };
        },
        undefined,
        {
            new_serverip: "http://localhost:8890/",
            engine: "pdf2zh_next",
            mono: true,
            skipReferences: true,
        },
    );
    await helper.sendRequest(
        { fileName: "paper.pdf", base64: "offline-fixture" },
        readServerConfig(),
        "translate",
    );
    assert.equal(calls.health, 0);
    assert.equal(calls.posts, 1);
});

test("missing and non-PDF attachments produce different preparation messages", async () => {
    const { helper, validatePDFAttachment } = harness(async () => ({}));
    const item = {};
    helper.getAttachmentItem = async () => false;
    await assert.rejects(
        validatePDFAttachment(item),
        /operation-error-no-attachment/,
    );
    helper.getAttachmentItem = async () => ({ getFilePath: () => false });
    await assert.rejects(
        validatePDFAttachment(item),
        /operation-error-source-missing/,
    );
    helper.getAttachmentItem = async () => ({
        getFilePath: () => "/tmp/notes.html",
    });
    await assert.rejects(
        validatePDFAttachment(item),
        /operation-error-not-pdf/,
    );
});

test("a JSON proxy response still explains an upload-size rejection", async () => {
    const { helper, alerts, selectedItems } = harness(
        async () => ({ status: 200, data: { status: "ok", version: "4.1.8" } }),
        async () => ({
            ok: false,
            status: 413,
            text: async () =>
                '{"status":"error","message":"Request Entity Too Large"}',
        }),
    );
    selectedItems.length = 1;
    await helper.processWorker("mono");
    assert.equal(alerts.length, 1);
    assert.match(alerts[0], /server-error-file-too-large/);
    assert.match(alerts[0], /server-error-phase-rejected/);
    assert.doesNotMatch(alerts[0], /server-error-phase-submit/);
});

test("a verified alternate port is saved once and used for every file, including recoverable jobs", async () => {
    const uploads: string[] = [];
    const { helper, saved, calls, alerts } = harness(
        async (url) => {
            const port = new URL(url).port;
            if (port !== "8892") throw new TypeError("offline");
            return {
                status: 200,
                data: {
                    status: "ok",
                    message: "PDF2zh Server is running",
                    version: "4.2.0",
                    recoverableJobs: true,
                },
            };
        },
        async (opts, url) => {
            uploads.push(url);
            assert.ok(
                (opts.headers as Record<string, string>)["X-PDF2zh-Request-Id"],
            );
            return {
                ok: true,
                status: 200,
                text: async () => '{"status":"success"}',
            };
        },
        undefined,
        { new_serverip: "http://localhost:8890/" },
    );
    await helper.processWorker("mono");
    assert.deepEqual(alerts, []);
    assert.equal(saved.get("new_serverip"), "http://localhost:8892");
    assert.deepEqual(uploads, Array(3).fill("http://localhost:8892/translate"));
    assert.equal(calls.health, 10);
});

test("derived attachments preserve the original service for an already translated PDF", async () => {
    const { helper, importResponse } = harness(
        async () => ({}),
        async () => ({
            ok: true,
            status: 200,
            text: async () =>
                '{"status":"success","fileList":["output-mono.pdf"]}',
        }),
    );
    helper.attachmentImporter.importTranslatedAttachments = importResponse;
    let service;
    helper.downloadTranslatedFile = async () => new Uint8Array();
    helper.attachmentImporter.writeTempPdf = async () => "/tmp/result.pdf";
    helper.attachmentImporter.addAttachment = async (params: any) => {
        service = params.service;
        return true;
    };
    await helper.processSingleFile({
        fileName: "paper-dual.pdf",
        item: {
            isAttachment: () => true,
            getField: () => "Paper-azure-openai-dual",
        },
        config: { ...helper.getServerConfig(), next_service: "deepseek" },
        endpoint: "crop",
    });
    assert.equal(service, "azure-openai");
});

test("pool batch keeps two PDFs active, preserves attachment ownership and omits saved keys", async () => {
    const waits: Array<() => void> = [];
    const requests: any[] = [];
    const imported: number[] = [];
    const fixture = harness(
        async () => ({
            status: 200,
            data: {
                status: "ok",
                edition: "YK",
                version: "4.2.13",
                pools: ["lab", "blue", "red", "green"].map((id) => ({
                    id,
                    model: "same",
                    libraryIds: [7, 12],
                    memberCount: 1,
                    allowBatchSplit: true,
                })),
                accountPool: true,
                maxConcurrentJobs: 2,
            },
        }),
        async ({ body, redirect, headers }) => {
            assert.equal(
                new Headers(headers).get("Authorization"),
                "Bearer offline-token",
            );
            assert.doesNotMatch(String(body), /offline-token/);
            const data = JSON.parse(String(body));
            requests.push({ ...data, redirect });
            await new Promise<void>((resolve) => waits.push(resolve));
            return {
                ok: true,
                status: 200,
                text: async () =>
                    JSON.stringify({
                        status: "success",
                        source: data.fileContent,
                    }),
            };
        },
        undefined,
        {
            engine: "pdf2zh_next",
            next_service: "openai",
            new_serverip: "http://localhost:8890",
            accountPoolId: "lab",
            poolBatchSplit: true,
            llmFailover: true,
        },
    );
    const { helper, selectedItems, apis } = fixture;
    helper.getServerConfig = fixture.readServerConfig;
    for (const item of selectedItems) Object.assign(item, { libraryID: 7 });
    apis.set("entry", {
        activate: true,
        service: "openai",
        apiKey: "do-not-copy",
        model: "saved",
    });
    helper.prepareFileData = async (item: any) => ({
        fileName: "same.pdf",
        base64: String(item.id),
    });
    helper.attachmentImporter.importTranslatedAttachments = async (
        { item }: any,
        response: any,
    ) => {
        assert.equal(response.source, String(item.id));
        imported.push(item.id);
    };
    const pending = helper.processWorker("mono");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(waits.length, 2);
    assert.equal(requests[0].redirect, "error");
    assert.deepEqual(requests[0].accountPool, {
        id: "lab",
        libraryId: 7,
        splitBatches: true,
    });
    assert.doesNotMatch(
        JSON.stringify(requests),
        /do-not-copy|llm_api|llm_fallbacks|llm_failover/,
    );
    waits[1]();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(waits.length, 3);
    waits[2]();
    waits[0]();
    await pending;
    assert.deepEqual(imported, [2, 3, 1]);
});

test("pool batches follow 1–8 server slots, refill in completion order and default safely", async () => {
    for (const [reported, expected] of [
        [4, 4],
        [8, 8],
        [3, 3],
        [1, 1],
        [undefined, 1],
        [0, 1],
        [1.5, 1],
        [999, 8],
    ] as const) {
        const run = harness(
            async () => ({
                status: 200,
                data: {
                    status: "ok",
                    edition: "YK",
                    version: "4.2.13",
                    pools: ["lab", "blue", "red", "green"].map((id) => ({
                        id,
                        model: "same",
                        libraryIds: [7, 12],
                        memberCount: 1,
                        allowBatchSplit: true,
                    })),
                    accountPool: true,
                    maxConcurrentJobs: reported,
                },
            }),
            undefined,
            undefined,
            {
                engine: "pdf2zh_next",
                new_serverip: "http://127.0.0.1:18891",
                accountPoolId: "lab",
            },
        );
        run.helper.getServerConfig = run.readServerConfig;
        run.selectedItems.splice(
            0,
            3,
            ...Array.from({ length: 10 }, (_, i) => ({
                id: i + 1,
                libraryID: 7,
            })),
        );
        const waiting: Array<() => void> = [];
        const started: number[] = [];
        run.helper.processSingleFile = async (task: any) => {
            started.push(task.item.id);
            await new Promise<void>((resolve) => waiting.push(resolve));
            return "succeeded";
        };
        const pending = run.helper.processWorker("mono");
        for (let remaining = 10; remaining; remaining--) {
            await new Promise((resolve) => setImmediate(resolve));
            assert.equal(
                waiting.length,
                Math.min(remaining, expected),
                `server slots ${reported}`,
            );
            waiting.pop()!();
        }
        await pending;
        assert.deepEqual(started, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    }
});

test("multi-pool selection preserves order, library and one task per PDF without saved providers", async () => {
    const requests: any[] = [];
    const run = harness(
        async () => ({
            status: 200,
            data: {
                status: "ok",
                edition: "YK",
                version: "4.2.13",
                pools: ["lab", "blue", "red", "green"].map((id) => ({
                    id,
                    model: "same",
                    libraryIds: [7, 12],
                    memberCount: 1,
                    allowBatchSplit: true,
                })),
                accountPool: true,
                multiAccountPool: true,
            },
        }),
        async ({ body, redirect, headers }) => {
            assert.equal(
                new Headers(headers).get("Authorization"),
                "Bearer offline-token",
            );
            assert.doesNotMatch(String(body), /offline-token/);
            requests.push({ ...JSON.parse(String(body)), redirect });
            return {
                ok: true,
                status: 200,
                text: async () => JSON.stringify({ status: "success" }),
            };
        },
        undefined,
        {
            engine: "pdf2zh_next",
            new_serverip: "http://127.0.0.1:18891",
            accountPoolId: " blue， red,green ",
            poolBatchSplit: true,
            llmFailover: true,
            next_service: "openai",
        },
    );
    run.helper.getServerConfig = run.readServerConfig;
    run.selectedItems.splice(1);
    Object.assign(run.selectedItems[0], { libraryID: 12 });
    run.apis.set("entry", {
        activate: true,
        service: "openai",
        apiKey: "never-copy",
    });
    await run.helper.processWorker("mono");
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].accountPool, {
        ids: ["blue", "red", "green"],
        libraryId: 12,
        splitBatches: true,
    });
    assert.equal(requests[0].next_service, "blue+red+green");
    assert.equal(requests[0].redirect, "error");
    assert.doesNotMatch(
        JSON.stringify(requests),
        /never-copy|llm_api|llm_failover|llm_fallbacks/,
    );
});

test("ambiguous multi-pool input, disabled splitting and legacy servers stop before a PDF is read", async () => {
    for (const [ids, split, modern] of [
        ["a,b", false, true],
        ["a,b", true, false],
        ["a,,b", true, true],
        ["a,a", true, true],
        ["a,b/", true, true],
        [",", true, true],
    ] as const) {
        const run = harness(
            async () => ({
                status: 200,
                data: {
                    status: "ok",
                    edition: "YK",
                    version: "4.2.13",
                    pools: ["lab", "blue", "red", "green"].map((id) => ({
                        id,
                        model: "same",
                        libraryIds: [7, 12],
                        memberCount: 1,
                        allowBatchSplit: true,
                    })),
                    accountPool: true,
                    multiAccountPool: modern,
                },
            }),
            undefined,
            undefined,
            {
                engine: "pdf2zh_next",
                new_serverip: "http://127.0.0.1:18891",
                accountPoolId: ids,
                poolBatchSplit: split,
            },
        );
        run.helper.getServerConfig = run.readServerConfig;
        for (const item of run.selectedItems)
            Object.assign(item, { libraryID: 7 });
        await run.helper.processWorker("mono");
        assert.equal(run.calls.files, 0, ids);
        assert.equal(run.calls.posts, 0, ids);
        assert.match(run.alerts.join(" "), /operation-error-pool/, ids);
    }
});

test("pool preflight only checks the configured loopback service and never discovers another port", async () => {
    for (const address of [
        "https://other.example.org",
        "http://localhost:8891/subpath",
        "http://user@127.0.0.1:8891",
        "http://127.0.0.1:8891",
    ]) {
        const fixture = harness(
            async () => {
                throw new Error("offline");
            },
            undefined,
            undefined,
            {
                new_serverip: address,
                engine: "pdf2zh_next",
                accountPoolId: "lab",
            },
        );
        fixture.helper.getServerConfig = fixture.readServerConfig;
        await fixture.helper.processWorker("mono");
        const local = address === "http://127.0.0.1:8891";
        assert.equal(fixture.calls.health, local ? 1 : 0, address);
        assert.equal(fixture.calls.files, 0);
        assert.equal(fixture.saved.size, 0);
        if (!local) {
            assert.throws(
                () =>
                    fixture.buildPdfRequest(
                        {
                            config: {
                                ...fixture.readServerConfig("mono"),
                                accountPool: {
                                    id: "lab",
                                    libraryId: 1,
                                    splitBatches: false,
                                },
                            },
                            fileData: {
                                fileName: "same.pdf",
                                base64: "private",
                            },
                            translatesPdf: true,
                            providers: [],
                        },
                        { accountPool: true },
                    ),
                /operation-error-pool-server/,
            );
        }
    }
});

test("a pool never falls back to the selected provider on an older server", async () => {
    const { buildPdfRequest, helper } = harness(async () => ({}));
    assert.throws(
        () =>
            buildPdfRequest(
                {
                    config: {
                        ...helper.getServerConfig(),
                        accountPool: {
                            id: "lab",
                            libraryId: 1,
                            splitBatches: false,
                        },
                    },
                    fileData: { fileName: "same.pdf", base64: "private" },
                    translatesPdf: true,
                    providers: [],
                },
                {},
            ),
        /operation-error-pool-server/,
    );
});

test("same-parent imports wait after failure while other parents finish independently", async () => {
    const {
        helper,
        importer,
        importResponse,
        parents,
        opened,
        localFile,
        attachments,
    } = harness(async () => ({}), undefined, undefined, {
        rename: true,
        "mono-open": true,
    });
    const gate = Promise.withResolvers<void>();
    const order: string[] = [];
    const phases: string[] = [];
    const records: any[] = [];
    for (const id of [12, 13])
        parents.set(id, {
            getField: (field) => (field === "shortTitle" ? `Paper${id}` : ""),
        });
    helper.prepareFileData = async (item: { id: number }) => ({
        fileName: `paper${item.id}.pdf`,
        base64: "pdf",
    });
    helper.sendRequest = async ({ fileName }: { fileName: string }) => {
        const product = fileName.replace(".pdf", "-mono.pdf");
        return { status: "success", fileList: [product, product] };
    };
    helper.downloadTranslatedFile = async () => new Uint8Array();
    importer.importTranslatedAttachments = importResponse;
    importer.writeTempPdf = async (_bytes: Uint8Array, fileName: string) =>
        `/tmp/${fileName}`;
    attachments.importFromFile = async (options) => {
        const name = options.fileBaseName;
        order.push(`start ${name}`);
        records.push(options);
        if (name === "paper1-mono") {
            await gate.promise;
            throw new Error("read-only library");
        }
        order.push(`done ${name}`);
        return { id: options.parentItemID + 100 };
    };
    const run = (id: number, parentItemID: number) =>
        helper.processSingleFile(
            {
                fileName: `paper${id}.pdf`,
                item: {
                    id,
                    parentItemID,
                    libraryID: 7,
                    isAttachment: () => true,
                },
                config: {
                    ...helper.getServerConfig(),
                    next_service: "deepseek",
                },
                endpoint: "translate",
            },
            ({ phase }: { phase: string }) => phases.push(`${id} ${phase}`),
        );
    const pending = Promise.allSettled([run(1, 12), run(2, 12), run(3, 13)]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(order, [
        "start paper1-mono",
        "start paper3-mono",
        "done paper3-mono",
    ]);
    assert.deepEqual(
        phases.filter((phase) => phase.endsWith("file-done")),
        ["3 file-done"],
    );
    gate.resolve();
    const results = await pending;
    assert.deepEqual(
        results.map((outcome) => outcome.status),
        ["rejected", "fulfilled", "fulfilled"],
    );
    assert.match(
        (results[0] as PromiseRejectedResult).reason.message,
        /read-only library/,
    );
    assert.deepEqual(order.slice(3), ["start paper2-mono", "done paper2-mono"]);
    assert.deepEqual(
        records.map(({ parentItemID, libraryID, collections, title }) => [
            parentItemID,
            libraryID,
            collections,
            title,
        ]),
        [
            [12, 7, undefined, "Paper12-deepseek-mono"],
            [13, 7, undefined, "Paper13-deepseek-mono"],
            [12, 7, undefined, "Paper12-deepseek-mono"],
        ],
    );
    assert.deepEqual(opened, [113, 112]);
    assert.deepEqual(localFile.removed.sort(), [
        "/tmp/paper1-mono.pdf",
        "/tmp/paper2-mono.pdf",
        "/tmp/paper3-mono.pdf",
    ]);
});

test("standalone results retain the source collection, library and storage name", async () => {
    const { helper, importer, importResponse, attachments, opened } = harness(
        async () => ({}),
    );
    const task = {
        item: {
            id: 34,
            libraryID: 7,
            parentItemID: false,
            isAttachment: () => true,
            getField: () => "",
            getCollections: () => [18, 19],
        },
        fileName: "paper.pdf",
        config: helper.getServerConfig(),
        endpoint: "translate",
    };
    const records: any[] = [];
    helper.downloadTranslatedFile = async () => new Uint8Array();
    importer.writeTempPdf = async () => "/tmp/standalone.pdf";
    attachments.importFromFile = async (options) => {
        records.push(options);
        return { id: 65 };
    };
    await importResponse(task, {
        fileList: [`job-${"a".repeat(32)}.paper-mono.pdf`],
    });
    assert.equal(records.length, 1);
    assert.equal(records[0].parentItemID, undefined);
    assert.equal(records[0].libraryID, 7);
    assert.deepEqual([...records[0].collections], [18]);
    assert.equal(records[0].fileBaseName, "paper-mono");
    assert.equal(records[0].title, "paper-mono.pdf");
    assert.deepEqual(opened, []);
    await assert.rejects(
        importResponse(task, {
            fileList: ["first-mono.pdf", "other-mono.pdf"],
        }),
        /operation-error-output-mismatch/,
    );
    await assert.rejects(
        importResponse(task, { fileList: [] }),
        /operation-error-no-files/,
    );
    assert.equal(records.length, 1);
});

test("disconnect stops a concurrent file still reading its source without interrupting an accepted task", async () => {
    const { helper, processor, importer } = harness(async () => ({}));
    const source = Promise.withResolvers<void>();
    const accepted = Promise.withResolvers<void>();
    const disconnected = Promise.withResolvers<void>();
    const submissions: string[] = [];
    const imports: string[] = [];
    const phases: string[] = [];
    const tasks = [
        "lost.pdf",
        "reading.pdf",
        "accepted.pdf",
        "waiting.pdf",
    ].map((fileName, index) => ({
        fileName,
        item: { id: index + 1, fileName },
        endpoint: "translate",
        config: helper.getServerConfig(),
    }));
    helper.prepareFileData = async ({ fileName }: { fileName: string }) => {
        if (fileName === "reading.pdf") await source.promise;
        return { fileName, base64: "pdf" };
    };
    helper.sendRequest = async ({ fileName }: { fileName: string }) => {
        submissions.push(fileName);
        if (fileName === "lost.pdf")
            throw new serverErrors.ServerRequestError(
                "unreachable",
                "http://localhost",
                "submit",
                "offline",
            );
        await accepted.promise;
        return { status: "success" };
    };
    importer.importTranslatedAttachments = async ({
        fileName,
    }: {
        fileName: string;
    }) => imports.push(fileName);
    const pending = processor.processBatch(
        tasks,
        helper.processSingleFile.bind(helper),
        ({ fileName, phase }: { fileName: string; phase: string }) => {
            phases.push(`${fileName} ${phase}`);
            if (phase === "file-failed") disconnected.resolve();
        },
        undefined,
        3,
    );
    await disconnected.promise;
    source.resolve();
    accepted.resolve();
    const result = await pending;
    assert.deepEqual(submissions, ["lost.pdf", "accepted.pdf"]);
    assert.deepEqual(imports, ["accepted.pdf"]);
    assert.deepEqual(
        phases.filter((phase) => phase.endsWith("file-not-submitted")).sort(),
        ["reading.pdf file-not-submitted", "waiting.pdf file-not-submitted"],
    );
    assert.deepEqual(
        { ...result },
        {
            total: 4,
            succeeded: 1,
            partial: 0,
            failed: 1,
            cancelled: 0,
            notSubmitted: 2,
        },
    );
});

for (const waitFor of ["pool authorization", "queue capacity"]) {
    test(`disconnect stops a new upload waiting for ${waitFor}`, async () => {
        const waiting = Promise.withResolvers<void>();
        const disconnected = Promise.withResolvers<void>();
        let uploads = 0;
        const { helper, processor, serverOperations, timer } = harness(
            async () => ({}),
            async ({ body }) => {
                const { fileName } = JSON.parse(String(body));
                if (fileName === "offline.pdf") {
                    await waiting.promise;
                    return { ok: false, status: 503, text: async () => "" };
                }
                uploads++;
                if (waitFor === "queue capacity" && uploads === 1) {
                    return {
                        ok: false,
                        status: 429,
                        headers: { get: () => "6" },
                        text: async () => '{"errorType":"JobQueueFull"}',
                    };
                }
                return {
                    ok: true,
                    status: 200,
                    text: async () => '{"status":"success"}',
                };
            },
        );
        const pauseSubmission = async () => {
            waiting.resolve();
            await disconnected.promise;
        };
        if (waitFor === "pool authorization") {
            let authorizations = 0;
            serverOperations.readPoolAuthorization = async () => {
                if (++authorizations === 2) await pauseSubmission();
                return "Bearer offline-token";
            };
        } else {
            timer.delay = async (duration) => {
                if (duration === 6000) await pauseSubmission();
            };
        }
        helper.prepareFileData = async ({
            fileName,
        }: {
            fileName: string;
        }) => ({
            fileName,
            base64: "pdf",
        });
        const tasks = ["offline.pdf", "waiting.pdf"].map((fileName) => ({
            fileName,
            item: { fileName },
            endpoint: "translate",
            config: {
                ...helper.getServerConfig(),
                recoverableJobs: true,
                serverCapabilities: { accountPool: true },
                accountPool: { id: "offline", libraryId: 1 },
            },
        }));
        const phases: string[] = [];
        const result = await processor.processBatch(
            tasks,
            helper.processSingleFile.bind(helper),
            ({ phase }: { phase: string }) => {
                if (phase === "file-failed") disconnected.resolve();
                if (phase.startsWith("file-")) phases.push(phase);
            },
            undefined,
            2,
        );
        assert.equal(uploads, waitFor === "pool authorization" ? 0 : 1);
        assert.deepEqual(phases, ["file-failed", "file-not-submitted"]);
        assert.equal(result.failed, 1);
        assert.equal(result.notSubmitted, 1);
    });
}

test("a skipped file remains cancelled when a disconnect stops later submissions", async () => {
    const { processor } = harness(async () => ({}));
    const phases: string[] = [];
    const result = await processor.processBatch(
        ["lost", "skipped", "waiting"].map((fileName) => ({
            fileName,
            endpoint: "translate",
        })),
        async () => {
            throw new serverErrors.ServerRequestError(
                "unreachable",
                "http://localhost",
                "submit",
                "offline",
            );
        },
        ({ phase }: { phase: string }) => phases.push(phase),
        (index: number) => index === 1,
    );
    assert.deepEqual(phases, [
        "file-failed",
        "file-cancelled",
        "file-not-submitted",
    ]);
    assert.deepEqual(
        { ...result },
        {
            total: 3,
            succeeded: 0,
            partial: 0,
            failed: 1,
            cancelled: 1,
            notSubmitted: 1,
        },
    );
});

test("only an explicit local queue-full response retries the same submission", async () => {
    const uploads: RequestInit[] = [];
    const { helper } = harness(
        async () => ({}),
        async (options) => {
            uploads.push(options);
            return uploads.length === 1
                ? {
                      ok: false,
                      status: 429,
                      text: async () =>
                          ' {"errorType":"JobQueueFull","message":"busy"}',
                  }
                : {
                      ok: true,
                      status: 200,
                      text: async () => '{"status":"success"}',
                  };
        },
    );
    await helper.sendRequest(
        { fileName: "a.pdf", base64: "test" },
        { ...helper.getServerConfig(), recoverableJobs: true },
        "translate",
    );
    assert.equal(uploads.length, 2);
    assert.deepEqual(uploads[0].headers, uploads[1].headers);
    assert.equal(uploads[0].body, uploads[1].body);
});

test("pool preflight validates the authenticated catalog before reading each library", async () => {
    for (const [id, issue] of [
        ["missing", "missing"],
        ["lab", "library"],
        ["lab,fixed", "permission"],
        ["lab,other", "model"],
    ]) {
        const run = harness(
            async (url) => ({
                status: 200,
                data: {
                    status: "ok",
                    edition: "YK",
                    version: "4.2.13",
                    accountPool: true,
                    multiAccountPool: true,
                    ...(url.endsWith("/api/account-pools") && {
                        pools: ["lab", "fixed", "other"].map((key) => ({
                            id: key,
                            model: key === "other" ? "different" : "one",
                            libraryIds: [7],
                            memberCount: 1,
                            allowBatchSplit: key !== "fixed",
                        })),
                    }),
                },
            }),
            undefined,
            undefined,
            {
                engine: "pdf2zh_next",
                new_serverip: "http://127.0.0.1:8891",
                accountPoolId: id,
                poolBatchSplit: true,
            },
        );
        run.helper.getServerConfig = run.readServerConfig;
        for (const item of run.selectedItems)
            Object.assign(item, { libraryID: item.id === 3 ? 8 : 7 });
        await run.helper.processWorker("mono");
        assert.equal(run.calls.files, 0);
        assert.equal(run.calls.posts, 0);
        assert.match(
            run.alerts.join(" "),
            new RegExp(`operation-error-pool-${issue}`),
        );
    }
});

test("concurrent pool disconnects display one automatic dialog per batch", async () => {
    const run = harness(
        async () => ({
            status: 200,
            data: {
                status: "ok",
                edition: "YK",
                version: "4.2.13",
                accountPool: true,
                maxConcurrentJobs: 3,
                pools: [
                    {
                        id: "lab",
                        model: "one",
                        libraryIds: [7],
                        memberCount: 1,
                        allowBatchSplit: true,
                    },
                ],
            },
        }),
        undefined,
        undefined,
        {
            engine: "pdf2zh_next",
            new_serverip: "http://127.0.0.1:8891",
            accountPoolId: "lab",
        },
    );
    run.helper.getServerConfig = run.readServerConfig;
    for (const item of run.selectedItems) Object.assign(item, { libraryID: 7 });
    let started = 0;
    run.helper.processSingleFile = async () => {
        started++;
        throw new serverErrors.ServerRequestError(
            "unreachable",
            "http://127.0.0.1:8891",
            "submit",
            "offline",
        );
    };
    await run.helper.processWorker("mono");
    assert.equal(started, 3);
    assert.equal(
        run.alerts.filter((a) => a.includes("server-error-unreachable")).length,
        1,
    );
});

test("queue retries honor Retry-After and share a single upload deadline", async () => {
    const clock = uploadClock();
    let calls = 0;
    const run = harness(
        async () => ({}),
        async () => {
            calls++;
            return {
                ok: false,
                status: 429,
                headers: new Headers({ "Retry-After": "120" }),
                text: async () =>
                    '{"errorType":"JobQueueFull","message":"busy"}',
            };
        },
        undefined,
        {},
        clock,
    );
    await assert.rejects(
        run.helper.sendRequest(
            { fileName: "a.pdf", base64: "test" },
            { ...run.helper.getServerConfig(), recoverableJobs: true },
            "translate",
        ),
        /queue/i,
    );
    assert.equal(calls, 5);
    assert.deepEqual(clock.scheduled, [600000, 480000, 360000, 240000, 120000]);
    assert.equal(clock.pendingTimers(), 0);
});

test("a local Chat-only server translates via the selected Responses gateway without receiving its key", async () => {
    const endpoints: Record<string, any> = {};
    const forwarded: any[] = [];
    const { helper, apis, zotero } = harness(
        async () => ({
            status: 200,
            data: { status: "ok", customServices: true },
        }),
        async (options, url) => {
            if (url.startsWith("https://")) {
                forwarded.push({
                    url,
                    body: JSON.parse(String(options.body)),
                    headers: options.headers,
                });
                return {
                    ok: true,
                    status: 200,
                    text: async () =>
                        JSON.stringify({
                            status: "completed",
                            output: [
                                {
                                    type: "message",
                                    content: [
                                        { type: "output_text", text: "译文" },
                                    ],
                                },
                            ],
                            usage: { input_tokens: 7, output_tokens: 3 },
                        }),
                };
            }
            const job = JSON.parse(String(options.body));
            assert.equal(job.next_service, "openailiked");
            assert.ok(!String(options.body).includes("only-for-the-gateway"));
            const local = new URL(job.llm_api.apiUrl);
            assert.equal(local.origin, "http://127.0.0.1:23119");
            const Handler = endpoints[local.pathname + "/chat/completions"];
            const call = (token: string) =>
                new Handler().init({
                    headers: { authorization: `Bearer ${token}` },
                    data: {
                        model: "other",
                        messages: [{ role: "user", content: "Source" }],
                        stream: false,
                    },
                });
            assert.equal((await call("incorrect"))[0], 403);
            const [code, , text] = await call(job.llm_api.apiKey);
            assert.equal(code, 200);
            const reply = JSON.parse(text);
            assert.equal(reply.choices[0].message.content, "译文");
            assert.equal(reply.usage.total_tokens, 10);
            return { ok: true, text: async () => '{"status":"success"}' };
        },
    );
    zotero.Server = { Endpoints: endpoints, port: 23119 };
    apis.set("a", {
        service: "openai",
        model: "test-model",
        activate: true,
        apiUrl: "https://example.test/gate/v1/chat/completions",
        apiKey: "only-for-the-gateway",
        apiType: "openai-responses",
        extraData: {
            openai_compatible_send_reasoning_effort: true,
            openai_compatible_reasoning_effort: "high",
        },
    });
    await helper.sendRequest(
        { fileName: "paper.pdf", base64: "fixture" },
        { ...helper.getServerConfig(), next_service: "openai" },
        "translate",
    );
    assert.equal(forwarded.length, 1);
    assert.equal(forwarded[0].url, "https://example.test/gate/v1/responses");
    assert.equal(
        forwarded[0].headers.Authorization,
        "Bearer only-for-the-gateway",
    );
    assert.equal(forwarded[0].body.input[0].content, "Source");
    assert.equal(forwarded[0].body.model, "test-model");
    assert.equal(forwarded[0].body.store, false);
    assert.equal(forwarded[0].body.reasoning.effort, "high");
    assert.deepEqual(Object.keys(endpoints), []);
});

test("switching a preset sends the selected protocol to Next with the corresponding options", async () => {
    const { apis, requests, send } = failoverHarness({}, false);
    const original = {
        openai_send_temprature: true,
        openai_temperature: 0.2,
        openai_timeout: 90,
    };
    for (const service of ["openai", "openailiked"]) {
        const api = apis.get(service);
        api.apiUrl =
            "https://gateway.test/custom/v1/chat/completions?tenant=demo";
        api.apiType = "openai-responses";
        api.extraData =
            service === "openai"
                ? { ...original }
                : { openai_compatible_timeout: 90 };
        await send("translate", "paper.pdf", { next_service: service });
        let body = requests.at(-1);
        assert.equal(body.next_service, service);
        assert.equal(body.llm_api.apiType, "openai-responses");
        assert.equal(
            body.llm_api.apiUrl,
            "https://gateway.test/custom/v1?tenant=demo",
        );
        assert.equal(body.llm_api.extraData.openai_compatible_timeout, 90);
        if (service === "openai") {
            assert.equal(
                body.llm_api.extraData.openai_compatible_send_temperature,
                true,
            );
            assert.equal(
                body.llm_api.extraData.openai_compatible_temperature,
                0.2,
            );
            assert.deepEqual(api.extraData, original);
        }
        delete api.apiType;
        await send("translate", "paper.pdf", { next_service: service });
        body = requests.at(-1);
        assert.equal(body.llm_api.apiType, undefined);
        assert.equal(
            body.llm_api.apiUrl,
            "https://gateway.test/custom/v1?tenant=demo",
        );
        assert.ok(api.apiUrl.includes("/chat/completions"));
        api.apiUrl = "https://gateway.test/custom/v1/responses?tenant=demo";
        await send("translate", "paper.pdf", { next_service: service });
        assert.equal(
            requests.at(-1).llm_api.apiUrl,
            "https://gateway.test/custom/v1?tenant=demo",
        );
    }
});

test("an older remote Server cannot receive Responses credentials or use the local bridge", async () => {
    const { helper, zotero, apis, calls } = harness(async () => ({
        status: 200,
        data: { status: "ok" },
    }));
    zotero.Server = { Endpoints: {}, port: 23119 };
    apis.set("a", {
        service: "openailiked",
        model: "test",
        apiType: "openai-responses",
        apiUrl: "https://gateway.test/v1",
        apiKey: "offline",
        activate: true,
    });
    await assert.rejects(
        helper.sendRequest(
            { fileName: "paper.pdf", base64: "test" },
            {
                ...helper.getServerConfig(),
                next_service: "openailiked",
                serverUrl: "https://remote.test",
            },
            "translate",
        ),
        /custom-service-protocol-server-required/,
    );
    assert.equal(calls.posts, 0);
    assert.deepEqual(Object.keys(zotero.Server.Endpoints), []);
});

test("local Responses explains missing settings separately from a disabled Zotero server", () => {
    const { bridge, zotero } = harness(async () => ({}));
    zotero.Server = { Endpoints: {}, port: 0 };
    const api = {
        service: "openai",
        apiUrl: "https://gateway.test/v1",
        model: "test",
        apiKey: "example-only",
        extraData: {},
    };
    assert.throws(
        () => bridge.openResponsesBridge({ ...api, apiKey: "" }),
        /responses-bridge-config-required/,
    );
    assert.throws(
        () => bridge.openResponsesBridge(api),
        /responses-bridge-unavailable/,
    );
    assert.deepEqual(Object.keys(zotero.Server.Endpoints), []);
});

test("local Responses jobs are isolated and only complete, non-refused output is accepted", async () => {
    const endpoints: Record<string, any> = {};
    let reply = "";
    const { bridge, zotero } = harness(
        async () => ({}),
        async (options, url) => {
            assert.equal(url, "https://gateway.test/v1/responses");
            assert.equal(options.redirect, "error");
            const body = JSON.parse(String(options.body));
            assert.equal(body.text.format.type, "json_object");
            assert.equal(body.max_output_tokens, 128);
            assert.equal(body.store, false);
            return { ok: true, text: async () => reply };
        },
    );
    zotero.Server = { Endpoints: endpoints, port: 23119 };
    const open = () =>
        bridge.openResponsesBridge({
            service: "old",
            apiUrl: "https://gateway.test",
            model: "test",
            apiKey: "upstream",
            extraData: {},
        });
    const first = open(),
        second = open();
    const handler = (job: any) =>
        new endpoints[
            new URL(job.provider.apiUrl).pathname + "/chat/completions"
        ]();
    const client = handler(first);
    const call = (token = first.provider.apiKey) =>
        client.init({
            headers: { authorization: `Bearer ${token}` },
            data: {
                messages: [{ role: "user", content: "JSON" }],
                response_format: { type: "json_object" },
                max_tokens: 128,
            },
        });
    try {
        assert.equal(Object.keys(endpoints).length, 2);
        assert.equal((await call(second.provider.apiKey))[0], 403);
        reply =
            'data: {"type":"response.output_text.delta","delta":"文"}\n\ndata: {"type":"response.completed","response":{"status":"completed"}}\n\n';
        const ok = await call();
        assert.equal(ok[0], 200);
        assert.equal(JSON.parse(ok[2]).choices[0].message.content, "文");
        for (const invalid of [
            'data: {"type":"response.output_text.delta","delta":"partial"}\n\n',
            '{"status":"incomplete","output_text":"partial"}',
            '{"status":"completed","output":[{"type":"message","content":[{"type":"refusal"}]}]}',
            'data: {"type":"response.refusal.delta","delta":"refused"}\n\ndata: {"type":"response.completed","response":{"status":"completed","output_text":"partial"}}\n\n',
        ]) {
            reply = invalid;
            assert.equal((await call())[0], 500);
        }
        first.close();
        assert.equal((await call())[0], 403);
        assert.equal(Object.keys(endpoints).length, 1);
    } finally {
        bridge.closeResponsesBridges();
    }
    assert.equal(Object.keys(endpoints).length, 0);
});

test("failed submissions close the local Responses endpoint", async () => {
    const { helper, apis, zotero } = harness(
        async () => ({ status: 200, data: { status: "ok" } }),
        async () => ({
            ok: true,
            text: async () => '{"status":"error","message":"offline"}',
        }),
    );
    zotero.Server = { Endpoints: {}, port: 23119 };
    apis.set("a", {
        service: "openai",
        apiType: "openai-responses",
        apiUrl: "https://gateway.test/v1",
        model: "test",
        apiKey: "fixture",
        activate: true,
    });
    const reply = helper.sendRequest(
        { fileName: "paper.pdf", base64: "fixture" },
        { ...helper.getServerConfig(), next_service: "openai" },
        "translate",
    );
    await assert.rejects(reply);
    assert.deepEqual(Object.keys(zotero.Server.Endpoints), []);
});
