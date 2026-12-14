import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { clearSavedServerCredentials } from "../src/modules/credentialClear.ts";
import * as serverErrors from "../src/modules/pdf2zhServerErrors.ts";

const server = "https://server.test/subpath";
const success = { status: 200, data: { status: "success" } };

test("the Remove command clears only built-ins, refreshes local rows and reports failures once", async () => {
    const builtins = ["first", "second", "third", "groq"].map((service) => ({
        key: service.toUpperCase(),
        service,
        apiKey: "private-test-value",
    }));
    const rows = [
        ...builtins,
        { key: "A", service: "groq", apiType: "anthropic-messages" },
        { key: "B", service: "silicon", apiType: "openai-responses" },
        { key: "C", service: "openailiked", apiType: "openai-compatible" },
    ];
    const prefs: Record<string, unknown> = {
        llmApis: JSON.stringify(rows),
        new_serverip: `  ${server}///  `,
    };
    const alerts: string[] = [];
    const logs: unknown[][] = [];
    const requests: Array<[string, string]> = [];
    const first = Promise.withResolvers<typeof success>();
    const selection = {
        selected: [0, 1, 2, 4, 5, 6],
        clearSelection() {
            this.selected = [];
        },
    };
    const refreshed: string[][] = [];
    const cache = { map: new Map(), cachedKeys: [] as string[] };
    const treeInstance = {
        selection,
        invalidate() {
            refreshed.push([...cache.cachedKeys]);
        },
    };
    const commands = new Map<string, () => Promise<void>>();
    const removeButton = {
        disabled: false,
        addEventListener: (name: string, fn: () => Promise<void>) =>
            commands.set(name, fn),
    };
    const window = {
        document: {
            querySelector: () => null,
            getElementById(id: string) {
                if (id.endsWith("-llmapi-remove")) return removeButton;
                if (id.endsWith("-advanced"))
                    return { open: false, addEventListener() {} };
                return null;
            },
        },
    };
    const imports: Record<string, unknown> = {
        "../../package.json": { config: { addonRef: "test" } },
        "../utils/prefs": {
            getPref: (key: string) => prefs[key],
            setPref: (key: string, value: unknown) => {
                prefs[key] = value;
            },
        },
        "./credentialClear": { clearSavedServerCredentials },
        "./pdf2zhServerErrors": serverErrors,
        axios: {
            default: {
                post: async (url: string, body: { service: string }) => {
                    requests.push([url, body.service]);
                    if (body.service === "first") return first.promise;
                    if (body.service === "third")
                        throw new Error("private-test-value");
                    return success;
                },
            },
        },
    };
    // Load whole production modules and register the same command as Zotero.
    const addon = {
        data: {
            llmApis: cache,
            prefs: { window, tableHelper: { treeInstance } },
        },
    };
    for (const name of [
        "llmApiManager",
        "llmApiPreferences",
        "preferenceScript",
    ]) {
        const source = readFileSync(
            new URL(`../src/modules/${name}.ts`, import.meta.url),
            "utf8",
        );
        const { outputText } = ts.transpileModule(source, {
            compilerOptions: {
                module: ts.ModuleKind.CommonJS,
                target: ts.ScriptTarget.ES2022,
            },
        });
        const exports = {};
        runInNewContext(outputText, {
            exports,
            addon,
            Zotero: { locale: "en-US" },
            ztoolkit: {
                log: (...values: unknown[]) => logs.push(values),
                getGlobal: () => (message: string) => alerts.push(message),
            },
            require: (id: string) => imports[id] ?? {},
            setTimeout,
        });
        imports[`./${name}`] = exports;
    }
    const preferences = imports[
        "./preferenceScript"
    ] as typeof import("../src/modules/preferenceScript.ts");
    await preferences.registerPrefsScripts(window as unknown as Window);
    const remove = commands.get("command");
    assert.ok(remove);
    const pending = remove();
    assert.deepEqual(
        JSON.parse(String(prefs.llmApis)).map(
            (row: { service: string }) => row.service,
        ),
        ["groq"],
    );
    assert.deepEqual(selection.selected, []);
    assert.equal(removeButton.disabled, true);
    assert.deepEqual(refreshed.at(-1), ["GROQ"]);
    assert.deepEqual(alerts, []);
    assert.deepEqual(requests, [[`${server}/api/llm-api/clear`, "first"]]);
    first.resolve({ status: 200, data: { status: "error" } });
    await pending;
    assert.deepEqual(
        requests,
        ["first", "second", "third"].map((service) => [
            `${server}/api/llm-api/clear`,
            service,
        ]),
    );
    assert.equal(alerts.length, 1);
    assert.match(alerts[0], /2 of 3/);
    assert.match(alerts[0], /first, third/);
    assert.doesNotMatch(alerts[0], /second|groq|silicon|openailiked/i);
    assert.doesNotMatch(JSON.stringify([logs, alerts]), /private-test-value/);

    // The remaining built-in shares its name with the deleted Messages gateway.
    selection.selected = [0];
    await remove();
    assert.deepEqual(requests.at(-1), [`${server}/api/llm-api/clear`, "groq"]);
    assert.equal(requests.length, 4);
    assert.deepEqual(refreshed.at(-1), []);
    assert.equal(alerts.length, 1);
});

function captureFailures() {
    const alerts: string[] = [];
    return {
        alerts,
        report(failed: string[], total: number) {
            alerts.push(`${failed.length}/${total} ${failed.join(", ")}`);
        },
    };
}

test("cleanup waits for each service, then reports only failures in a single dialog", async () => {
    const { alerts, report } = captureFailures();
    const calls: Array<{ url: string; body: { service: string } }> = [];
    const first = Promise.withResolvers<typeof success>();
    const clear = clearSavedServerCredentials(
        server,
        [" first ", "second", "first", "", "third", "fourth"],
        async (url, body) => {
            calls.push({ url, body });
            if (body.service === "first") return first.promise;
            if (body.service === "second") {
                throw Object.assign(new Error("private-test-value"), {
                    config: {
                        headers: { Authorization: "private-test-value" },
                    },
                });
            }
            if (body.service === "third") return success;
            return { status: 500, data: { status: "success" } };
        },
        report,
    );
    assert.equal(calls.length, 1);
    assert.deepEqual(alerts, []);
    first.resolve({ status: 200, data: { status: "error" } });
    await clear;
    assert.deepEqual(
        calls,
        ["first", "second", "third", "fourth"].map((service) => ({
            url: `${server}/api/llm-api/clear`,
            body: { service },
        })),
    );
    assert.deepEqual(alerts, ["3/4 first, second, fourth"]);
});

test("only an explicit successful response confirms a clear", async () => {
    for (const response of [
        {
            status: 200,
            data: { status: "error", message: "private-test-value" },
        },
        { status: 204, data: null },
        { status: 200, data: {} },
        { status: 503, data: { status: "success" } },
    ]) {
        const { alerts, report } = captureFailures();
        await clearSavedServerCredentials(
            server,
            ["first"],
            async () => response,
            report,
        );
        assert.deepEqual(alerts, ["1/1 first"]);
    }
});

test("successful clears and empty selections produce no error dialog", async () => {
    const { alerts, report } = captureFailures();
    const calls: string[] = [];
    for (const services of [new Set(["first", "second"]), [], ["  "]]) {
        await clearSavedServerCredentials(
            server,
            services,
            async (_url, body) => {
                calls.push(body.service);
                return success;
            },
            report,
        );
    }
    assert.deepEqual(calls, ["first", "second"]);
    assert.deepEqual(alerts, []);
});

test("an unavailable server address reports uncleared services without a request", async () => {
    const { alerts, report } = captureFailures();
    let requests = 0;
    await clearSavedServerCredentials(
        undefined,
        ["first", "second"],
        async () => {
            requests++;
            return success;
        },
        report,
    );
    assert.equal(requests, 0);
    assert.deepEqual(alerts, ["2/2 first, second"]);
});
