import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as errors from "../src/modules/pdf2zhServerErrors.ts";
import * as pools from "../src/modules/pdf2zhPool.ts";

const source = fs.readFileSync(
    new URL("../src/modules/preferenceScript.ts", import.meta.url),
    "utf8",
);
const script = ts.transpileModule(
    source + "\nexport { bindPrefEvents, bindPoolPicker };",
    {
        compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
        },
    },
).outputText;

function setup(discoveryPort?: number, pool = "", split = true) {
    const handlers: Record<string, () => Promise<void>> = {};
    const events = {
        addEventListener(name: string, fn: () => Promise<void>) {
            handlers[name] = fn;
        },
    };
    const opened: string[] = [];
    const saved: string[] = [];
    const status = { textContent: "", dataset: {} };
    const alerts: string[] = [];
    const timers: (() => void)[] = [];
    const address = { ...events, value: "http://localhost:8891" };
    const button = { ...events, disabled: false };
    const find = (id: string) => {
        if (id.endsWith("-openWebDashboard"))
            return {
                addEventListener(_name: string, fn: () => Promise<void>) {
                    handlers.open = fn;
                },
            };
        if (id.endsWith("-new_serverip")) return address;
        if (id.endsWith("-checkConnection")) return button;
        if (id.endsWith("-connectionStatus")) return status;
        return null;
    };
    const request = Promise.withResolvers<unknown>();
    const context = {
        exports: {} as {
            bindPrefEvents(): void;
            bindPoolPicker(
                doc: object,
                prefix: string,
                address: object,
                input: object,
            ): void;
        },
        addon: {
            data: {
                prefs: {
                    window: {
                        document: { getElementById: find, querySelector: find },
                    },
                },
            },
        },
        Zotero: {
            locale: "zh-CN",
            launchURL: (url: string) => opened.push(url),
        },
        ztoolkit: {
            log() {},
            getGlobal: () => (message: string) => alerts.push(message),
            ProgressWindow: class {
                createLine() {
                    return this;
                }
                show() {}
                close() {}
                changeLine() {}
            },
        },
        setTimeout(fn: () => void) {
            timers.push(fn);
        },
        require(name: string) {
            if (name === "../../package.json")
                return { config: { addonRef: "test" } };
            if (name === "./pdf2zhServerErrors") return errors;
            if (name === "./pdf2zhPool") return pools;
            if (name === "../utils/prefs")
                return {
                    getPref: (key: string) =>
                        key === "engine"
                            ? "pdf2zh_next"
                            : key === "accountPoolId"
                              ? pool
                              : key === "poolBatchSplit"
                                ? split
                                : address.value,
                    setPref: (_key: string, url: string) => saved.push(url),
                };
            if (name === "../utils/locale")
                return { getString: (key: string) => key };
            if (name === "axios")
                return {
                    default: {
                        get: async (url: string) => {
                            const port = Number(new URL(url).port);
                            if (!discoveryPort || port === 8891)
                                return request.promise;
                            if (port !== discoveryPort)
                                throw new Error("offline");
                            return {
                                status: 200,
                                data: {
                                    status: "ok",
                                    version: "4.2.0",
                                    message: "PDF2zh Server is running",
                                },
                            };
                        },
                    },
                };
            return {};
        },
    };
    vm.runInNewContext(script, context);
    context.exports.bindPrefEvents();
    return {
        bindPoolPicker: context.exports.bindPoolPicker,
        handlers,
        address,
        button,
        status,
        request,
        opened,
        saved,
        alerts,
        timers,
    };
}

test("the picker shows saved pools before Zotero binds its fields and discards a stale catalog", async () => {
    for (const split of [true, false]) {
        const { bindPoolPicker, request } = setup(
            undefined,
            "work,home",
            split,
        );
        const element = () => {
            const listeners: Record<string, () => Promise<void>> = {};
            return {
                listeners,
                value: "",
                textContent: "",
                dataset: {},
                checked: false,
                addEventListener(key: string, fn: () => Promise<void>) {
                    listeners[key] = fn;
                },
                replaceChildren() {},
            };
        };
        const address = element();
        address.value = "http://127.0.0.1:18891";
        const input = element();
        const fields = {
            loadAccountPools: element(),
            accountPoolChoices: element(),
            poolSelectionStatus: element(),
            poolBatchSplit: element(),
        };
        const doc = { getElementById: (id: keyof typeof fields) => fields[id] };
        bindPoolPicker(doc, "", address, input);
        const expected = split
            ? "operation-pool-selected"
            : "operation-error-pool-split";
        assert.equal(fields.poolSelectionStatus.textContent, expected);
        const pending = fields.loadAccountPools.listeners.click();
        address.value = "http://localhost:18891";
        address.listeners.input();
        request.resolve({ data: { status: "error" } });
        await pending;
        assert.equal(fields.poolSelectionStatus.textContent, expected);
    }
});

test("only a verified health response shows connected, and editing the address clears it", async () => {
    const { handlers, status, button, address, request } = setup();
    assert.equal(status.textContent, "");
    const pending = handlers.click();
    assert.equal(button.disabled, true);
    request.resolve({ status: 200, data: { status: "ok", version: "4.1" } });
    await pending;
    assert.equal(button.disabled, false);
    assert.equal(status.textContent, "连接正常");
    address.value = "http://localhost:8892";
    handlers.input();
    assert.equal(status.textContent, "");
});

test("a late result cannot mark a different server as healthy", async () => {
    const { handlers, status, address, request } = setup();
    const pending = handlers.click();
    address.value = "http://localhost:8893";
    handlers.input();
    request.resolve({ status: 200, data: { status: "ok", version: "4.1" } });
    await pending;
    assert.equal(status.textContent, "");
});

test("an unrelated service answering HTTP 200 reports failure and permits retry", async () => {
    const { handlers, status, button, request } = setup();
    request.resolve({ status: 200, data: {} });
    await handlers.click();
    assert.equal(status.textContent, "连接失败");
    assert.equal(button.disabled, false);
});

test("opening the web monitor uses the current address, including a reverse proxy prefix", async () => {
    const { address, handlers, opened } = setup();
    address.value = "https://example.test/pdf2zh/";
    await handlers.open();
    assert.deepEqual(opened, ["https://example.test/pdf2zh/"]);
});

test("verified discovery writes the new local address once and reports synchronization", async () => {
    const { handlers, address, status, request, saved, timers, alerts } =
        setup(8894);
    const pending = handlers.click();
    request.reject(new Error("offline"));
    await pending;
    assert.equal(status.textContent, "连接正常");
    assert.equal(address.value, "http://localhost:8894");
    assert.deepEqual(saved, ["http://localhost:8894"]);
    timers.forEach((fn) => fn());
    assert.match(alerts[0], /operation-server-port-synced/);
});

test("checking a pool does not adopt a different port or report a non-pool server as connected", async () => {
    for (const online of [false, true]) {
        const { handlers, status, request, saved } = setup(8894, "lab");
        const pending = handlers.click();
        if (online)
            request.resolve({
                status: 200,
                data: { status: "ok", version: "4.1" },
            });
        else request.reject(new Error("offline"));
        await pending;
        assert.equal(status.textContent, "连接失败");
        assert.deepEqual(saved, []);
    }
});

test("a server limited to one pool cannot pass a multi-pool connection check", async () => {
    const { handlers, status, request } = setup(undefined, "work,home");
    request.resolve({
        status: 200,
        data: { status: "ok", version: "4.2.11", accountPool: true },
    });
    await handlers.click();
    assert.equal(status.textContent, "连接失败");
});

test("editing during discovery suppresses both the stale write and the synchronization alert", async () => {
    const { handlers, address, request, saved, timers, alerts } = setup(8894);
    const pending = handlers.click();
    address.value = "http://localhost:8895";
    handlers.input();
    request.reject(new Error("offline"));
    await pending;
    timers.forEach((fn) => fn());
    assert.equal(address.value, "http://localhost:8895");
    assert.deepEqual(saved, []);
    assert.deepEqual(alerts, []);
});
