import assert from "node:assert/strict";
import test from "node:test";

// classifyErrorFromText 读取全局 Zotero.locale；测试环境注入 zh-CN。
(globalThis as Record<string, unknown>).Zotero = { locale: "zh-CN" };

const { classifyErrorFromText, presentableError } = await import(
    "../src/modules/errorCatalog.ts"
);

test("scanned PDF errors classify with actionable hint", () => {
    for (const text of [
        "ERROR:babeldoc:This document contains no graphs",
        "scanned pdf detected",
    ]) {
        const r = classifyErrorFromText(text);
        assert.equal(r.errorCode, "PDF_UNREADABLE_TEXT");
        assert.ok(r.userMessage.includes("无法提取"));
        assert.ok(r.hint.includes("OCR"));
    }
});

test("CID chars error classifies (#363-style real log)", () => {
    const r = classifyErrorFromText(
        "Babeldoc translation error: The document contains too many CID chars.",
    );
    assert.equal(r.errorCode, "PDF_UNREADABLE_TEXT");
});

test("known API authentication and unknown balances are distinct", () => {
    // 只有明确的服务端鉴权错误才给出针对性的解读。
    assert.equal(
        classifyErrorFromText("Error code 401 - Incorrect API key provided")
            .errorCode,
        "API_AUTH_FAILED",
    );
    assert.equal(
        classifyErrorFromText("Balance is insufficient for the request")
            .errorCode,
        "UNKNOWN_ERROR",
    );
});

test("provider windows are localized without exposing the command or response", () => {
    const globals = globalThis as Record<string, unknown>;
    const original = globals.Zotero;
    try {
        for (const [locale, minute, seconds] of [
            ["zh-CN", /每分钟最多 12 次请求/, /每 15 秒最多 1 次请求/],
            ["en-US", /12 requests per minute\b/, /1 request per 15 seconds/],
        ] as const) {
            globals.Zotero = { locale };
            for (const [rateLimit, expected] of [
                [{ requests: 12, window: 1, unit: "minute" }, minute],
                [{ requests: 1, window: 15, unit: "second" }, seconds],
            ] as const) {
                const out = presentableError(
                    "CalledProcessError: private-command",
                    {
                        errorCode: "API_RATE_LIMIT",
                        userMessage: "private-body",
                        hint: "sk-test-secret",
                        rateLimit,
                    },
                );
                assert.match(out, /HTTP 429/);
                assert.match(out, expected);
                assert.doesNotMatch(
                    out,
                    /private-|sk-test-secret|CalledProcessError/,
                );
            }
        }
    } finally {
        globals.Zotero = original;
    }
});

test("legacy 429 text supplies only explicit windows and never exposes the body", () => {
    const raw =
        "Error code: 429 - You have reached the request limit: maximum 12 requests in 1 minutes private-body";
    for (const data of [undefined, { errorCode: "API_RATE_LIMIT" }]) {
        const out = presentableError(raw, data);
        assert.match(out, /每分钟最多 12 次请求/);
        assert.doesNotMatch(out, /private-body/);
    }
    const quota = presentableError("HTTP 429: insufficient_quota private-body");
    assert.match(quota, /余额不足/);
    assert.doesNotMatch(quota, /private-body|QPS/);
    const retry = presentableError(`${raw}\nHTTP 429: retry after 35 seconds`);
    assert.match(retry, /HTTP 429/);
    assert.doesNotMatch(retry, /12|35|private-body/);
});

test("generic throttle and invalid metadata never invent a limit or display untrusted fields", () => {
    for (const rateLimit of [
        undefined,
        { requests: "12 private-body", window: 1, unit: "minute" },
        { requests: 12, window: 0, unit: "minute" },
        { requests: 12, window: 1, unit: "private-body" },
        { requests: 12.5, window: 1, unit: "minute" },
    ]) {
        const out = presentableError(
            "HTTP 429: retry after 35 seconds private-body",
            {
                errorCode: "API_RATE_LIMIT",
                rateLimit,
                errorFingerprint: "private-body",
            },
        );
        assert.match(out, /HTTP 429/);
        assert.doesNotMatch(out, /12|35|private-body/);
    }
});

test("already-friendly server message passes through unchanged", () => {
    const friendly =
        "检测到扫描版 PDF：页面是图片，没有可提取的文字层，无法翻译。";
    // Server 新版已分类的中文消息本身不含英文关键词, 不应被二次加工。
    const r = classifyErrorFromText(friendly);
    assert.equal(r.userMessage, friendly);
});

test("presentableError prefers server userMessage/hint", () => {
    const out = presentableError("raw engine error", {
        userMessage: "扫描版 PDF。",
        hint: "请先 OCR。",
    });
    assert.equal(
        out,
        "扫描版 PDF。\n\n请先 OCR。\n\n原始错误：raw engine error",
    );
});

test("presentableError falls back to local classification", () => {
    const out = presentableError("The document contains no graphs");
    assert.ok(out.includes("无法提取"));
    assert.ok(out.includes("OCR"));
});

test("an older Server's wrapped HTTP 502 overload gets a cache-aware hint", () => {
    const raw =
        "翻译结果不完整。缺少文件：paper.no_watermark.zh-CN.mono.pdf。\n" +
        "progress_monitor handle translate_error: Error code: 502 - Our servers\n" +
        "                             are currently overloaded. Please try again later.";
    assert.equal(
        classifyErrorFromText(raw).errorCode,
        "API_PROVIDER_OVERLOADED",
    );
    const out = presentableError(raw);
    assert.match(out, /^模型服务商暂时过载（HTTP 502）/);
    assert.match(out, /「跳过翻译缓存」关闭/);
    assert.ok(out.endsWith(raw));
});

test("wrapped upstream 502 is actionable without exposing the engine tail", () => {
    const raw =
        "翻译结果不完整。缺少文件：paper.pdf。\n[引擎错误]\n" +
        "Error details: Error code: 502 - Upstream request\n failed private-body";
    assert.equal(classifyErrorFromText(raw).errorCode, "API_UPSTREAM_FAILED");
    const out = presentableError(raw, { errorFingerprint: "fdcb33f2" });
    assert.match(out, /上游.*502/);
    assert.match(out, /跳过翻译缓存/);
    assert.doesNotMatch(out, /过载|缺少文件|private-body/);
    const globals = globalThis as Record<string, unknown>;
    const original = globals.Zotero;
    globals.Zotero = { locale: "en-US" };
    try {
        const en = presentableError("private-body", {
            errorCode: "API_UPSTREAM_FAILED",
        });
        assert.match(en, /upstream.*502/i);
        assert.doesNotMatch(en, /private-body/);
    } finally {
        globals.Zotero = original;
    }
});

test("gateway failures show the terminal status and hide commands in both languages", () => {
    const retry = "HTTP 503 Service Unavailable. Retrying in 1.2 seconds.\n";
    const raw =
        retry +
        "ERROR:pdf2zh_next.high_level:Error details: Error code: 504 -\n" +
        "连接上游时多次失败或超时，本次自动重试已停止。private-body";
    assert.equal(classifyErrorFromText(raw).errorCode, "API_GATEWAY_TIMEOUT");
    assert.equal(classifyErrorFromText(retry).errorCode, "UNKNOWN_ERROR");
    assert.equal(
        classifyErrorFromText("Error code: 503 - no_available_account")
            .errorCode,
        "API_SERVICE_UNAVAILABLE",
    );
    const out = presentableError(raw, { errorFingerprint: "e79c1aa8" });
    assert.match(out, /网关.*504/);
    assert.match(out, /跳过翻译缓存/);
    assert.doesNotMatch(out, /503|e79c1aa8|private-body/);
    const globals = globalThis as Record<string, unknown>;
    const original = globals.Zotero;
    globals.Zotero = { locale: "en-US" };
    try {
        for (const [errorCode, expected] of [
            ["API_GATEWAY_TIMEOUT", /gateway.*504/i],
            ["API_SERVICE_UNAVAILABLE", /unavailable.*503/i],
        ] as const) {
            const en = presentableError("CalledProcessError: private-command", {
                errorCode,
                userMessage: "private-body",
            });
            assert.match(en, expected);
            assert.doesNotMatch(en, /private-|CalledProcessError/);
        }
    } finally {
        globals.Zotero = original;
    }
});

test("unknown errors keep original text", () => {
    for (const raw of [
        "some brand new failure",
        "paper-504.pdf exited with status 1",
        "503 references and 504 figures",
        "HTTP 502 Bad Gateway",
        "Upstream request failed",
        "Error code: 400 - Upstream request failed",
        "Our servers are currently overloaded. Please try again later.",
    ]) {
        assert.equal(presentableError(raw), raw);
    }
});

test("known BitStream and provider errors get specific codes", () => {
    const bitstring =
        "ImportError: cannot import name 'BitStream' from 'bitstring'";
    const limited = "Error: status code 429 - Too Many Requests";
    const unauthorized = "AuthenticationError: invalid_api_key";
    const unknown = "Unrelated failed operation";

    function codeOf(value: string) {
        return classifyErrorFromText(value).errorCode;
    }

    assert.equal(codeOf(bitstring), "BITSTRING_INCOMPATIBLE");
    assert.equal(codeOf(limited), "API_RATE_LIMIT");
    assert.equal(codeOf(unauthorized), "API_AUTH_FAILED");
    assert.equal(codeOf(unknown), "UNKNOWN_ERROR");
});

test("legacy Tencent SDK import failure is explained without guessing", () => {
    const log =
        "ImportError: cannot import name 'TextTranslateRequest' from 'tencentcloud.tmt.v20180321.models'";
    assert.equal(
        classifyErrorFromText(log).errorCode,
        "LEGACY_TENCENT_SDK_INCOMPATIBLE",
    );
    assert.equal(
        classifyErrorFromText("ImportError: some unrelated module").errorCode,
        "UNKNOWN_ERROR",
    );
});

test("known Server errors render once in the Zotero language and keep the raw detail", () => {
    const globals = globalThis as Record<string, unknown>;
    const original = globals.Zotero;
    globals.Zotero = { locale: "en-US" };
    try {
        const raw = "AuthenticationError: invalid_api_key";
        const out = presentableError(raw, {
            errorCode: "API_AUTH_FAILED",
            userMessage: "模型服务商拒绝了 API 认证。",
            hint: "在翻译服务配置中检查密钥。",
        });
        assert.equal(out.split("\n\n").length, 3);
        assert.match(out, /^The model provider rejected API authentication/);
        assert.match(
            out,
            /Technical details: AuthenticationError: invalid_api_key$/,
        );
        assert.doesNotMatch(out, /模型服务商/);
    } finally {
        globals.Zotero = original;
    }
});

test("the Server overload code shows localized English even without engine details", () => {
    const globals = globalThis as Record<string, unknown>;
    const original = globals.Zotero;
    globals.Zotero = { locale: "en-US" };
    try {
        const out = presentableError("Missing output file paper.mono.pdf", {
            errorCode: "API_PROVIDER_OVERLOADED",
            userMessage: "模型服务商暂时过载（HTTP 502），翻译未完成。",
            hint: "请稍后重新翻译。",
        });
        assert.match(
            out,
            /^The model provider is temporarily overloaded \(HTTP 502\)/,
        );
        assert.match(out, /Skip translation cache.*reuse cached translations/);
        assert.match(
            out,
            /Technical details: Missing output file paper\.mono\.pdf$/,
        );
    } finally {
        globals.Zotero = original;
    }
});

test("coverage failures use the Server code and original pages in the Zotero language", () => {
    const globals = globalThis as Record<string, unknown>;
    const original = globals.Zotero;
    try {
        for (const [locale, noContent, untranslated] of [
            ["zh-CN", /所选页面没有可翻译正文/, /3 段.*第 2、5 页/],
            ["en-US", /no translatable text/i, /3 paragraphs.*pages 2, 5/],
        ] as const) {
            globals.Zotero = { locale };
            const error = presentableError("HTTP 429", {
                errorCode: "NO_TRANSLATED_TEXT",
                quality: {
                    outcome: "untranslated",
                    translated: 0,
                    unresolved: 3,
                    pages: [2, 5],
                },
            });
            assert.match(error, untranslated);
            assert.doesNotMatch(error, /429|QPS/);
            assert.match(
                presentableError("HTTP 429", {
                    errorCode: "NO_TRANSLATABLE_CONTENT",
                }),
                noContent,
            );
        }
    } finally {
        globals.Zotero = original;
    }
});

test("expanded compound rules match real SDK exceptions without loose-keyword false positives", () => {
    const codeOf = (value: string) => classifyErrorFromText(value).errorCode;

    // 1. OpenAI 429 + insufficient_quota must classify as quota exceeded, not transient rate limit
    assert.equal(
        codeOf(
            "RateLimitError: Error code: 429 - {'error': {'code': 'insufficient_quota', 'message': 'You exceeded your current quota'}}",
        ),
        "API_QUOTA_EXCEEDED",
    );
    assert.equal(
        codeOf("HTTP status code: 402 Payment Required"),
        "API_QUOTA_EXCEEDED",
    );
    assert.equal(
        codeOf('{"code":"AccessDenied.Arrearage","message":"Account overdue"}'),
        "API_QUOTA_EXCEEDED",
    );

    // 2. Model not found matches explicit model errors, NEVER local file missing errors
    assert.equal(
        codeOf(
            "NotFoundError: Error code: 404 - {'error': {'code': 'model_not_found', 'message': 'The model `deepseek-v9` does not exist'}}",
        ),
        "API_MODEL_NOT_FOUND",
    );
    assert.equal(
        codeOf(
            "FileNotFoundError: [Errno 2] File /tmp/paper.pdf does not exist",
        ),
        "UNKNOWN_ERROR",
    );
    assert.equal(
        codeOf("404 page not found on local static asset"),
        "UNKNOWN_ERROR",
    );

    // 3. Invalid endpoint (HTML webpage returned instead of JSON API)
    assert.equal(
        codeOf(
            "JSONDecodeError: Expecting value: <!DOCTYPE html><html>openai proxy 404</html>",
        ),
        "API_ENDPOINT_INVALID",
    );

    // 4. Content filter, local Ollama offline, SSL/Proxy network failure
    assert.equal(
        codeOf(
            "BabelDOCException.ContentFilterError: content_filter triggered",
        ),
        "API_CONTENT_FILTERED",
    );
    assert.equal(
        codeOf("ConnectError: [Errno 61] Connection refused (ollama 11434)"),
        "LOCAL_SERVICE_UNREACHABLE",
    );
    assert.equal(
        codeOf(
            "ssl.SSLCertVerificationError: [SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed",
        ),
        "NETWORK_CONNECTION_FAILED",
    );

    // 5. PDF-specific & disk/file lock exceptions
    assert.equal(
        codeOf("InputFileGeneratedByBabelDOCError: generated by BabelDOC"),
        "PDF_ALREADY_TRANSLATED",
    );
    assert.equal(
        codeOf(
            "pypdf.errors.FileNotDecryptedError: File has not been decrypted",
        ),
        "PDF_ENCRYPTED_OR_CORRUPTED",
    );
    assert.equal(
        codeOf(
            "PermissionError: [WinError 32] 另一个程序正在使用此文件，进程无法访问。",
        ),
        "DISK_OR_FILE_LOCKED",
    );
});

test("unknown error attaches server errorFingerprint for closed-loop diagnostics", () => {
    const out = presentableError("SomeNovelEngineError: unexpected token", {
        errorFingerprint: "a1b2c3d4",
    });
    assert.ok(out.includes("#a1b2c3d4"));
    assert.ok(out.includes("SomeNovelEngineError: unexpected token"));
});

test("a broken translation report shows the protocol error without reclassifying the task", () => {
    assert.match(
        presentableError("HTTP 429", {
            errorCode: "TRANSLATION_REPORT_INVALID",
        }),
        /翻译报告/,
    );
});
