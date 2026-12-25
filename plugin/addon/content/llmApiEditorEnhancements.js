/* eslint-disable no-restricted-globals */
/* global Zotero, DEFAULT_SERVICES, URL, bindInputSelectValue, currentData, document, window, findExtraFieldRow, getSupportedExtraFields, mergedServices, navigator, removeExtraFieldRow, selectedApiType, updateDeepSeekReasoningEffortState, updateModelOptions */

// Gateways can return an event stream even for a non-streaming model probe.
const readModelProbeResponse = (() => {
    function* streamEvents(raw) {
        let name = "";
        let data = [];
        const lines = raw.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
        // Only a blank line dispatches an SSE event. EOF can cut a frame short.
        lines.pop();
        for (const line of lines) {
            if (!line) {
                if (data.length) yield { name, data: data.join("\n") };
                name = "";
                data = [];
                continue;
            }
            const separator = line.indexOf(":");
            const field = separator < 0 ? line : line.slice(0, separator);
            if (field !== "data" && field !== "event") continue;
            const value =
                separator < 0
                    ? ""
                    : line.slice(separator + 1).replace(/^ /, "");
            if (field === "event") name = value;
            else data.push(value);
        }
    }

    function* modelEvents(raw) {
        for (const { name, data } of streamEvents(raw)) {
            if (name === "ping" || name === "heartbeat") continue;
            const payload = data.trim();
            const done = payload === "[DONE]";
            const event = payload && !done ? JSON.parse(payload) : null;
            const type = event?.type || name;
            // A named failure is terminal even when it has no JSON details.
            const error = event?.error || event?.response?.error;
            if (error || name === "error" || type === "error") {
                yield { type: "error", error: error || event };
                return;
            }
            yield { name, type, event, done };
        }
    }

    // Messages separates the stop reason from the final message_stop event.
    function readMessages(events) {
        const text = [];
        let stopReason;
        for (const { type, event, error } of events) {
            if (type === "error") return error ? { error } : null;
            if (!event) return null;
            const block = type === "content_block_start" && event.content_block;
            const delta = type === "content_block_delta" && event.delta;
            if (block?.type === "text" || delta?.type === "text_delta") {
                const part = (block || delta).text;
                if (typeof part !== "string") return null;
                text.push(part);
            }
            if (type === "message_delta" && event.delta?.stop_reason)
                stopReason = event.delta.stop_reason;
            if (type === "message_stop")
                return stopReason === "end_turn" ||
                    stopReason === "stop_sequence"
                    ? { output_text: text.join("") }
                    : null;
        }
        return null;
    }

    function readModelStream(raw) {
        const parts = new Map();
        let completed = false;
        let response;
        const events = modelEvents(raw);
        for (const { name, type, event, error, done } of events) {
            if (type === "error") return error ? { error } : null;
            if (
                [
                    "response.failed",
                    "response.incomplete",
                    "response.cancelled",
                ].some((failure) => failure === name || failure === type)
            )
                return null;
            if (done) {
                completed = true;
                break;
            }
            if (!event) continue;
            if (type === "message_start") return readMessages(events);
            if (type === "response.completed") {
                response = event.response;
                if (response?.status && response.status !== "completed")
                    return null;
                completed = true;
                continue;
            }
            const choice = event?.choices?.[0];
            if (choice?.finish_reason != null) {
                if (choice.finish_reason !== "stop") return null;
                completed = true;
            }
            // Responses sends a final snapshot for each content part. Replace only
            // that part, keeping deltas from other parts and whitespace intact.
            const key = `${event?.output_index ?? 0}:${event?.content_index ?? 0}`;
            if (type === "response.output_text.done") {
                if (typeof event.text === "string") parts.set(key, event.text);
            } else {
                const delta =
                    type === "response.output_text.delta"
                        ? event.delta
                        : choice?.delta?.content;
                if (typeof delta === "string")
                    parts.set(key, (parts.get(key) ?? "") + delta);
            }
        }
        if (!completed) return null;
        return { output_text: [...parts.values()].join(""), ...response };
    }

    return function (raw) {
        if (typeof raw !== "string") return raw;
        try {
            return JSON.parse(raw.trim());
        } catch {
            try {
                return readModelStream(raw);
            } catch {
                // Match XHR's null JSON response for malformed or empty payloads.
                return null;
            }
        }
    };
})();

(() => {
    "use strict";

    const DEPRECATED_DEEPSEEK_MODELS = new Set([
        "deepseek-chat",
        "deepseek-reasoner",
    ]);

    const TEXT = {
        zh: {
            fetchModels: "获取模型列表",
            fetching: "正在获取模型列表…",
            fetched: (count) => `已获取 ${count} 个模型；默认模型仍保留`,
            noModels: "接口返回成功，但没有识别到模型列表",
            baseUrlRequired: "请先填写 Base URL",
            apiKeyRequired: "请先填写 API 密钥。",
            serviceRequired: "请先选择或输入服务名称。",
            modelRequired: "请先选择或输入模型名称。",
            invalidUrl: "请填写有效的 HTTP 或 HTTPS 接口地址。",
            apiTest: "检查连接",
            modelTest: "测试模型",
            note: "检查连接不会调用模型。测试模型会发送一条简短请求，可能产生费用。",
            testing: "正在测试模型…",
            checking: "正在检查连接…",
            ok: "连接正常，模型列表接口可用。",
            chatEndpoint:
                "连接正常。建议将 Base URL 末尾的 /chat/completions 去掉。",
            available: (model) => `模型可用 · ${model} 已返回有效回复。`,
            auth: "验证失败，请检查 API 密钥和访问权限。",
            limit: "请求频率受限，请降低 QPS 后再试。",
            quota: "余额或额度不足，请检查服务商账户。",
            htmlEndpoint: "接口返回了网页而非 API 数据，请检查接口地址。",
            missingModel: "模型不存在或当前账户无权访问，请核对模型名称。",
            ollamaMissing: (model) =>
                `Ollama 尚未安装该模型。请先运行 ollama pull ${model}。`,
            ollamaOffline: "无法连接 Ollama，请确认服务已启动并核对地址。",
            usage: "连接正常，已读取 DeepL 账户用量。",
            noReply: "没有收到有效的模型回复，请检查模型名称和协议。",
            noList: "无法验证模型列表接口，可单独测试模型。",
            network: "请求失败，请检查接口地址和网络连接。",
            timeout: (seconds) => `请求超时，已等待 ${seconds} 秒。`,
            modelTimeout: (seconds) =>
                `模型测试超时，已等待 ${seconds} 秒。服务端可能仍在处理，请先查看调用记录，避免重复计费。`,
            unavailable: "该服务不支持此类接口测试。",
            badRequest: "请求未被接受，请检查模型名称、协议和接口地址。",
            confirmDestination: (host) =>
                `接口地址已变更，是否将当前 API 密钥发送至 ${host}？`,
            failed: (message) => `获取失败：${message}`,
            legacyChat:
                "旧 deepseek-chat 已迁移为 deepseek-v4-flash；未设置思考模式时默认关闭，已有设置保持不变",
            legacyReasoner:
                "旧 deepseek-reasoner 已迁移为 deepseek-v4-flash；未设置思考模式时默认关闭，已有设置保持不变",
            unsupported:
                "当前服务可能没有兼容的模型列表接口；默认模型选项不会受影响",
            disabled: "关闭",
            enabled: "开启",
            high: "高",
            max: "最大",
        },
        en: {
            fetchModels: "Fetch Model List",
            fetching: "Fetching model list…",
            fetched: (count) =>
                `Fetched ${count} models; built-in defaults are still available`,
            noModels: "The request succeeded, but no model list was recognized",
            baseUrlRequired: "Enter a Base URL first",
            apiKeyRequired: "Enter an API key first.",
            serviceRequired: "Select or enter a service first.",
            modelRequired: "Select or enter a model first.",
            invalidUrl: "Enter a valid HTTP or HTTPS endpoint.",
            apiTest: "Check connection",
            modelTest: "Test model",
            note: "Checking the connection does not run the model. Testing a model sends a short request and may incur charges.",
            testing: "Testing model…",
            checking: "Checking connection…",
            ok: "Connected. The model list endpoint is available.",
            chatEndpoint:
                "Connected. Consider removing /chat/completions from the end of the Base URL.",
            available: (model) =>
                `Model available · ${model} returned a reply.`,
            auth: "Check your API key and access permissions.",
            limit: "Rate limit reached. Lower QPS and try again.",
            quota: "Insufficient balance or exhausted quota. Check your provider account.",
            htmlEndpoint:
                "The endpoint returned a web page. Check the API URL.",
            missingModel:
                "Model not found or access denied. Check the model name.",
            ollamaMissing: (model) =>
                `Model not installed. Run ollama pull ${model} first.`,
            ollamaOffline:
                "Cannot reach Ollama. Check its address and make sure it is running.",
            usage: "Connected. DeepL account usage is available.",
            noReply: "No valid reply. Check the model name and protocol.",
            noList: "Could not verify the model list endpoint. You can test the model separately.",
            network:
                "Request failed. Check the endpoint and network connection.",
            timeout: (seconds) => `Request timed out after ${seconds} seconds.`,
            modelTimeout: (seconds) =>
                `Model test timed out after ${seconds} seconds. The provider may still be processing it. Check usage before retrying to avoid duplicate charges.`,
            unavailable: "This service does not support these API tests.",
            badRequest:
                "Request rejected. Check the model name, protocol and endpoint.",
            confirmDestination: (host) =>
                `The endpoint changed. Send the current API key to ${host}?`,
            failed: (message) => `Fetch failed: ${message}`,
            legacyChat:
                "Legacy deepseek-chat migrated to deepseek-v4-flash; thinking defaults to disabled, preserving any saved choice",
            legacyReasoner:
                "Legacy deepseek-reasoner migrated to deepseek-v4-flash; thinking defaults to disabled, preserving any saved choice",
            unsupported:
                "This provider may not expose a compatible model-list endpoint; built-in defaults are unchanged",
            disabled: "Disabled",
            enabled: "Enabled",
            high: "High",
            max: "Max",
        },
    };

    function languageKey() {
        const lang = String(
            document.documentElement.lang || navigator.language || "en",
        ).toLowerCase();
        return lang.startsWith("zh") ? "zh" : "en";
    }

    function text(key, ...args) {
        const value = TEXT[languageKey()][key] ?? TEXT.en[key] ?? key;
        return typeof value === "function" ? value(...args) : value;
    }

    class ProbeError extends Error {}

    function endpoint(service, value, key, apiType) {
        if (
            service === "openailiked" &&
            apiType === "openai-responses" &&
            !value
        )
            throw new ProbeError(text("baseUrlRequired"));
        const base =
            value ||
            DEFAULT_SERVICES[service]?.urls?.[0] ||
            {
                gemini: "https://generativelanguage.googleapis.com/v1beta",
                grok: "https://api.x.ai/v1",
                deepl: key?.endsWith(":fx")
                    ? "https://api-free.deepl.com"
                    : "https://api.deepl.com",
            }[service];
        if (!base) throw new ProbeError(text("baseUrlRequired"));
        const resolved = window.arguments[0].resolveApiBaseUrl(
            { service, apiType, apiUrl: base },
            "probe",
        );
        let url;
        try {
            url = new URL(resolved);
        } catch {
            throw new ProbeError(text("invalidUrl"));
        }
        if (
            !["http:", "https:"].includes(url.protocol) ||
            url.username ||
            url.password ||
            !url.hostname
        )
            throw new ProbeError(text("invalidUrl"));
        url.hash = "";
        return url;
    }

    // Derive both requests from the same user-selected gateway and protocol.
    function requestSpec(service, base, key, model) {
        if (!service) throw new ProbeError(text("serviceRequired"));
        if (
            ["claudecode", "tencent"].includes(service) ||
            (service === "deepl" && model)
        )
            throw new ProbeError(text("unavailable"));
        const protocol = selectedApiType(service);
        const url = endpoint(service, base, key, protocol);
        if (service === "deepl") {
            if (!key) throw new ProbeError(text("apiKeyRequired"));
            url.pathname =
                url.pathname.replace(/\/+$/, "").replace(/\/v2$/, "") +
                "/v2/usage";
            return { url, headers: { Authorization: "DeepL-Auth-Key " + key } };
        }
        if (
            !key &&
            ["openai", "deepseek", "gemini", "azure-openai"].includes(service)
        )
            throw new ProbeError(text("apiKeyRequired"));
        const headers = {};
        const prefix = url.pathname
            .replace(/\/+$/, "")
            .replace(/\/(?:chat\/completions|responses|messages|models)$/, "");
        const messages = [{ role: "user", content: "Reply with OK." }];
        let body;
        if (service === "gemini") {
            headers["x-goog-api-key"] = key;
            url.pathname = prefix + "/models";
            if (model) {
                url.pathname +=
                    "/" +
                    encodeURIComponent(model.replace(/^models\//, "")) +
                    ":generateContent";
                body = {
                    contents: [{ parts: [{ text: messages[0].content }] }],
                    generationConfig: { maxOutputTokens: 64 },
                };
            }
        } else if (service === "ollama") {
            if (key) headers.Authorization = "Bearer " + key;
            url.pathname =
                prefix.replace(/\/(?:v1|api(?:\/chat|\/tags)?)$/, "") +
                (model ? "/api/chat" : "/api/tags");
            if (model)
                body = {
                    model,
                    messages,
                    stream: false,
                    options: { num_predict: 32 },
                };
        } else if (protocol === "anthropic-messages") {
            headers["anthropic-version"] = "2023-06-01";
            if (key) headers["x-api-key"] = key;
            url.pathname = prefix + (model ? "/messages" : "/models");
            if (model) body = { model, messages, max_tokens: 32 };
        } else {
            if (key && service === "azure-openai") headers["api-key"] = key;
            else if (key) headers.Authorization = "Bearer " + key;
            const responses = protocol === "openai-responses";
            url.pathname =
                prefix +
                (!model
                    ? "/models"
                    : responses
                      ? "/responses"
                      : "/chat/completions");
            if (model) {
                if (responses)
                    body = {
                        model,
                        input: messages[0].content,
                        store: false,
                        max_output_tokens: 64,
                    };
                else if (service === "openai" || service === "azure-openai")
                    body = { model, messages, max_completion_tokens: 64 };
                else if (service === "qwen-mt")
                    body = {
                        model,
                        messages: [{ role: "user", content: "Hello" }],
                        translation_options: {
                            source_lang: "English",
                            target_lang: "Chinese",
                        },
                    };
                else {
                    body = { model, messages, max_tokens: 32 };
                    if (service === "deepseek")
                        body.thinking = { type: "disabled" };
                }
            }
        }
        if (model) {
            headers["Content-Type"] = "application/json";
            const effort = document.getElementById(
                "custom-reasoning-effort",
            )?.value;
            if (service === "deepseek") {
                if (
                    document.getElementById("deepseek_thinking_mode")?.value ===
                    "enabled"
                ) {
                    body.thinking = { type: "enabled" };
                    body.reasoning_effort = document.getElementById(
                        "deepseek_reasoning_effort",
                    ).value;
                    body.max_tokens = 128;
                }
            } else if (
                effort &&
                (!Object.hasOwn(DEFAULT_SERVICES, service) ||
                    service === "openailiked" ||
                    service === "openai")
            ) {
                if (protocol === "openai-responses")
                    body.reasoning = { effort };
                else if (protocol === "anthropic-messages")
                    body.output_config = { effort };
                else body.reasoning_effort = effort;
            }
        }
        return { url, headers, body };
    }

    function validReply(data) {
        if (!data || data.error) return false;
        const content = [
            data.choices?.[0]?.message?.content,
            data.message?.content,
            data.output_text,
        ];
        for (const parts of [
            data.content,
            data.candidates?.[0]?.content?.parts,
            ...(Array.isArray(data.output)
                ? data.output.map((item) => item?.content)
                : []),
        ]) {
            if (Array.isArray(parts))
                content.push(...parts.map((part) => part?.text));
        }
        return content.some(
            (value) => typeof value === "string" && value.trim().length > 0,
        );
    }

    function modelTimeoutMs(service) {
        const field = getSupportedExtraFields(service).find(({ key }) =>
            key.endsWith("_timeout"),
        );
        const row = field && findExtraFieldRow(field.key);
        const ms = Math.ceil(
            Number(row?.querySelector(".extra-value")?.value) * 1000,
        );
        return ms > 0 && ms <= 2_147_483_647 ? ms : 120_000;
    }

    function failure(error, model, service, timeout) {
        if (error instanceof ProbeError) return error.message;
        if (
            (typeof Zotero.HTTP.TimeoutException === "function" &&
                error instanceof Zotero.HTTP.TimeoutException) ||
            error?.name === "TimeoutError" ||
            error?.name === "TimeoutException"
        )
            return text(model ? "modelTimeout" : "timeout", timeout / 1000);
        const code = Number(
            error?.status || error?.xmlhttp?.status || error?.xhr?.status || 0,
        );
        if (!code)
            return text(service === "ollama" ? "ollamaOffline" : "network");
        const reason = [401, 403].includes(code)
            ? "auth"
            : code === 429
              ? "limit"
              : !model && [404, 405].includes(code)
                ? "noList"
                : "badRequest";
        // Never echo an exception, request headers or provider response into the UI.
        return "HTTP " + code + " · " + text(reason);
    }

    async function requestJson(spec, timeout) {
        const method = spec.body ? "POST" : "GET";
        const body = spec.body ? JSON.stringify(spec.body) : undefined;
        const xhr = await Zotero.HTTP.request(method, spec.url.toString(), {
            headers: spec.headers,
            body,
            responseType: spec.body ? "text" : "json",
            successCodes: false,
            timeout,
            followRedirects: false,
            logBodyLength: 0,
            dontCache: true,
        });
        const data = spec.body
            ? readModelProbeResponse(xhr.response)
            : xhr.response;
        const providerError = data?.error;
        const code = String(
            providerError?.code || providerError?.type || "",
        ).toLowerCase();
        if (
            xhr.status === 402 ||
            [
                "insufficient_quota",
                "insufficient_balance",
                "account_overdue",
                "accessdenied.arrearage",
                "arrearage",
            ].includes(code)
        )
            throw new ProbeError(text("quota"));
        if (code === "model_not_found" || providerError?.status === "NOT_FOUND")
            throw new ProbeError(text("missingModel"));
        if (code === "invalid_api_key" || code === "authentication_error")
            throw new ProbeError(text("auth"));
        if (code === "rate_limit_exceeded") throw new ProbeError(text("limit"));
        if (
            xhr
                .getResponseHeader?.("Content-Type")
                ?.toLowerCase()
                .includes("text/html")
        )
            throw new ProbeError(text("htmlEndpoint"));
        if (xhr.status < 200 || xhr.status >= 300) throw { status: xhr.status };
        if (providerError) throw new ProbeError(text("badRequest"));
        return data;
    }

    function extractModelIds(payload) {
        let list = [];
        if (Array.isArray(payload)) list = payload;
        else if (Array.isArray(payload?.data)) list = payload.data;
        else if (Array.isArray(payload?.models)) list = payload.models;
        else if (Array.isArray(payload?.result?.data))
            list = payload.result.data;
        else if (Array.isArray(payload?.result)) list = payload.result;

        return [
            ...new Set(
                list
                    .map((item) => {
                        if (typeof item === "string") return item;
                        return (
                            item?.id ||
                            item?.name ||
                            item?.model ||
                            item?.model_name ||
                            ""
                        );
                    })
                    .map((value) => {
                        const normalized = String(value);
                        return normalized.startsWith("models/")
                            ? normalized.slice("models/".length)
                            : normalized;
                    })
                    .filter(Boolean),
            ),
        ];
    }

    function installModelFetchControls() {
        const byId = (id) => document.getElementById(id);
        const area = byId("catalog-tools");
        const link = byId("service-doc-link");
        if (!area || !link || byId("fetch-models-btn")) return;
        area.className = "model-list-actions";
        const fetchButton = document.createElement("button");
        fetchButton.type = "button";
        fetchButton.id = "fetch-models-btn";
        fetchButton.className = "btn btn-secondary";
        fetchButton.textContent = text("fetchModels");
        area.insertBefore(fetchButton, link);
        const api = byId("probe-api");
        const model = byId("probe-model");
        const result = byId("probe-result");
        const catalog = byId("fetch-models-status");
        const buttons = [api, model, fetchButton];
        api.textContent = text("apiTest");
        model.textContent = text("modelTest");
        byId("probe-note").textContent = text("note");
        const value = (id) => byId(id).value.trim();
        let revision = 0;
        let busy = false;
        const reset = () => {
            revision++;
            result.textContent = "";
            catalog.textContent = "";
        };
        let keyOrigin;
        function rememberKeyOrigin() {
            keyOrigin = null;
            if (!value("apiKey")) return;
            try {
                keyOrigin = endpoint(
                    value("service"),
                    value("apiUrl"),
                    value("apiKey"),
                    selectedApiType(value("service")),
                ).origin;
            } catch {
                // A key entered before its endpoint needs confirmation at send time.
                keyOrigin = null;
            }
        }
        rememberKeyOrigin();
        const form = document.querySelector(".form-container");
        for (const event of ["input", "change"]) {
            form.addEventListener(event, (e) => {
                if (["activate", "reveal-key"].includes(e.target.id)) return;
                if (e.target.id === "apiKey") rememberKeyOrigin();
                reset();
            });
        }
        for (const id of [
            "btn-del-service",
            "btn-del-apiKey",
            "btn-del-model",
            "btn-del-url",
        ]) {
            byId(id).addEventListener("click", reset);
        }

        async function run(mode) {
            if (busy) return;
            const testing = mode === "model";
            const listing = mode === "list";
            const selected = value("model");
            const service = value("service");
            const base = value("apiUrl");
            const key = value("apiKey");
            const timeout = testing ? modelTimeoutMs(service) : 20_000;
            const target = listing ? catalog : result;
            const ticket = ++revision;
            busy = true;
            buttons.forEach((button) => (button.disabled = true));
            result.textContent = "";
            catalog.textContent = "";
            target.classList.remove("error");
            target.setAttribute?.("data-state", "pending");
            try {
                if (listing && service === "deepl")
                    throw new ProbeError(text("unavailable"));
                if (testing && !selected)
                    throw new ProbeError(text("modelRequired"));
                const spec = requestSpec(
                    service,
                    base,
                    key,
                    testing ? selected : "",
                );
                if (key && spec.url.origin !== keyOrigin) {
                    if (
                        !window.confirm(
                            text("confirmDestination", spec.url.origin),
                        )
                    )
                        return;
                    keyOrigin = spec.url.origin;
                }
                target.textContent = text(
                    listing ? "fetching" : testing ? "testing" : "checking",
                );
                const data = await requestJson(spec, timeout);
                if (ticket !== revision) return;
                if (service === "deepl") {
                    if (typeof data?.character_count !== "number")
                        throw new ProbeError(text("badRequest"));
                    result.textContent = text("usage");
                } else if (testing) {
                    if (!validReply(data))
                        throw new ProbeError(text("noReply"));
                    result.textContent = text("available", selected);
                } else {
                    let models = extractModelIds(data);
                    if (
                        !listing &&
                        service === "ollama" &&
                        selected &&
                        Array.isArray(data?.models) &&
                        !models.some(
                            (id) =>
                                id === selected ||
                                (!selected.includes(":") &&
                                    id === selected + ":latest"),
                        )
                    ) {
                        throw new ProbeError(text("ollamaMissing", selected));
                    }
                    if (
                        !listing &&
                        service === "gemini" &&
                        selected &&
                        !models.includes(selected.replace(/^models\//, ""))
                    )
                        throw new ProbeError(text("missingModel"));
                    if (service === "deepseek")
                        models = models.filter(
                            (m) => !DEPRECATED_DEEPSEEK_MODELS.has(m),
                        );
                    if (!models.length || data?.error)
                        throw new ProbeError(
                            text(listing ? "noModels" : "noList"),
                        );
                    if (listing) {
                        const current = mergedServices[service] || {
                            name: service,
                            urls: base ? [base] : [],
                            apiKeys: [],
                        };
                        current.models = [
                            ...new Set([
                                ...(DEFAULT_SERVICES[service]?.models || []),
                                ...(current.models || []),
                                ...models.sort(),
                            ]),
                        ];
                        mergedServices[service] = current;
                        updateModelOptions(service);
                        catalog.textContent = text("fetched", models.length);
                    } else {
                        result.textContent = text(
                            /\/chat\/completions\/*$/.test(base)
                                ? "chatEndpoint"
                                : "ok",
                        );
                    }
                }
                target.setAttribute?.("data-state", "good");
            } catch (error) {
                if (ticket !== revision) return;
                target.textContent = failure(error, testing, service, timeout);
                target.classList.add("error");
                target.setAttribute?.("data-state", "error");
            } finally {
                busy = false;
                buttons.forEach((button) => (button.disabled = false));
            }
        }
        fetchButton.addEventListener("click", () => run("list"));
        api.addEventListener("click", () => run("api"));
        model.addEventListener("click", () => run("model"));
    }

    function setExtraSelectValue(key, value) {
        const row = findExtraFieldRow(key);
        const select = row?.querySelector(".extra-value");
        if (select) select.value = value;
    }

    function migrateLegacyDeepSeekModel() {
        const service = document.getElementById("service").value;
        const modelInput = document.getElementById("model");
        if (
            service !== "deepseek" ||
            !DEPRECATED_DEEPSEEK_MODELS.has(modelInput.value)
        ) {
            return;
        }

        const legacyModel = modelInput.value;
        const explicitMode = Object.prototype.hasOwnProperty.call(
            currentData?.extraData || {},
            "deepseek_thinking_mode",
        );

        bindInputSelectValue("deepseek-v4-flash", "model");
        updateModelOptions("deepseek");

        // Match preferenceScript.ts: retire both aliases without inferring
        // thinking from the old model name. Preserve an explicit saved choice.
        if (!explicitMode) {
            setExtraSelectValue("deepseek_thinking_mode", "disabled");
            updateDeepSeekReasoningEffortState();
        }

        const status = document.getElementById("fetch-models-status");
        if (status) {
            status.textContent =
                legacyModel === "deepseek-reasoner"
                    ? text("legacyReasoner")
                    : text("legacyChat");
        }
    }

    document.addEventListener("DOMContentLoaded", () => {
        installModelFetchControls();
        migrateLegacyDeepSeekModel();
        // Compatibility cleanup only: opening the editor must not reset a
        // saved mode just because this obsolete private marker is absent.
        removeExtraFieldRow("deepseek_thinking_explicit_opt_in");
    });
})();
