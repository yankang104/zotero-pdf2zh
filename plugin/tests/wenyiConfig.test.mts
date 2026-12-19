import * as serverErrors from "../src/modules/pdf2zhServerErrors.ts";
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { tableModeFromPref } from "../src/modules/pdf2zhTableMode.ts";
import * as attachmentUtils from "../src/modules/pdf2zhAttachmentUtils.ts";
import { inspect } from "node:util";
import vm from "node:vm";
import ts from "typescript";
import {
    translationConfig,
    wenyiModelOptions,
} from "../src/modules/wenyiConfig.ts";
import type { ServerConfig } from "../src/modules/pdf2zhTypes.ts";

test("Wenyi keeps the requested mono output while scoping engine-specific options", () => {
    const preferences = {
        engine: "wenyi",
        service: "google",
        next_service: "openai",
        targetLang: "zh-CN",
        dual: "false",
        mono: "true",
        noDual: "true",
        noMono: "false",
        skipLastPages: "3",
        ocr: "true",
        autoOcr: "true",
        onlyIncludeTranslatedPage: "true",
        translateTableText: "true",
        tableMode: "fixed",
        ignoreCache: "true",
    } as ServerConfig;
    const before = structuredClone(preferences);
    const actual = translationConfig(preferences);
    assert.equal(actual.service, "deepseek");
    assert.equal(actual.mono, "true");
    assert.equal(actual.dual, "false");
    assert.equal(actual.noDual, "true");
    assert.equal(actual.noMono, "false");
    assert.equal(actual.skipLastPages, "0");
    assert.equal(actual.ocr, "false");
    assert.equal(actual.autoOcr, "false");
    assert.equal(actual.onlyIncludeTranslatedPage, "false");
    assert.equal(actual.translateTableText, "false");
    assert.equal(actual.tableMode, "");
    assert.equal(actual.ignoreCache, "false");
    assert.equal(actual.targetLang, "zh-CN");
    assert.deepEqual(preferences, before);
});

test("Wenyi keeps the requested bilingual output and its saved page order", () => {
    for (const order of ["target_first", "source_first"]) {
        const prefs: Record<string, string> = {
            "wenyi.annotation_alignment": "true",
            "wenyi.mono": "true",
            "wenyi.bilingual": "false",
            "wenyi.bilingual_order": order,
        };
        const before = { ...prefs };
        const actual = translationConfig(
            {
                engine: "wenyi",
                mono: "false",
                dual: "true",
                noMono: "true",
                noDual: "false",
            } as ServerConfig,
            (key) => prefs[key],
        );
        assert.equal(actual.wenyi!.pipeline!.annotation_alignment, true);
        assert.deepEqual(actual.wenyi!.output, { bilingual_order: order });
        assert.equal(actual.mono, "false");
        assert.equal(actual.dual, "true");
        assert.equal(actual.noMono, "true");
        assert.equal(actual.noDual, "false");
        assert.deepEqual(prefs, before);
    }
});

test("legacy engines keep their configuration without reading Wenyi preferences", () => {
    for (const engine of ["pdf2zh", "pdf2zh_next"]) {
        const settings = { engine } as ServerConfig;
        assert.equal(
            translationConfig(settings, () => {
                throw new Error("Legacy engines must not read Wenyi settings");
            }),
            settings,
        );
    }
});

test("Wenyi sends typed workflow options, preserving false and ignoring retired preferences", () => {
    const prefs: Record<string, string> = {
        "wenyi.book_understanding": "false",
        "wenyi.polish": "false",
        "wenyi.review": "true",
        "wenyi.thinking": "false",
        "wenyi.reasoning_effort": "max",
        "wenyi.max_concurrency": "6",
    };
    const actual = translationConfig(
        { engine: "wenyi" } as ServerConfig,
        (key) => prefs[key],
    );
    assert.deepEqual(actual.wenyi, {
        prompt_genre: "academic",
        pipeline: {
            book_understanding: false,
            translation_mode: "standard",
            polish: false,
            review: true,
            annotation_alignment: false,
        },
        output: { bilingual_order: "target_first" },
    });
});

test("three-draft precision requires polishing without replacing the saved choice", () => {
    const prefs: Record<string, string> = {
        "wenyi.translation_mode": "three_draft_synthesis",
        "wenyi.polish": "false",
    };
    const read = (key: string) => prefs[key];
    assert.deepEqual(
        translationConfig({ engine: "wenyi" } as ServerConfig, read).wenyi!
            .pipeline,
        {
            book_understanding: false,
            translation_mode: "three_draft_synthesis",
            polish: true,
            review: false,
            annotation_alignment: false,
        },
    );
    assert.equal(prefs["wenyi.polish"], "false");
    prefs["wenyi.translation_mode"] = "standard";
    const standard = translationConfig(
        { engine: "wenyi" } as ServerConfig,
        read,
    ).wenyi!.pipeline!;
    assert.equal(standard.translation_mode, "standard");
    assert.equal(standard.polish, false);
});

test("new and legacy empty preferences default to academic with optional workflow stages disabled", () => {
    for (const value of [undefined, ""]) {
        const actual = translationConfig(
            { engine: "wenyi" } as ServerConfig,
            () => value,
        );
        assert.deepEqual(actual.wenyi, {
            prompt_genre: "academic",
            pipeline: {
                book_understanding: false,
                translation_mode: "standard",
                polish: false,
                review: false,
                annotation_alignment: false,
            },
            output: { bilingual_order: "target_first" },
        });
    }
});

test("Wenyi sends the selected CLI prompt genre without changing stored preferences", () => {
    for (const genre of ["academic", "literary"]) {
        const prefs = { "wenyi.prompt_genre": genre };
        const actual = translationConfig(
            { engine: "wenyi" } as ServerConfig,
            (key) => prefs[key as keyof typeof prefs],
        );
        assert.equal(actual.wenyi!.prompt_genre, genre);
        assert.deepEqual(prefs, { "wenyi.prompt_genre": genre });
    }
    for (const genre of ["neutral", "Academic", "../academic", true, null]) {
        assert.throws(
            () =>
                translationConfig({ engine: "wenyi" } as ServerConfig, (key) =>
                    key === "wenyi.prompt_genre" ? genre : undefined,
                ),
            /prompt_genre/,
        );
    }
});

test("invalid Wenyi workflow settings are not silently coerced", () => {
    for (const [key, value] of [
        ["wenyi.polish", "sometimes"],
        ["wenyi.translation_mode", "true"],
        ["wenyi.translation_mode", "best_of_five"],
        ["wenyi.annotation_alignment", "enabled"],
        ["wenyi.bilingual_order", "top"],
    ]) {
        assert.throws(() =>
            translationConfig({ engine: "wenyi" } as ServerConfig, (name) =>
                name === key ? value : "",
            ),
        );
    }
});

test("Wenyi maps only the shared DeepSeek thinking controls without mutation", () => {
    for (const mode of ["disabled", "enabled"]) {
        for (const effort of ["high", "max"]) {
            const extra = {
                deepseek_thinking_mode: mode,
                deepseek_reasoning_effort: effort,
                api_key: "ignored-key",
                base_url: "http://untrusted.invalid",
                deepseek_enable_json_mode: true,
                thinking: mode !== "enabled",
            };
            const before = structuredClone(extra);
            assert.deepEqual(wenyiModelOptions(extra), {
                thinking: mode === "enabled",
                reasoning_effort: effort,
            });
            assert.deepEqual(extra, before);
        }
    }
});

test("empty shared thinking controls explicitly disable thinking", () => {
    for (const extra of [
        undefined,
        null,
        {},
        { deepseek_thinking_mode: "", deepseek_reasoning_effort: "" },
    ]) {
        assert.deepEqual(wenyiModelOptions(extra), {
            thinking: false,
            reasoning_effort: "high",
        });
    }
});

test("invalid shared thinking controls fail instead of silently changing model behavior", () => {
    for (const extra of [
        "invalid",
        [],
        { deepseek_thinking_mode: true },
        { deepseek_thinking_mode: "true" },
        { deepseek_thinking_mode: "auto" },
        { deepseek_reasoning_effort: "extreme" },
    ]) {
        assert.throws(() => wenyiModelOptions(extra));
    }
});

test("Wenyi sends only the active DeepSeek key and never logs it", async () => {
    let body: any;
    let fetchCount = 0;
    const logs: string[] = [];
    const context = vm.createContext({
        addon: { data: { llmApis: { map: new Map(), cachedKeys: [] } } },
        ztoolkit: {
            log: (...args: unknown[]) =>
                logs.push(inspect(args, { depth: null })),
        },
        fetch: async (_url: string, request: any) => {
            fetchCount++;
            body = JSON.parse(request.body);
            return {
                ok: true,
                status: 200,
                text: async () =>
                    JSON.stringify({
                        status: "success",
                        fileList: ["mono.pdf"],
                    }),
            };
        },
    });
    const preferences: Record<string, string> = {
        engine: "wenyi",
        new_serverip: "http://127.0.0.1:8890",
        "wenyi.translation_mode": "three_draft_synthesis",
        "wenyi.polish": "false",
        "wenyi.thinking": "false",
        "wenyi.max_concurrency": "6",
        "wenyi.prompt_genre": "literary",
        "wenyi.bilingual": "false",
        "wenyi.bilingual_order": "source_first",
        "wenyi.annotation_alignment": "true",
    };
    const imports: Record<string, any> = {
        "./pdf2zhServerErrors": serverErrors,
        "../../package.json": { version: "test" },
        "../utils/prefs": { getPref: (key: string) => preferences[key] },
        "./pdf2zhTableMode": { tableModeFromPref },
        "./pdf2zhAttachmentUtils": attachmentUtils,
        "../utils/locale": { getString: (key: string) => key },
        "./wenyiConfig": { translationConfig, wenyiModelOptions },
        "../modules/pdf2zhAttachmentUtils": attachmentUtils,
    };
    for (const name of [
        "pdf2zhTypes",
        "llmApiUrl",
        "pdf2zhFailover",
        "llmApiManager",
        "llmApiPreferences",
        "pdf2zhDeepSeekFlash",
        "pdf2zhRequest",
        "pdf2zhTaskClient",
        "pdf2zhFileProcessor",
        "pdf2zhAttachmentImport",
        "pdf2zhHelper",
    ]) {
        const source = fs.readFileSync(
            new URL(`../src/modules/${name}.ts`, import.meta.url),
            "utf8",
        );
        const js = ts.transpileModule(source, {
            compilerOptions: {
                module: ts.ModuleKind.CommonJS,
                target: ts.ScriptTarget.ES2022,
            },
        }).outputText;
        const exports = {};
        vm.runInContext(`(function(require, exports) {${js}\n})`, context)(
            (name: string) => imports[name] ?? {},
            exports,
        );
        imports[`./${name}`] = exports;
    }
    const helper = imports["./pdf2zhHelper"].PDF2zhHelperFactory;
    preferences.llmApis = JSON.stringify([
        {
            key: "active-deepseek",
            activate: true,
            service: "deepseek",
            apiKey: " fake-plugin-key ",
            rpm: 12,
            model: "ignored-model",
            apiUrl: "http://untrusted.invalid",
            extraData: {
                api_key: "ignored-key",
                deepseek_thinking_mode: "enabled",
                deepseek_reasoning_effort: "max",
                deepseek_enable_json_mode: true,
            },
        },
    ]);
    const config = helper.getServerConfig("dual");
    const send = () =>
        helper.sendRequest(
            { fileName: "paper.pdf", base64: "offline-fixture" },
            config,
            "translate",
        );
    const result = await send();
    assert.equal(result.status, "success");
    assert.equal(body.engine, "wenyi");
    assert.equal(body.asyncJob, true);
    assert.equal(body.mono, "false");
    assert.equal(body.dual, "true");
    assert.equal(body.noDual, "false");
    assert.deepEqual(body.wenyi, {
        prompt_genre: "literary",
        pipeline: {
            book_understanding: false,
            translation_mode: "three_draft_synthesis",
            polish: true,
            review: false,
            annotation_alignment: true,
        },
        output: { bilingual_order: "source_first" },
        model: { thinking: true, reasoning_effort: "max" },
    });
    assert.deepEqual(body.llm_api, {
        service: "deepseek",
        apiKey: "fake-plugin-key",
    });
    const attachments: any[] = [];
    helper.attachmentImporter.fetchAndAttachPDF = async (params: any) => {
        attachments.push(params);
    };
    preferences["mono-open"] = "false";
    preferences["dual-open"] = "true";
    await helper.attachmentImporter.importTranslatedAttachments(
        {
            fileName: "paper.pdf",
            item: { id: 1 },
            config,
            endpoint: "translate",
        },
        {
            status: "success",
            fileList: ["paper.zh.mono.pdf", "paper.zh.dual.pdf"],
            filePaths: ["/test/mono.pdf", "/test/dual.pdf"],
        },
    );
    assert.deepEqual(
        attachments.map(({ type, options, localPath }) => [
            type,
            options.openAfterProcess,
            localPath,
        ]),
        [["dual", true, "/test/dual.pdf"]],
    );
    assert.doesNotMatch(logs.join("\n"), /fake-plugin-key|ignored-key/);
    const active = JSON.parse(preferences.llmApis);
    active[0].extraData.deepseek_thinking_mode = "disabled";
    preferences.llmApis = JSON.stringify(active);
    await send();
    assert.deepEqual(body.wenyi.model, {
        thinking: false,
        reasoning_effort: "max",
    });
    assert.equal(Object.hasOwn(config.wenyi, "model"), false);
    for (const extraData of [
        { deepseek_thinking_mode: "auto" },
        { deepseek_reasoning_effort: "extreme" },
    ]) {
        preferences.llmApis = JSON.stringify([{ ...active[0], extraData }]);
        await assert.rejects(
            send(),
            /DeepSeek (thinking mode|reasoning effort)/,
        );
    }
    for (const invalid of [
        null,
        {},
        { service: "deepseek", apiKey: "" },
        { service: "deepseek", apiKey: "  " },
        { service: "openai", apiKey: "wrong-provider" },
        {
            service: "deepseek",
            apiKey: "inactive-plugin-key",
            activate: false,
        },
    ]) {
        preferences.llmApis = JSON.stringify(
            invalid ? [{ key: "test-config", activate: true, ...invalid }] : [],
        );
        await assert.rejects(send(), /operation-error-wenyi-key-required/);
    }
    for (const invalid of [
        "",
        '{"apiKey":"malformed-plugin-key"',
        JSON.stringify([
            {
                key: "partial-config",
                activate: true,
                service: "deepseek",
                apiKey: "partial-plugin-key",
            },
            null,
        ]),
    ]) {
        preferences.llmApis = JSON.stringify([
            {
                key: "previous-config",
                activate: true,
                service: "deepseek",
                apiKey: "previous-plugin-key",
            },
        ]);
        assert.equal(
            imports["./llmApiPreferences"].getActiveProvider("deepseek").apiKey,
            "previous-plugin-key",
        );
        preferences.llmApis = invalid;
        await assert.rejects(send(), /operation-error-wenyi-key-required/);
    }
    assert.doesNotMatch(
        logs.join("\n"),
        /fake-plugin-key|inactive-plugin-key|malformed-plugin-key|previous-plugin-key|partial-plugin-key|ignored-key/,
    );
    assert.equal(fetchCount, 2);
});

test("upgrades the persisted Wenyi pipeline name on read", () => {
    const config = translationConfig(
        { engine: "wenyi" } as ServerConfig,
        (key) =>
            key === "wenyi.translation_mode" ? "best_of_three" : undefined,
    );
    assert.equal(
        config.wenyi?.pipeline?.translation_mode,
        "three_draft_synthesis",
    );
    assert.equal(config.wenyi?.pipeline?.polish, true);
});
