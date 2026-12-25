import type { ProviderSnapshot } from "./pdf2zhFailover";
import { FileProcessingError } from "./pdf2zhServerErrors";
import { getString } from "../utils/locale";

// A Chat-only Next instance on this computer can call Zotero for the lifetime
// of one job. It receives a job token, never the upstream key or gateway URL.
const active = new Set<() => void>();

export function closeResponsesBridges() {
    for (const close of active) close();
}

type ChatRequest = {
    messages?: { role: string; content: string }[];
    stream?: boolean;
    response_format?: { type?: string };
    max_tokens?: number;
    max_completion_tokens?: number;
    temperature?: number;
};

function responsesUrl(base: string, win: Window & typeof globalThis) {
    const url = new win.URL(base);
    if (
        !/^https?:$/.test(url.protocol) ||
        url.username ||
        url.password ||
        !url.hostname
    )
        throw new Error();
    url.hash = "";
    const path = url.pathname.replace(/\/+$/, "");
    if (!path.endsWith("/responses"))
        url.pathname = (path || "/v1") + "/responses";
    return url.href;
}

function responsePayload(raw: string) {
    // Some gateways send SSE even for non-streaming requests. A partial
    // stream, refusal or truncated output must never be imported as a PDF.
    raw = raw.trimStart();
    if (raw.startsWith("{")) return JSON.parse(raw);
    const failures = new Set([
        "error",
        "response.failed",
        "response.incomplete",
        "response.cancelled",
        "response.refusal.delta",
        "response.refusal.done",
    ]);
    let completed;
    const parts = new Map<string, string>();
    for (const frame of raw
        .replace(/\r\n?/g, "\n")
        .split("\n\n")
        .slice(0, -1)) {
        const lines = frame.split("\n");
        const name = lines
            .find((line) => line.startsWith("event:"))
            ?.slice(6)
            .trim();
        if (name && failures.has(name)) throw new Error();
        const data = lines
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
        if (
            !data ||
            data === "[DONE]" ||
            name === "ping" ||
            name === "heartbeat"
        )
            continue;
        const event = JSON.parse(data);
        const type = event.type || name;
        if (event.error || event.response?.error || failures.has(type))
            throw new Error();
        const id = `${event.output_index ?? 0}:${event.content_index ?? 0}`;
        if (
            type === "response.output_text.delta" &&
            typeof event.delta === "string"
        )
            parts.set(id, (parts.get(id) || "") + event.delta);
        if (
            type === "response.output_text.done" &&
            typeof event.text === "string"
        )
            parts.set(id, event.text);
        if (type === "response.completed") completed = event.response || {};
    }
    if (!completed) throw new Error();
    return { output_text: Array.from(parts.values()).join(""), ...completed };
}

function chatReply(raw: string, model: string) {
    const result = responsePayload(raw);
    if (result.error || (result.status && result.status !== "completed"))
        throw new Error();
    const text: string[] = [];
    for (const item of result.output ?? []) {
        if (item.type !== "message") continue;
        if (item.status && item.status !== "completed") throw new Error();
        for (const block of item.content ?? []) {
            if (block.type === "refusal") throw new Error();
            if (block.type === "output_text" && typeof block.text === "string")
                text.push(block.text);
        }
    }
    const content = text.join("") || result.output_text;
    if (typeof content !== "string" || !content.trim()) throw new Error();
    const prompt = Number(result.usage?.input_tokens) || 0;
    const completion = Number(result.usage?.output_tokens) || 0;
    return JSON.stringify({
        id: result.id || "chatcmpl-pdf2zh",
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [
            {
                index: 0,
                finish_reason: "stop",
                message: { role: "assistant", content },
            },
        ],
        usage: {
            prompt_tokens: prompt,
            completion_tokens: completion,
            total_tokens: prompt + completion,
        },
    });
}

function translateBody(api: ProviderSnapshot, data: ChatRequest) {
    const extra = api.extraData;
    const body: Record<string, unknown> = {
        model: api.model,
        input: data.messages,
        store: false,
        stream: false,
    };
    const limit = data.max_completion_tokens ?? data.max_tokens;
    if (limit) body.max_output_tokens = limit;
    if (data.temperature !== undefined) body.temperature = data.temperature;
    if (data.response_format?.type === "json_object") {
        body.text = { format: { type: "json_object" } };
        body.input = [
            { role: "system", content: "Return a valid JSON object." },
            ...data.messages!,
        ];
    }
    if (
        /^(true|1|yes|on)$/i.test(
            String(extra.openai_compatible_send_reasoning_effort),
        ) &&
        extra.openai_compatible_reasoning_effort
    ) {
        body.reasoning = { effort: extra.openai_compatible_reasoning_effort };
    }
    return body;
}

export function openResponsesBridge(api: ProviderSnapshot) {
    const win = ztoolkit.getGlobal("window") as Window & typeof globalThis;
    let url: string;
    try {
        if (!api.apiKey.trim() || !api.model.trim()) throw new Error();
        url = responsesUrl(api.apiUrl, win);
    } catch {
        throw new FileProcessingError(
            getString("responses-bridge-config-required"),
        );
    }
    try {
        const server = Zotero.Server as typeof Zotero.Server & { port: number };
        const port = server.port;
        if (!Number.isInteger(port) || port < 1 || port > 65535)
            throw new Error();
        const token = win.crypto.randomUUID();
        const base = `/pdf2zh-yk/${win.crypto.randomUUID()}/v1`;
        const path = `${base}/chat/completions`;
        const controllers = new Set<AbortController>();
        let closed = false;
        class Handler {
            supportedMethods = ["POST"];
            supportedDataTypes = ["application/json"];
            async init({
                headers,
                data,
            }: {
                headers: Record<string, string>;
                data: ChatRequest;
            }) {
                if (
                    closed ||
                    "origin" in headers ||
                    "Origin" in headers ||
                    (headers.authorization ?? headers.Authorization) !==
                        `Bearer ${token}`
                )
                    return [403];
                if (
                    !Array.isArray(data?.messages) ||
                    !data.messages.length ||
                    data.stream ||
                    !data.messages.every(
                        (m) =>
                            [
                                "system",
                                "user",
                                "assistant",
                                "developer",
                            ].includes(m?.role) &&
                            typeof m.content === "string",
                    )
                )
                    return [400];
                const controller = new win.AbortController();
                controllers.add(controller);
                const seconds = Number(api.extraData.openai_compatible_timeout);
                const timeout = win.setTimeout(
                    () => controller.abort(),
                    (seconds > 0 ? Math.min(seconds, 3600) : 600) * 1000,
                );
                try {
                    const response = await win.fetch(url, {
                        method: "POST",
                        redirect: "error",
                        credentials: "omit",
                        signal: controller.signal,
                        headers: {
                            Authorization: `Bearer ${api.apiKey.trim()}`,
                            "Content-Type": "application/json",
                        },
                        body: JSON.stringify(translateBody(api, data)),
                    });
                    if (!response.ok)
                        return [
                            response.status === 429 || response.status >= 500
                                ? 503
                                : 400,
                            "application/json",
                            JSON.stringify({
                                error: {
                                    message: `Responses HTTP ${response.status}`,
                                },
                            }),
                        ];
                    return [
                        200,
                        "application/json",
                        chatReply(await response.text(), api.model),
                    ];
                } catch {
                    return [
                        500,
                        "application/json",
                        JSON.stringify({
                            error: {
                                message:
                                    "Responses request failed or returned incomplete output",
                            },
                        }),
                    ];
                } finally {
                    win.clearTimeout(timeout);
                    controllers.delete(controller);
                }
            }
        }
        function close() {
            closed = true;
            if (server.Endpoints[path] === Handler)
                delete server.Endpoints[path];
            active.delete(close);
            for (const controller of controllers) controller.abort();
        }
        const extraData: Record<string, unknown> = {};
        for (const key of [
            "openai_compatible_timeout",
            "openai_compatible_temperature",
            "openai_compatible_send_temperature",
            "openai_compatible_enable_json_mode",
        ]) {
            if (api.extraData[key] !== undefined)
                extraData[key] = api.extraData[key];
        }
        server.Endpoints[path] = Handler;
        active.add(close);
        return {
            close,
            provider: {
                service: "openailiked",
                configMode: "replace",
                model: api.model,
                apiUrl: `http://127.0.0.1:${port}${base}`,
                apiKey: token,
                extraData,
                rpm: api.rpm,
            },
        };
    } catch {
        throw new FileProcessingError(
            getString("responses-bridge-unavailable"),
        );
    }
}
