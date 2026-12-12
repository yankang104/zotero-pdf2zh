import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as tableMode from "../src/modules/pdf2zhTableMode.ts";
import * as flash from "../src/modules/pdf2zhDeepSeekFlash.ts";
import * as titleFormat from "../src/modules/pdf2zhTitleFormat.ts";
import * as wenyi from "../src/modules/wenyiConfig.ts";

import * as attachmentUtils from "../src/modules/pdf2zhAttachmentUtils.ts";
import * as serverErrors from "../src/modules/pdf2zhServerErrors.ts";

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
const taskClientSource = moduleSource("pdf2zhTaskClient.ts");
const clientRequestId = "AlphaZoteroRequest0123456789Beta";
const pdfTypes = { exports: {} };
runInNewContext(moduleSource("pdf2zhTypes.ts"), pdfTypes);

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
    const selectedItems = [1, 2, 3].map((id) => ({ id }));
    const localFile = { bytes: new Uint8Array(), removed: [] as string[] };
    const calls = { batch: 0, files: 0, posts: 0, health: 0 };
    const translate = (
        key: string,
        options?: { args?: Record<string, unknown> },
    ) => `${key}${options?.args ? ` ${JSON.stringify(options.args)}` : ""}`;
    const dependencies: Record<string, unknown> = {
        "../utils/prefs": {
            getPref: (key: string) =>
                key === "glossaryCsv" ? glossary : (preferences[key] ?? false),
        },
        "../utils/locale": { getString: translate },
        "../../package.json": { version: "test" },
        "./pdf2zhFileProcessor": {
            FileProcessor: {
                getInstance: () => ({
                    processBatch: async (
                        tasks: Parameters<typeof helper.processSingleFile>[0][],
                    ) => {
                        calls.batch++;
                        if (fetchImpl) {
                            for (const task of tasks)
                                await helper.processSingleFile(task);
                        }
                        return {
                            total: tasks.length,
                            succeeded: tasks.length,
                            failed: 0,
                        };
                    },
                }),
            },
        },
        "./pdf2zhAttachmentUtils": attachmentUtils,
        "./pdf2zhTableMode": tableMode,
        "./pdf2zhDeepSeekFlash": flash,
        "./pdf2zhTitleFormat": titleFormat,
        "./wenyiConfig": wenyi,
        "./errorCatalog": { presentableError: (message: string) => message },
        "./pdf2zhGlossary": {
            readGlossaryFile: async () => "source,target\nattention,注意力\n",
        },
        "./pdf2zhWenyiSupport": { supportsWenyi: () => true },
        "./pdf2zhTypes": pdfTypes.exports,
        "./preferenceScript": { loadLLMApisFromPrefs: () => {} },
        "./pdf2zhServerErrors": serverErrors,
        axios: {
            default: {
                get: async (url: string) => {
                    if (url.endsWith("/health")) calls.health++;
                    return get(url);
                },
            },
        },
    };
    const context = {
        addon: { data: { llmApis: { map: new Map<string, any>() } } },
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
            Promise: { delay: async (delay: number) => clock?.advance(delay) },
            Utilities: { randomString: () => clientRequestId },
        },
        ztoolkit: {
            log: () => {},
            getGlobal(key: string) {
                if (key === "alert") {
                    return (message: string) => alerts.push(message);
                }
                if (key === "window") {
                    return {
                        AbortController,
                        fetch: context.fetch,
                        setTimeout: clock?.setTimeout ?? setTimeout,
                        clearTimeout: clock?.clearTimeout ?? clearTimeout,
                    };
                }
                return { getSelectedItems: () => selectedItems };
            },
        },
    };
    const taskClient = { ...context, exports: {} };
    runInNewContext(taskClientSource, taskClient);
    dependencies["./pdf2zhTaskClient"] = taskClient.exports;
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
    const getActiveLLMApiConfig = helper.getActiveLLMApiConfig;
    helper.getActiveLLMApiConfig = () => null;
    const importResponse = helper.handleResponse.bind(helper);
    helper.handleResponse = async () => {};
    helper.prepareFileData = async () => {
        calls.files++;
        return { fileName: "paper.pdf", base64: "test-pdf" };
    };
    return {
        helper,
        alerts,
        calls,
        getActiveLLMApiConfig,
        importResponse,
        readServerConfig,
        validatePDFAttachment,
        selectedItems,
        localFile,
        apis: context.addon.data.llmApis.map,
    };
}

test("only Next requests send the saved per-role typography overrides", () => {
    const typography = '{"heading":{"scale":1.15,"latin_family":"serif"}}';
    for (const engine of ["pdf2zh_next", "pdf2zh", "wenyi"]) {
        const defaults = Object.fromEntries(
            Object.entries(wenyi.WENYI_DEFAULTS).map(([key, value]) => [
                `wenyi.${key}`,
                value,
            ]),
        );
        const { readServerConfig } = harness(
            async () => ({}),
            undefined,
            undefined,
            { ...defaults, engine, typography },
        );
        assert.equal(
            readServerConfig("mono").typography,
            engine === "pdf2zh_next" ? typography : undefined,
        );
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
    assert.deepEqual(calls, { batch: 0, files: 0, posts: 0, health: 1 });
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
        ...Object.fromEntries(
            Object.entries(wenyi.WENYI_DEFAULTS).map(([key, value]) => [
                `wenyi.${key}`,
                value,
            ]),
        ),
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
    const { helper, alerts, readServerConfig, selectedItems } = harness(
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
    helper.getActiveLLMApiConfig = (service: string) =>
        service === "deepseek" ? { service, apiKey: "test-key" } : null;
    selectedItems.splice(1);
    for (const [engine, babeldoc, output, expected] of [
        ["pdf2zh_next", false, "mono", "mono"],
        ["pdf2zh_next", false, "dual", "dual"],
        ["pdf2zh", false, "mono", "mono"],
        ["pdf2zh", false, "dual", "compare"],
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

test("legacy comparison results import as one bilingual attachment with the bilingual open preference", async () => {
    const { helper, importResponse, readServerConfig } = harness(
        async () => ({}),
        undefined,
        undefined,
        { engine: "pdf2zh", "dual-open": true },
    );
    const imports: any[] = [];
    helper.fetchAndAttachPDF = async (attachment: any) => {
        imports.push(attachment);
    };
    const config = readServerConfig("dual");
    await importResponse(
        {
            status: "success",
            fileList: ["paper-mono.pdf", "paper-compare.pdf"],
            filePaths: ["/test/paper-mono.pdf", "/test/paper-compare.pdf"],
        },
        {},
        config,
    );
    assert.deepEqual(
        imports.map(({ type, localPath, options }) => [
            type,
            localPath,
            options.openAfterProcess,
        ]),
        [["dual", "/test/paper-compare.pdf", true]],
    );
    await assert.rejects(
        importResponse(
            { status: "success", fileList: ["paper-mono.pdf"] },
            {},
            config,
        ),
        /operation-error-output-mismatch/,
    );
    assert.equal(imports.length, 1);
});

test("a mixed batch counts cancelled, failed and successful files separately and continues in order", async () => {
    const processed: string[] = [];
    const context = {
        exports: {} as Record<string, any>,
        require(name: string) {
            assert.equal(name, "./pdf2zhHelper");
            return {
                PDF2zhHelperFactory: {
                    async processSingleFile(task: { fileName: string }) {
                        processed.push(task.fileName);
                        if (task.fileName === "cancel.pdf") return "cancelled";
                        if (task.fileName === "fail.pdf")
                            throw new Error("failed");
                    },
                },
            };
        },
    };
    runInNewContext(moduleSource("pdf2zhFileProcessor.ts"), context);
    const processor = context.exports.FileProcessor.getInstance();
    let completed;
    processor.addEventListener((name: string, result: unknown) => {
        if (name === "batchCompleted") completed = result;
    });
    const names = ["cancel.pdf", "fail.pdf", "ok.pdf"];
    const result = await processor.processBatch(
        names.map((fileName) => ({ fileName })),
    );
    assert.deepEqual(processed, names);
    assert.deepEqual(
        { ...result },
        { total: 3, succeeded: 1, failed: 1, cancelled: 1 },
    );
    assert.equal(completed, result);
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
        helper.handleResponse = () =>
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
    const { helper, calls, alerts } = harness(async () => ({
        status: 200,
        data: { status: "ok", version: "4.1.7" },
    }));
    await helper.processWorker("mono");
    assert.equal(calls.health, 1);
    assert.equal(calls.batch, 1);
    assert.equal(alerts.length, 0);
});

test("disconnect during submission shows uncertain-submission guidance, without resubmitting", async () => {
    const { helper, calls, alerts } = harness(
        async () => ({}),
        async () => {
            throw new TypeError("Failed to fetch");
        },
    );
    await assert.rejects(
        helper.processSingleFile({
            fileName: "paper.pdf",
            item: {},
            config: helper.getServerConfig(),
            endpoint: "translate",
        }),
    );
    assert.equal(calls.posts, 1);
    assert.equal(alerts.length, 1);
    assert.match(alerts[0], /server-error-phase-submit/);
    assert.match(alerts[0], /server-error-unreachable-help/);
});

test("a real Server's provider error retains its original explanation", async () => {
    const { helper, alerts } = harness(
        async () => ({}),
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
    await assert.rejects(
        helper.processSingleFile({
            fileName: "paper.pdf",
            item: {},
            config: helper.getServerConfig(),
            endpoint: "translate",
        }),
        /Invalid API key/,
    );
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
    const { getActiveLLMApiConfig, apis } = harness(async () => ({}));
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
        Object.keys(getActiveLLMApiConfig("Lab Gateway").extraData).length,
        5,
    );
    apis.set("lab", { ...active, extraData: { one: false, two: 0 } });
    const snapshot = getActiveLLMApiConfig("Lab Gateway");
    assert.equal(snapshot.configMode, "replace");
    assert.equal(snapshot.apiType, "openai-compatible");
    assert.deepEqual(snapshot.extraData, { one: false, two: 0 });
});

test("custom providers are blocked before translation on old Servers and submitted to capable ones", async () => {
    for (const supported of [false, true]) {
        const submitted: any[] = [];
        const { helper } = harness(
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
        helper.getActiveLLMApiConfig = () => ({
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

test("native API protocols require explicit Server support before submitting the PDF", async () => {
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
        const { helper, calls, apis, getActiveLLMApiConfig } = harness(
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
        helper.getActiveLLMApiConfig = getActiveLLMApiConfig;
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
            await assert.rejects(
                send,
                /custom-service-protocol-server-required/,
            );
            assert.equal(calls.posts, 0);
        }
        assert.equal(calls.health, 1);
    }
});

test("native API batches reuse the preflight health response", async () => {
    const submitted: Record<string, unknown>[] = [];
    const { helper, calls, alerts } = harness(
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
    helper.getActiveLLMApiConfig = () => ({
        service: "Lab Gateway",
        apiType: "openai-responses",
        apiKey: "test-only",
        model: "test-model",
    });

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
    const { helper, calls, apis, getActiveLLMApiConfig } = harness(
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
    helper.getActiveLLMApiConfig = getActiveLLMApiConfig;
    for (const [endpoint, fileName, engine = "pdf2zh_next"] of [
        ["crop", "paper.pdf"],
        ["compare", "paper-dual.pdf"],
        ["crop-compare", "paper-dual.pdf"],
        ["crop-compare", "paper-dual-cut.pdf"],
        ["crop", "paper-dual.pdf", "pdf2zh"],
    ] as const) {
        const config = {
            ...helper.getServerConfig(),
            engine,
            service: "Lab Gateway",
            next_service: "Lab Gateway",
        };
        const result = await helper.sendRequest(
            { fileName, base64: "offline-fixture" },
            config,
            endpoint,
        );
        const request = submitted.at(-1)!;
        const serviceField = engine === "pdf2zh" ? "service" : "next_service";
        assert.equal(result.status, "success");
        assert.equal(request.url, `http://localhost:8890/${endpoint}`);
        assert.equal(Object.hasOwn(request.body, "llm_api"), false);
        assert.equal(request.body[serviceField], "bing");
        assert.equal(config[serviceField], "Lab Gateway");
    }
    assert.equal(calls.health, 0);
    assert.equal(calls.posts, 5);
});

test("legacy PDF2zh rejects a previously selected service that changes to a native API", async () => {
    const { helper, calls } = harness(
        async () => ({ status: 200, data: { status: "ok" } }),
        async () => ({ ok: true, text: async () => '{"status":"success"}' }),
    );
    helper.getActiveLLMApiConfig = () => ({
        service: "Lab Gateway",
        apiType: "anthropic-messages",
    });
    await assert.rejects(
        helper.sendRequest(
            { fileName: "paper.pdf", base64: "offline-fixture" },
            {
                ...helper.getServerConfig(),
                engine: "pdf2zh",
                service: "Lab Gateway",
            },
            "translate",
        ),
        /custom-service-protocol-engine-required/,
    );
    assert.equal(calls.health, 0);
    assert.equal(calls.posts, 0);
});

test("local attachment fallback validates PDF bytes before importing into Zotero", async () => {
    const { helper, localFile } = harness(async () => ({}));
    let writes = 0;
    let imports = 0;
    helper.safeExists = async () => true;
    helper.writeTempPdf = async () => {
        writes++;
        return "/tmp/test.pdf";
    };
    helper.addAttachment = async () => {
        imports++;
        return true;
    };
    const params = {
        localPath: "/output/result.pdf",
        fileName: "result.pdf",
        item: {},
        config: helper.getServerConfig(),
        options: {},
        type: "mono",
        attachKeys: new Set(),
    };
    for (const data of [
        "",
        "<html>Gateway error</html>",
        "%PDF-1.7 truncated",
    ]) {
        localFile.bytes = new TextEncoder().encode(data);
        await assert.rejects(
            helper.attachFromLocalPath(params),
            /不是完整 PDF/,
        );
    }
    assert.equal(writes, 0);
    assert.equal(imports, 0);
    localFile.bytes = new TextEncoder().encode("%PDF-1.7 test body\n%%EOF");
    assert.equal(await helper.attachFromLocalPath(params), true);
    assert.equal(imports, 1);
    assert.deepEqual(localFile.removed, ["/tmp/test.pdf"]);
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
    const { helper, alerts } = harness(
        async () => ({}),
        async () => ({
            ok: false,
            status: 413,
            text: async () =>
                '{"status":"error","message":"Request Entity Too Large"}',
        }),
    );
    await assert.rejects(
        helper.processSingleFile({
            fileName: "paper.pdf",
            item: {},
            config: helper.getServerConfig(),
            endpoint: "translate",
        }),
    );
    assert.match(alerts[0], /server-error-file-too-large/);
    assert.match(alerts[0], /server-error-phase-rejected/);
    assert.doesNotMatch(alerts[0], /server-error-phase-submit/);
});
