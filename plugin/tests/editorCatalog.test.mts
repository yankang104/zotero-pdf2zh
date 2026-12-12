import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";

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
                arguments: [{ data: { extraData: previous } }],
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
    const data = saveApiConfig("medium", {}, "openailiked", "openai-responses");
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
    value = "";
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
    getElementsByClassName() {
        return [];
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
    const handlers = new Map<string, () => void>();
    const context = vm.createContext({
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
            arguments: [
                {
                    data: {
                        service: "Fixture Gateway",
                        apiType,
                        apiUrl,
                        apiKey: "test-only",
                        extraData,
                    },
                },
            ],
        },
        URL,
        Zotero: {
            HTTP: {
                request: async (
                    method: string,
                    url: string,
                    { headers }: { headers: object },
                ) => {
                    requests.push({ method, url, headers: { ...headers } });
                    return {
                        status: 200,
                        response: { data: [{ id: "fixture-model" }] },
                    };
                },
            },
        },
    });
    vm.runInContext(`${source}\ninitializeForm();\nbindEvents();`, context);
    vm.runInContext(enhancements, context);
    handlers.get("DOMContentLoaded")!();
    return { control, requests };
}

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

test("Fetch Model List uses the selected API authentication and provider prefix", async () => {
    for (const [protocol, base, url, headers] of [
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
