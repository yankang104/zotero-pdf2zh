import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";
import { rpmServices } from "../src/modules/pdf2zhFailover.ts";
import { resolveApiBaseUrl } from "../src/modules/llmApiUrl.ts";

const editor = fs.readFileSync(
    new URL("../addon/content/llmApiEditor.xhtml", import.meta.url),
    "utf8",
);
const source = [...editor.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map((match) => match[1])
    .join("\n");
const ast = ts.createSourceFile(
    "editor.js",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
);
function definition(name: string): string {
    let result = "";
    function visit(node: ts.Node) {
        if (
            ts.isVariableDeclaration(node) &&
            node.name.getText(ast) === name &&
            node.initializer
        )
            result = node.initializer.getText(ast);
        ts.forEachChild(node, visit);
    }
    visit(ast);
    assert.ok(result, `Missing definition: ${name}`);
    return result;
}
const context = vm.createContext({});
for (const name of [
    "REASONING_EFFORT_VALUES",
    "PDF2ZH_NEXT_SERVICE_ALIASES",
    "PDF2ZH_NEXT_EXTRA_FIELDS",
    "UI_TEXT",
]) {
    vm.runInContext(`var ${name} = ${definition(name)};`, context);
}

test("API editor translations cover both languages and literal lookups", () => {
    const messages = context.UI_TEXT;
    assert.deepEqual(
        Object.keys(messages.zh).sort(),
        Object.keys(messages.en).sort(),
    );
    for (const match of source.matchAll(/\bt\("([^"]+)"\)/g)) {
        assert.ok(
            messages.zh[match[1]],
            `Missing editor translation: ${match[1]}`,
        );
    }
});

test("editor preset extra fields and service aliases exist in the Server map", () => {
    const server = fs.readFileSync(
        new URL("../../server/utils/config_map.py", import.meta.url),
        "utf8",
    );
    const nextMap = server.slice(server.indexOf("pdf2zh_next_config_map ="));
    for (const [service, fields] of Object.entries(
        context.PDF2ZH_NEXT_EXTRA_FIELDS,
    )) {
        assert.ok(
            nextMap.includes(`"${service}"`),
            `Unknown service: ${service}`,
        );
        for (const field of fields as {
            key: string;
            zh: string;
            en: string;
        }[]) {
            assert.ok(
                nextMap.includes(`"${field.key}"`),
                `Unmapped field: ${field.key}`,
            );
            assert.ok(
                field.zh && field.en,
                `Missing field label: ${field.key}`,
            );
        }
    }
    for (const canonical of Object.values(
        context.PDF2ZH_NEXT_SERVICE_ALIASES,
    )) {
        assert.ok(
            nextMap.includes(`"${canonical}"`),
            `Unknown alias target: ${canonical}`,
        );
    }
});

function saveApiConfig(
    effort: string,
    previous: Record<string, string | boolean> = {},
    service = "Fixture Gateway",
    protocol = "openai-compatible",
) {
    const elements = {
        service: { value: service },
        model: { value: "fixture-model" },
        apiKey: { value: "test-only" },
        apiUrl: { value: "https://gateway.test/v1" },
        rpm: { value: "" },
        activate: { checked: true },
        "custom-api-type": { value: protocol },
        "custom-reasoning-effort": { value: effort },
        "extra-fields-container": {
            getElementsByClassName: () =>
                Object.entries(previous).map(([key, value]) => ({
                    querySelector: (selector: string) => ({
                        value: selector === ".extra-key" ? key : String(value),
                    }),
                })),
        },
    };
    const args = vm.runInNewContext(
        `${source}
        currentData = window.arguments[0].data;
        window.saveLLMApi();
        window.arguments[0];`,
        {
            document: {
                addEventListener: () => {},
                getElementById: (id: keyof typeof elements) => elements[id],
            },
            window: {
                arguments: [{ data: { service, extraData: previous } }],
                close() {},
            },
            URL,
        },
    );
    assert.equal(args.result?.success, true);
    return args.result.data;
}

test("saving a custom gateway sends the selected reasoning effort", () => {
    const data = saveApiConfig("high");
    assert.equal(data.apiType, "openai-compatible");
    assert.equal(data.extraData.openai_compatible_reasoning_effort, "high");
    assert.equal(data.extraData.openai_compatible_send_reasoning_effort, true);
});

test("returning to default clears previously enabled reasoning effort", () => {
    const { extraData } = saveApiConfig("", {
        openai_compatible_reasoning_effort: "high",
        openai_compatible_send_reasoning_effort: "true",
        openai_compatible_timeout: "90",
    });
    assert.equal(extraData.openai_compatible_reasoning_effort, undefined);
    assert.equal(extraData.openai_compatible_send_reasoning_effort, undefined);
    assert.equal(extraData.openai_compatible_timeout, "90");
});

test("saving default preserves an older explicitly disabled effort", () => {
    const { extraData } = saveApiConfig("", {
        openai_compatible_reasoning_effort: "high",
        openai_compatible_send_reasoning_effort: "false",
    });
    assert.equal(extraData.openai_compatible_reasoning_effort, "high");
    assert.equal(extraData.openai_compatible_send_reasoning_effort, "false");
});

test("saving default clears an old send flag with no effort", () => {
    for (const flag of ["true", "y"]) {
        const { extraData } = saveApiConfig("", {
            openai_compatible_send_reasoning_effort: flag,
        });
        assert.equal(
            extraData.openai_compatible_send_reasoning_effort,
            undefined,
        );
    }
});

test("OpenAI-Liked uses the same reasoning control as a custom gateway", () => {
    const data = saveApiConfig(
        "medium",
        {},
        "openailiked",
        "openai-compatible",
    );
    assert.equal(data.apiType, undefined);
    assert.equal(data.extraData.openai_compatible_reasoning_effort, "medium");
    assert.equal(data.extraData.openai_compatible_send_reasoning_effort, true);
});

test("saving a custom API preserves its selected protocol and supported effort", () => {
    for (const [protocol, effort] of [
        ["openai-responses", "minimal"],
        ["anthropic-messages", "medium"],
    ]) {
        const data = saveApiConfig(effort, {}, "Fixture Gateway", protocol);
        assert.equal(data.apiType, protocol);
        assert.equal(data.extraData.openai_compatible_reasoning_effort, effort);
        assert.equal(
            data.extraData.openai_compatible_send_reasoning_effort,
            true,
        );
    }
});

test("changing a custom API to Anthropic Messages clears an incompatible effort", () => {
    const { extraData } = saveApiConfig(
        "minimal",
        {
            openai_compatible_reasoning_effort: "minimal",
            openai_compatible_send_reasoning_effort: "true",
        },
        "Fixture Gateway",
        "anthropic-messages",
    );
    assert.equal(extraData.openai_compatible_reasoning_effort, undefined);
    assert.equal(extraData.openai_compatible_send_reasoning_effort, undefined);
});

class EditorElement {
    id = "";
    className = "";
    value = "";
    textContent = "";
    disabled = false;
    type = "";
    hidden = false;
    focused = false;
    focus() {
        this.focused = true;
    }
    attributes = new Map<string, string>();
    setAttribute(name: string, value: string) {
        this.attributes.set(name, value);
    }
    children: EditorElement[] = [];
    events = new Map<string, (event: { target: EditorElement }) => unknown>();
    style = {};
    classList = { add() {}, remove() {} };
    get firstChild() {
        return this.children[0];
    }
    appendChild(child: EditorElement) {
        this.children.push(child);
    }
    removeChild(child: EditorElement) {
        this.children.splice(this.children.indexOf(child), 1);
    }
    insertBefore(child: EditorElement) {
        this.children.unshift(child);
    }
    replaceChildren() {
        this.children = [];
    }
    getElementsByClassName(name: string) {
        return this.children.filter((child) =>
            child.className.split(" ").includes(name),
        );
    }
    querySelector(selector: string) {
        return this.getElementsByClassName(selector.slice(1))[0];
    }
    addEventListener(
        event: string,
        handler: (event: { target: EditorElement }) => unknown,
    ) {
        this.events.set(event, handler);
    }
    emit(event: string) {
        return this.events.get(event)?.({ target: this });
    }
}

function openCustomEditor(
    apiType: string,
    apiUrl: string,
    extraData: Record<string, string> = {},
    service = "Fixture Gateway",
    rpm?: number,
) {
    const create = () => new EditorElement();
    const elements = [...editor.matchAll(/\bid="([^"]+)"/g)].map(([, id]) =>
        Object.assign(create(), { id }),
    );
    const control = (id: string) =>
        elements.find((element) => element.id === id);
    const enhancements = fs.readFileSync(
        new URL(
            "../addon/content/llmApiEditorEnhancements.js",
            import.meta.url,
        ),
        "utf8",
    );
    const requests: unknown[] = [];
    const alerts: string[] = [];
    const handlers = new Map<string, () => void>();
    const context = vm.createContext({
        alert: (message: string) => alerts.push(message),
        document: {
            documentElement: { lang: "en" },
            head: create(),
            addEventListener: (event: string, handler: () => void) =>
                handlers.set(event, handler),
            querySelector: () => create(),
            getElementById: control,
            createElement: () => {
                const element = create();
                elements.push(element);
                return element;
            },
        },
        window: {
            close() {},
            arguments: [
                {
                    rpmServices,
                    resolveApiBaseUrl,
                    data: {
                        service,
                        apiType,
                        apiUrl,
                        rpm,
                        apiKey: "test-only",
                        extraData,
                    },
                },
            ],
        },
        URL,
        Zotero: {
            HTTP: {
                TimeoutException: class extends Error {},
                request: async (
                    method: string,
                    url: string,
                    { headers, body }: { headers: object; body?: string },
                ) => {
                    requests.push({
                        method,
                        url,
                        headers: { ...headers },
                        ...(body ? { body: JSON.parse(body) } : {}),
                    });
                    return {
                        status: 200,
                        response:
                            method === "GET"
                                ? { data: [{ id: "fixture-model" }] }
                                : { choices: [{ message: { content: "OK" } }] },
                    };
                },
            },
        },
    });
    vm.runInContext(`${source}\ninitializeForm();\nbindEvents();`, context);
    vm.runInContext(enhancements, context);
    handlers.get("DOMContentLoaded")!();
    return {
        control,
        requests,
        alerts,
        http: context.Zotero.HTTP,
        document: context.document,
        readProbeResponse: vm.runInContext("readModelProbeResponse", context),
        save() {
            control("save-btn")!.emit("click");
            return context.window.arguments[0].result?.data;
        },
    };
}

test("Groq saves as a preset with an API key, model and RPM but no explicit URL", async () => {
    const { control, save, alerts, requests } = openCustomEditor(
        "",
        "",
        {},
        "groq",
        12,
    );
    control("model")!.value = "llama-3-3-70b-versatile";
    await control("probe-api")!.emit("click");
    const saved = save();
    assert.deepEqual(alerts, []);
    assert.equal(saved.service, "groq");
    assert.equal(saved.apiType, undefined);
    assert.equal(saved.apiKey, "test-only");
    assert.equal(saved.model, "llama-3-3-70b-versatile");
    assert.equal(saved.rpm, 12);
    assert.equal(saved.apiUrl, "");
    assert.deepEqual(requests, [
        {
            method: "GET",
            url: "https://api.groq.com/openai/v1/models",
            headers: { Authorization: "Bearer test-only" },
        },
    ]);
});

test("reopening an older custom gateway named groq preserves its explicit protocol and URL", () => {
    const { control, save } = openCustomEditor(
        "anthropic-messages",
        "https://gateway.test/messages",
        {},
        "groq",
        12,
    );
    control("model")!.value = "fixture-model";
    const saved = save();
    assert.equal(saved.apiType, "anthropic-messages");
    assert.equal(saved.apiUrl, "https://gateway.test/messages");
    assert.equal(saved.rpm, 12);
    assert.equal(control("custom-api-type")!.hidden, false);
});

test("the editor restores, updates and clears optional RPM separately from model parameters", () => {
    const open = (rpm?: number) =>
        openCustomEditor(
            "openai-responses",
            "https://gateway.test/v1",
            {},
            "Lab",
            rpm,
        );
    const { control, save } = open(15);
    assert.equal(control("rpm")?.value, "15");
    control("model")!.value = "test-model";
    control("rpm")!.value = " 42 ";
    const saved = save();
    assert.equal(saved.rpm, 42);
    assert.equal("rpm" in saved.extraData, false);
    const reopened = open(saved.rpm);
    reopened.control("model")!.value = "test-model";
    reopened.control("rpm")!.value = "";
    assert.equal("rpm" in reopened.save(), false);
});

test("invalid RPM stays editable with a focused field and a correction message", () => {
    const { control, save } = openCustomEditor("", "", {}, "openai");
    assert.equal(control("rpm")?.value, "");
    for (const value of ["0", "-1", "3.5", "7foo", "1e2", "9007199254740992"]) {
        control("rpm")!.value = value;
        assert.equal(save(), undefined);
        assert.equal(control("rpm")!.focused, true);
        assert.match(control("rpm-error")!.textContent, /RPM/);
    }
    control("rpm")!.value = "1";
    control("rpm")!.emit("input");
    assert.equal(control("rpm-error")!.textContent, "");
    assert.equal(save().rpm, 1);
});

test("switching to an independent adapter hides RPM and excludes the previous value from save", () => {
    const { control, save } = openCustomEditor("", "", {}, "openai", 30);
    assert.equal(control("rpm-group")?.hidden, false);
    for (const service of [
        "silicon",
        "ollama",
        "azure-openai",
        "qwen-mt",
        "deepl",
        " ollama ",
    ]) {
        control("service")!.value = service;
        control("service")!.emit("input");
        assert.equal(control("rpm-group")?.hidden, true, service);
    }
    assert.equal("rpm" in save(), false);
});

test("reopening a Responses configuration restores its protocol and updates effort choices on change", () => {
    const { control } = openCustomEditor(
        "openai-responses",
        "https://gateway.test/v1",
        {
            openai_compatible_reasoning_effort: "minimal",
            openai_compatible_send_reasoning_effort: "true",
        },
    );
    const protocol = control("custom-api-type");
    const effort = control("custom-reasoning-effort")!;
    assert.equal(protocol?.hidden, false);
    assert.equal(control("custom-reasoning")?.hidden, false);
    assert.equal(protocol?.value, "openai-responses");
    assert.equal(effort.value, "minimal");
    assert.deepEqual(
        effort.children.map(({ value }) => value),
        ["", "none", "minimal", "low", "medium", "high", "xhigh", "max"],
    );
    protocol!.value = "anthropic-messages";
    protocol!.emit("change");
    assert.equal(effort.value, "");
    assert.deepEqual(
        effort.children.map(({ value }) => value),
        ["", "low", "medium", "high", "xhigh", "max"],
    );
});

test("all three probes use /v1 for a bare custom host without editing the saved URL", async () => {
    const base = "https://gateway.test";
    const { control, requests, save } = openCustomEditor(
        "openai-compatible",
        base,
    );
    control("model")!.value = "fixture-model";
    for (const [protocol, route] of [
        ["openai-compatible", "chat/completions"],
        ["openai-responses", "responses"],
        ["anthropic-messages", "messages"],
    ]) {
        control("custom-api-type")!.value = protocol;
        control("custom-api-type")!.emit("change");
        await control("probe-api")!.emit("click");
        await control("fetch-models-btn")!.emit("click");
        await control("probe-model")!.emit("click");
        assert.deepEqual(
            requests
                .splice(0)
                .map((request: any) => [request.method, request.url]),
            [
                ["GET", "https://gateway.test/v1/models"],
                ["GET", "https://gateway.test/v1/models"],
                ["POST", `https://gateway.test/v1/${route}`],
            ],
        );
        assert.equal(control("apiUrl")!.value, base);
    }
    assert.equal(save().apiUrl, base);
});

test("Fetch Model List uses the selected API authentication and provider prefix", async () => {
    for (const [protocol, base, url, headers] of [
        [
            "openai-compatible",
            "http://[::1]:8080/?tenant=a%2Fb",
            "http://[::1]:8080/v1/models?tenant=a%2Fb",
            { Authorization: "Bearer test-only" },
        ],
        [
            "openai-compatible",
            "https://gateway.test/custom/",
            "https://gateway.test/custom/models",
            { Authorization: "Bearer test-only" },
        ],
        [
            "openai-compatible",
            "https://gateway.test/chat/completions",
            "https://gateway.test/models",
            { Authorization: "Bearer test-only" },
        ],
        [
            "openai-responses",
            "https://gateway.test/openai/v1/responses/",
            "https://gateway.test/openai/v1/models",
            { Authorization: "Bearer test-only" },
        ],
        [
            "anthropic-messages",
            "https://gateway.test/messages",
            "https://gateway.test/models",
            { "x-api-key": "test-only", "anthropic-version": "2023-06-01" },
        ],
        [
            "anthropic-messages",
            "https://gateway.test/",
            "https://gateway.test/v1/models",
            { "x-api-key": "test-only", "anthropic-version": "2023-06-01" },
        ],
    ] as const) {
        const { control, requests } = openCustomEditor(protocol, base);
        await control("fetch-models-btn")!.emit("click");
        assert.deepEqual(requests, [{ method: "GET", url, headers }]);
    }
});

test("built-in probes preserve their own path conventions", async () => {
    for (const [service, path] of [
        ["openailiked", "/models"],
        ["xinference", "/v1/models"],
        ["ollama", "/api/tags"],
    ]) {
        const { control, requests } = openCustomEditor(
            "",
            "http://localhost:8080",
            {},
            service,
        );
        await control("probe-api")!.emit("click");
        assert.equal(
            (requests[0] as { url: string }).url,
            `http://localhost:8080${path}`,
        );
    }
});

test("a connection probe only lists models and a model test requires a selected model", async () => {
    const { control, requests } = openCustomEditor(
        "openai-compatible",
        "https://test.invalid/v1",
    );
    await control("probe-api")!.emit("click");
    assert.equal(control("probe-result")!.attributes.get("data-state"), "good");
    await control("probe-model")!.emit("click");
    assert.equal(
        control("probe-result")!.attributes.get("data-state"),
        "error",
    );
    assert.equal(control("probe-api")!.disabled, false);
    assert.deepEqual(requests, [
        {
            method: "GET",
            url: "https://test.invalid/v1/models",
            headers: { Authorization: "Bearer test-only" },
        },
    ]);
});

test("the model probe uses the selected protocol, effort and gateway prefix", async () => {
    for (const [protocol, route, effortField] of [
        ["openai-compatible", "chat/completions", "reasoning_effort"],
        ["openai-responses", "responses", "reasoning"],
        ["anthropic-messages", "messages", "output_config"],
    ] as const) {
        const url = "https://test.invalid/gateway/v1/" + route;
        const { control, requests } = openCustomEditor(protocol, url);
        control("model")!.value = "demo-v1";
        control("custom-reasoning-effort")!.value = "high";
        await control("probe-model")!.emit("click");
        assert.equal(requests.length, 1);
        const request = requests[0] as {
            method: string;
            url: string;
            body: Record<string, unknown>;
            headers: Record<string, string>;
        };
        assert.equal(request.method, "POST");
        assert.equal(request.url, url);
        assert.equal(request.body.model, "demo-v1");
        assert.deepEqual(
            request.body[effortField],
            effortField === "reasoning_effort" ? "high" : { effort: "high" },
        );
        assert.equal(
            request.headers[
                protocol === "anthropic-messages"
                    ? "x-api-key"
                    : "Authorization"
            ],
            protocol === "anthropic-messages"
                ? "test-only"
                : "Bearer test-only",
        );
        assert.equal(
            control("probe-result")!.attributes.get("data-state"),
            "good",
        );
        assert.ok(!control("probe-result")!.textContent.includes("test-only"));
    }
});

test("saved OpenAI and OpenAI-Liked profiles can switch to Responses and back", async () => {
    for (const service of ["openai", "openailiked"]) {
        const oldUrl = "https://example.test/gateway/v1/chat/completions";
        const { control, requests, save } = openCustomEditor(
            "",
            oldUrl,
            {},
            service,
        );
        const protocol = control("custom-api-type")!;
        assert.equal(protocol.hidden, false);
        assert.equal(protocol.value, "openai-compatible");
        control("model")!.value = "test-model";
        protocol.value = "openai-responses";
        protocol.emit("change");
        control("custom-reasoning-effort")!.value = "high";
        await control("probe-model")!.emit("click");
        const request = requests[0] as any;
        assert.equal(request.url, "https://example.test/gateway/v1/responses");
        assert.equal(request.body.input, "Reply with OK.");
        assert.equal(request.body.reasoning.effort, "high");
        const data = save();
        assert.equal(data.apiType, "openai-responses");
        assert.equal(data.service, service);
        assert.equal(data.extraData.openai_compatible_reasoning_effort, "high");
        const reopened = openCustomEditor(
            data.apiType,
            data.apiUrl,
            data.extraData,
            service,
        );
        assert.equal(
            reopened.control("custom-api-type")!.value,
            "openai-responses",
        );
        assert.equal(
            reopened.control("custom-reasoning-effort")!.value,
            "high",
        );
        reopened.control("model")!.value = "test-model";
        reopened.control("custom-api-type")!.value = "openai-compatible";
        reopened.control("custom-api-type")!.emit("change");
        assert.equal(reopened.save().apiType, undefined);
    }
});

test("OpenAI reasoning controls save the native flags, not the compatible-provider flags", () => {
    const data = saveApiConfig("high", {}, "openai");
    assert.equal(data.extraData.openai_reasoning_effort, "high");
    assert.equal(data.extraData.openai_send_reasoning_effort, true);
    assert.equal(data.extraData.openai_compatible_reasoning_effort, undefined);
    const cleared = saveApiConfig("", data.extraData, "openai");
    assert.equal(cleared.extraData.openai_send_reasoning_effort, undefined);
    assert.equal(cleared.extraData.openai_reasoning_effort, undefined);
});

test("native OpenAI restores its saved effort beside its preset protocol", () => {
    const { control } = openCustomEditor(
        "",
        "https://test.invalid/v1",
        {
            openai_send_reasoning_effort: "true",
            openai_reasoning_effort: "high",
        },
        "openai",
    );
    assert.equal(control("fixed-protocol")!.hidden, true);
    assert.equal(control("custom-reasoning")!.hidden, false);
    assert.equal(control("custom-reasoning-effort")!.value, "high");
});

test("a model test rejects a successful HTTP response with no reply", async () => {
    const { control, http } = openCustomEditor(
        "openai-responses",
        "https://test.invalid/v1",
    );
    control("model")!.value = "demo-v1";
    http.request = async () => ({ status: 200, response: { output: [] } });
    await control("probe-model")!.emit("click");
    assert.equal(
        control("probe-result")!.attributes.get("data-state"),
        "error",
    );
    assert.match(control("probe-result")!.textContent, /no valid reply/i);
});

test("a slow model can reply after 109 seconds without extending connection checks or retrying", async () => {
    const { control, http } = openCustomEditor(
        "openai-responses",
        "https://test.invalid/v1",
    );
    control("model")!.value = "demo-v1";
    const calls: string[] = [];
    http.request = async (method, url, { timeout, responseType }) => {
        calls.push(method);
        const duration = method === "GET" ? 25_000 : 109_000;
        if (timeout < duration) throw new http.TimeoutException();
        const data = {
            status: "completed",
            output: [
                {
                    type: "message",
                    content: [{ type: "output_text", text: "OK" }],
                },
            ],
        };
        return {
            status: 200,
            response: responseType === "json" ? data : JSON.stringify(data),
        };
    };
    const result = control("probe-result")!;
    await control("probe-api")!.emit("click");
    assert.equal(result.attributes.get("data-state"), "error");
    await control("probe-model")!.emit("click");
    assert.equal(
        result.attributes.get("data-state"),
        "good",
        result.textContent,
    );
    assert.deepEqual(calls, ["GET", "POST"]);
});

test("model timeouts identify the current service's edited time limit without leaking provider details", async () => {
    for (const [service, field] of [
        ["Fixture Gateway", "openai_compatible_timeout"],
        ["openailiked", "openai_compatible_timeout"],
        ["openai", "openai_timeout"],
        ["AliyunDashScope", "aliyun_dashscope_timeout"],
    ]) {
        const { control, http, document } = openCustomEditor(
            "openai-compatible",
            "https://test.invalid/v1",
            { [field]: "90" },
            service,
        );
        document.documentElement.lang = "zh-CN";
        control("model")!.value = "demo-v1";
        const row = control("extra-fields-container")!.children[0];
        const input = row.querySelector(".extra-value");
        const timeouts: number[] = [];
        http.request = async (method, url, { timeout }) => {
            timeouts.push(timeout);
            throw new http.TimeoutException("private-provider-message");
        };
        for (const value of ["45.5", "", "-2", "Infinity"]) {
            input.value = value;
            await control("probe-model")!.emit("click");
            const result = control("probe-result")!;
            assert.equal(result.attributes.get("data-state"), "error");
            assert.match(result.textContent, /超时/);
            assert.match(
                result.textContent,
                value === "45.5" ? /45\.5 秒/ : /120 秒/,
            );
            assert.doesNotMatch(
                result.textContent,
                /private-provider-message|test-only/,
            );
            assert.equal(control("probe-model")!.disabled, false);
        }
        assert.deepEqual(
            timeouts,
            [45_500, 120_000, 120_000, 120_000],
            service,
        );
    }
});

test("model probes recognize completed Responses and Chat streams returned by gateways", async () => {
    for (const [protocol, stream] of [
        [
            "openai-responses",
            ': ping\r\n\r\nevent: response.completed\r\ndata: {"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"OK"}]}]}}\r\n\r\n',
        ],
        [
            "openai-responses",
            'data: {"type":"response.output_text.delta","delta":"OK"}\n\ndata: {"type":"response.completed","response":{"status":"completed"}}\n\n',
        ],
        [
            "openai-compatible",
            'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        ],
    ]) {
        const { control, http } = openCustomEditor(
            protocol,
            "https://test.invalid/v1",
        );
        control("model")!.value = "demo-v1";
        http.request = async (method, url, { responseType }) => ({
            status: 200,
            response: responseType === "json" ? null : stream,
            getResponseHeader: () => "text/event-stream; charset=utf-8",
        });
        await control("probe-model")!.emit("click");
        const result = control("probe-result")!;
        assert.equal(
            result.attributes.get("data-state"),
            "good",
            result.textContent,
        );
    }
});

test("model probes parse SSE protocol fields before event data", async () => {
    for (const stream of [
        'id: 42\ndata: {"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"OK"}]}]}}\n\n',
        'retry: 1000\ndata: {"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"OK"}]}]}}\n\n',
        ': ping\rid: 42\rretry: 1000\revent: response.completed\rdata: {"response":\rdata: {"output_text":"OK"}}\r\r',
    ]) {
        const { control, http } = openCustomEditor(
            "openai-responses",
            "https://test.invalid/v1",
        );
        control("model")!.value = "demo-v1";
        http.request = async (method, url, { responseType }) => ({
            status: 200,
            response: responseType === "json" ? null : stream,
            getResponseHeader: () => "text/event-stream",
        });
        await control("probe-model")!.emit("click");
        const result = control("probe-result")!;
        assert.equal(
            result.attributes.get("data-state"),
            "good",
            result.textContent,
        );
    }
});

test("Messages probes require a completed text reply, even with an SSE id or retry prefix", async () => {
    const { control, http, readProbeResponse } = openCustomEditor(
        "anthropic-messages",
        "https://test.invalid/v1",
    );
    control("model")!.value = "demo-v1";
    const frame = (type: string, fields = {}) =>
        `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
    const start =
        "id: 17\nretry: 1000\n" +
        frame("message_start", { message: { role: "assistant", content: [] } });
    const text =
        frame("content_block_start", {
            index: 0,
            content_block: { type: "text", text: "" },
        }) +
        ["Hello", " ", "world"]
            .map((text) =>
                frame("content_block_delta", {
                    index: 0,
                    delta: { type: "text_delta", text },
                }),
            )
            .join("") +
        frame("content_block_stop", { index: 0 });
    const finish = (reason: string) =>
        frame("message_delta", { delta: { stop_reason: reason } }) +
        frame("message_stop");
    const complete = start + text + finish("end_turn");
    const malformed = frame("content_block_delta", {
        index: 0,
        delta: { type: "text_delta", text: { value: "not text" } },
    });
    for (const [response, expected] of [
        [complete, "good"],
        [start + text + finish("stop_sequence"), "good"],
        [start + text, "error"],
        [start + text + frame("message_stop"), "error"],
        [start + text + malformed + finish("end_turn"), "error"],
        [start + text + finish("max_tokens"), "error"],
        [start + text + finish("refusal"), "error"],
        [start + frame("ping") + finish("end_turn"), "error"],
        [start + text + frame("error") + finish("end_turn"), "error"],
    ] as const) {
        http.request = async () => ({ status: 200, response });
        await control("probe-model")!.emit("click");
        const result = control("probe-result")!;
        assert.equal(
            result.attributes.get("data-state"),
            expected,
            result.textContent,
        );
    }
    assert.equal(readProbeResponse(complete)?.output_text, "Hello world");
});

test("Responses and Chat SSE deltas preserve all text, including whitespace", () => {
    const { readProbeResponse } = openCustomEditor(
        "openai-responses",
        "https://test.invalid/v1",
    );
    const chunks = ["Hello", " ", "world"];
    const responses = chunks
        .map(
            (delta) =>
                `data: ${JSON.stringify({ type: "response.output_text.delta", delta })}\n\n`,
        )
        .join("");
    const chat = chunks
        .map(
            (content) =>
                `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`,
        )
        .join("");
    const completed = 'data: {"type":"response.completed","response":{}}\n\n';
    const done =
        'data: {"type":"response.output_text.done","text":"Hello world"}\n\n';
    const stop =
        'data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
    for (const stream of [
        responses + completed,
        "\uFEFF" + responses + "event: ping\ndata:\n\n" + completed,
        responses + done + completed,
        chat + stop,
    ])
        assert.equal(readProbeResponse(stream)?.output_text, "Hello world");
    assert.equal(
        readProbeResponse(done + completed)?.output_text,
        "Hello world",
    );
    const secondPart =
        'data: {"type":"response.output_text.done","content_index":1,"text":"!"}\n\n';
    assert.equal(
        readProbeResponse(responses + done + secondPart + completed)
            ?.output_text,
        "Hello world!",
    );
});

test("only named SSE heartbeats may carry plain text between model deltas", () => {
    const { readProbeResponse } = openCustomEditor(
        "openai-responses",
        "https://test.invalid/v1",
    );
    const read = (frame: string) =>
        readProbeResponse(
            'data: {"type":"response.output_text.delta","delta":"Hello "}\n\n' +
                frame +
                '\n\ndata: {"type":"response.output_text.delta","delta":"world"}\n\n' +
                'data: {"type":"response.completed"}\n\n',
        );
    for (const frame of [
        "data: pong",
        "event: response.output_text.delta\ndata: pong",
        "event: error\ndata: pong",
    ])
        assert.equal(read(frame), null, frame);
    for (const name of ["ping", "heartbeat"])
        assert.equal(
            read(`event: ${name}\ndata: pong`)?.output_text,
            "Hello world",
            name,
        );
});

test("a named SSE failure overrides partial text even with empty data and a later DONE", async () => {
    const { control, http } = openCustomEditor(
        "openai-responses",
        "https://test.invalid/v1",
    );
    control("model")!.value = "demo-v1";
    const partial =
        'data: {"type":"response.output_text.delta","delta":"OK"}\n\n';
    for (const frame of [
        "event: error\ndata:",
        "event: response.failed\ndata:  ",
        "event: response.incomplete\ndata",
        "event: response.cancelled\ndata:",
        "event: error\ndata: [DONE]",
        "event: error\ndata: private-provider-message",
    ]) {
        http.request = async () => ({
            status: 200,
            response: partial + frame + "\n\ndata: [DONE]\n\n",
        });
        await control("probe-model")!.emit("click");
        const result = control("probe-result")!;
        assert.equal(result.attributes.get("data-state"), "error", frame);
        assert.doesNotMatch(result.textContent, /private-provider-message/);
    }
});

test("partial, empty and failed streams never pass and provider errors stay private", async () => {
    const { control, http } = openCustomEditor(
        "openai-responses",
        "https://test.invalid/v1",
    );
    control("model")!.value = "demo-v1";
    const partial =
        'data: {"type":"response.output_text.delta","delta":"OK"}\n\n';
    for (const [stream, expected] of [
        [partial, /no valid reply/i],
        [partial + 'data: {"type":"response.completed"}\n', /no valid reply/i],
        [
            partial +
                'data: {"type":"response.completed","response":{"status":"incomplete"}}\n\n',
            /no valid reply/i,
        ],
        [
            partial +
                'data: {"type":"response.output_text.done","text":"OK"}\n\n',
            /no valid reply/i,
        ],
        [
            'data: {"choices":[{"delta":{"content":"partial"},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n',
            /no valid reply/i,
        ],
        [
            partial + "event: response.failed\ndata: {}\n\ndata: [DONE]\n\n",
            /no valid reply/i,
        ],
        [
            ': ping\n\ndata: {"type":"response.completed","response":{"output":[]}}\n\n',
            /no valid reply/i,
        ],
        [
            partial +
                'data: {"type":"response.incomplete"}\n\ndata: [DONE]\n\n',
            /no valid reply/i,
        ],
        [
            partial +
                'data: {"type":"response.failed","response":{"error":{"code":"insufficient_quota","message":"private-provider-message"}}}\n\n',
            /quota/i,
        ],
        [
            partial +
                'event: error\ndata: {"type":"error","code":"rate_limit_exceeded","message":"private-provider-message"}\n\n',
            /rate limit/i,
        ],
        [
            partial +
                'event: error\ndata: {"type":"rate_limit_exceeded"}\n\ndata: [DONE]\n\n',
            /rate limit/i,
        ],
    ] as const) {
        http.request = async (method, url, { responseType }) => ({
            status: 200,
            response: responseType === "json" ? null : stream,
            getResponseHeader: () => "text/event-stream",
        });
        await control("probe-model")!.emit("click");
        const result = control("probe-result")!;
        assert.equal(result.attributes.get("data-state"), "error");
        assert.match(result.textContent, expected);
        assert.doesNotMatch(
            result.textContent,
            /private-provider-message|test-only/,
        );
    }
});

test("model probes retain JSON provider errors when reading raw response bodies", async () => {
    const { control, http } = openCustomEditor(
        "openai-compatible",
        "https://test.invalid/v1",
    );
    control("model")!.value = "demo-v1";
    http.request = async () => ({
        status: 429,
        response:
            '{"error":{"code":"insufficient_quota","message":"private-provider-message"}}',
        getResponseHeader: () => "application/json",
    });
    await control("probe-model")!.emit("click");
    const result = control("probe-result")!;
    assert.match(result.textContent, /quota/i);
    assert.doesNotMatch(
        result.textContent,
        /private-provider-message|test-only/,
    );
});

test("credential visibility is opt-in and can be turned off again", () => {
    const { control } = openCustomEditor(
        "openai-compatible",
        "https://test.invalid/v1",
    );
    const input = control("apiKey")!;
    assert.match(editor, /id="apiKey"[^>]*type="password"/);
    input.type = "password";
    control("reveal-key")!.emit("click");
    assert.equal(input.type, "text");
    control("reveal-key")!.emit("click");
    assert.equal(input.type, "password");
    assert.equal(input.value, "test-only");
});

test("provider probes distinguish quota, model, HTML and rate errors without rendering private response text", async () => {
    const { control, http } = openCustomEditor(
        "openai-compatible",
        "https://test.invalid/v1",
    );
    for (const [status, code, expected] of [
        [429, "insufficient_quota", /balance|quota.*exhausted/i],
        [429, "rate_limit_exceeded", /rate limit/i],
        [404, "model_not_found", /model.*not found/i],
        [200, "html", /web page/i],
    ] as const) {
        http.request = async () => ({
            status,
            response:
                code === "html"
                    ? null
                    : { error: { code, message: "private-provider-message" } },
            getResponseHeader: () =>
                code === "html" ? "text/html" : "application/json",
        });
        await control("probe-api")!.emit("click");
        const result = control("probe-result")!;
        assert.equal(result.attributes.get("data-state"), "error");
        assert.match(result.textContent, expected);
        assert.doesNotMatch(
            result.textContent,
            /private-provider-message|test-only/,
        );
    }
});

test("the Ollama connection check identifies an uninstalled model without generating tokens", async () => {
    const { control, requests, http } = openCustomEditor(
        "openai-compatible",
        "http://localhost:11434",
    );
    http.request = async (method, url, { headers }) => {
        requests.push({ method, url, headers: { ...headers } });
        return { status: 200, response: { models: [{ name: "other:7b" }] } };
    };
    control("service")!.value = "ollama";
    control("model")!.value = "demo:7b";
    await control("probe-api")!.emit("click");
    assert.match(control("probe-result")!.textContent, /ollama pull demo:7b/);
    assert.deepEqual(requests, [
        {
            method: "GET",
            url: "http://localhost:11434/api/tags",
            headers: { Authorization: "Bearer test-only" },
        },
    ]);
});

test("DeepL checks account usage without requesting a translation", async () => {
    const { control, http } = openCustomEditor(
        "openai-compatible",
        "https://api-free.deepl.com",
    );
    control("service")!.value = "deepl";
    const urls: string[] = [];
    http.request = async (method, url, options) => {
        urls.push(url);
        assert.equal(method, "GET");
        assert.deepEqual(
            { ...options.headers },
            { Authorization: "DeepL-Auth-Key test-only" },
        );
        return {
            status: 200,
            response: { character_count: 4, character_limit: 1000 },
        };
    };
    await control("probe-api")!.emit("click");
    assert.deepEqual(urls, ["https://api-free.deepl.com/v2/usage"]);
    assert.equal(control("probe-result")!.attributes.get("data-state"), "good");
});

test("a full chat endpoint remains usable and the connection result suggests a base URL", async () => {
    const full = "https://gateway.test/prefix/v1/chat/completions";
    const { control, requests } = openCustomEditor("openai-compatible", full);
    await control("probe-api")!.emit("click");
    assert.match(control("probe-result")!.textContent, /chat\/completions/);
    assert.equal(control("probe-result")!.attributes.get("data-state"), "good");
    assert.equal(control("apiUrl")!.value, full);
    assert.equal(
        (requests[0] as { url: string }).url,
        "https://gateway.test/prefix/v1/models",
    );
});

test("a DeepSeek model probe starts with thinking disabled", async () => {
    const { control, requests } = openCustomEditor(
        "openai-compatible",
        "https://api.deepseek.com/v1",
    );
    control("service")!.value = "deepseek";
    control("model")!.value = "deepseek-v4-flash";
    await control("probe-model")!.emit("click");
    const first = (requests[0] as { body: Record<string, unknown> }).body;
    assert.deepEqual(first.thinking, { type: "disabled" });
    assert.equal(first.reasoning_effort, undefined);
    assert.equal(control("probe-result")!.attributes.get("data-state"), "good");
});

test("Responses uses OpenAI's default URL but requires an explicit gateway for OpenAI-Liked", async () => {
    for (const service of ["openai", "openailiked"]) {
        const { control, requests, save, alerts } = openCustomEditor(
            "openai-responses",
            "",
            {},
            service,
        );
        control("model")!.value = "test-model";
        control("apiUrl")!.value = "";
        await control("probe-model")!.emit("click");
        if (service === "openai") {
            assert.equal(
                (requests[0] as any).url,
                "https://api.openai.com/v1/responses",
            );
            assert.equal(save().apiUrl, "https://api.openai.com/v1");
        } else {
            assert.equal(requests.length, 0);
            assert.equal(save(), undefined);
            assert.equal(alerts.length, 1);
        }
    }
});
