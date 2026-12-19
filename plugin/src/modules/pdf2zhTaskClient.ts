import axios from "axios";
import { getString } from "../utils/locale";
import { presentableError } from "./errorCatalog";
import { stringList, taskIdFromPayload } from "./pdf2zhAttachmentUtils";
import {
    FileProcessingError,
    isConnectionFailure,
    isGatewayInterruption,
    normalizeServerAddress,
    readPoolAuthorization,
    ServerRequestError,
    withServerTransport,
} from "./pdf2zhServerErrors";
import type { ServerConfig, TranslationQuality } from "./pdf2zhTypes";

type TaskServer = Pick<ServerConfig, "serverUrl" | "recoverableJobs">;
type TaskRecord = Record<string, unknown> & { quality?: TranslationQuality };
export type TaskPayload = TaskRecord & { status?: string; message?: string };

export interface TaskProgress {
    percent: number;
    message: string;
    canCancel?: boolean;
    cancelling?: boolean;
}

interface TaskCallbacks {
    isDisconnected?: () => boolean;
    onAccepted?: (taskId: string, canCancel: boolean) => void;
    onRunning?: (progress: TaskProgress) => void;
    onWarnings?: (payload: TaskRecord) => void;
}

const POLL_INTERVAL_MS = 1_000;
const RECONNECT_GRACE_MS = 30_000;
const INITIAL_UPLOAD_TIMEOUT_MS = 10 * 60 * 1_000;
const COMPLETED_FILE_GRACE_MS = 20_000;
const JOB_TIMEOUT_MS = 3 * 60 * 60 * 1_000;
const SUBMIT_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 8_000];

function failureReason(reason: unknown) {
    if (typeof reason === "string" && /^[1-5]\d\d$/.test(reason)) {
        if (["401", "403", "429", "502", "503"].includes(reason))
            return getString(`failover-http-${reason}`);
        return `HTTP ${reason}`;
    }
    switch (reason) {
        case "quota":
        case "timeout":
        case "network":
        case "invalid_response":
            return getString(`failover-${reason}`);
        default:
            return getString("failover-unknown");
    }
}

// Treat failover as optional extension data. An older or partial record must
// never prevent importing an otherwise successful translation.
export function formatFailover(value: unknown, complete: boolean) {
    if (!value || typeof value !== "object") return "";
    const status = value as Record<string, unknown>;
    const { current, switches, round, state, history, providers } = status;
    if (
        typeof current !== "string" ||
        typeof switches !== "number" ||
        typeof round !== "number"
    )
        return "";
    const parts = [
        getString(complete ? "failover-summary" : "failover-current", {
            args: { current, switches, round },
        }),
    ];
    if (!complete && state === "waiting")
        parts.push(getString("failover-waiting"));
    if (Array.isArray(history)) {
        for (const change of complete ? history : history.slice(-1)) {
            if (
                typeof change?.from !== "string" ||
                typeof change.to !== "string"
            )
                continue;
            parts.push(
                `${change.from} → ${change.to} (${failureReason(change.reason)})`,
            );
        }
    }
    if (complete && Array.isArray(providers)) {
        for (const entry of providers) {
            if (
                typeof entry?.service !== "string" ||
                ![entry.requests, entry.failures, entry.tokens].every(
                    Number.isFinite,
                )
            )
                continue;
            const { service, requests, failures, tokens, reason } = entry;
            parts.push(
                getString("failover-usage", {
                    args: { service, requests, failures, tokens },
                }) + (reason ? ` (${failureReason(reason)})` : ""),
            );
        }
    }
    return parts.join(complete ? "\n" : " · ");
}

export function formatJobError(payload: TaskRecord): string {
    if (
        (payload.failover as { state?: unknown } | undefined)?.state ===
        "exhausted"
    ) {
        return [
            getString("operation-error-failover-exhausted"),
            payload.userMessage || payload.message,
            formatFailover(payload.failover, true),
        ]
            .filter(Boolean)
            .join("\n");
    }
    return presentableError(String(payload.message || ""), payload);
}

function parseTaskPayload(text: string): TaskPayload {
    const payload = JSON.parse(text.trim());
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new Error("Expected a task response object");
    }
    return payload as TaskPayload;
}

async function withUploadTimeout<T>(
    serverUrl: string,
    timeoutMs: number,
    upload: (requestFetch: typeof fetch, signal: AbortSignal) => Promise<T>,
): Promise<T> {
    // The plugin sandbox exposes fetch. Use the main window to get fetch and
    // its AbortController from the same browser realm.
    const transport = ztoolkit.getGlobal("window") as Window &
        typeof globalThis;
    const controller = new transport.AbortController();
    const timer = transport.setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await upload(transport.fetch.bind(transport), controller.signal);
    } catch (error) {
        const timedOut = controller.signal.aborted;
        // Retryable HTTP statuses can leave a response body unread.
        controller.abort();
        if (timedOut) {
            throw new ServerRequestError(
                "timeout",
                serverUrl,
                "submit",
                "Request timed out",
            );
        }
        throw error;
    } finally {
        transport.clearTimeout(timer);
    }
}

async function postTask(
    serverUrl: string,
    endpoint: string,
    options: RequestInit,
    recoverable: boolean,
    deadline: number,
) {
    let recovery: { deadline: number; error: ServerRequestError } | undefined;
    for (let attempt = 0; ; attempt++) {
        try {
            const send = async (
                requestFetch: typeof fetch,
                signal?: AbortSignal,
            ) => {
                const response = await requestFetch(
                    `${serverUrl}/${endpoint}`,
                    signal ? { ...options, signal } : options,
                );
                if (response.status === 429) {
                    // The original upload may still hold the queue slot.
                    if (recovery) throw recovery.error;
                    return {
                        response,
                        text: await response.text().catch(() => ""),
                    };
                }
                if (recoverable && isGatewayInterruption(response.status)) {
                    throw new ServerRequestError(
                        "http",
                        serverUrl,
                        "submit",
                        `HTTP ${response.status}`,
                        response.status,
                    );
                }
                return { response, text: await response.text() };
            };
            return await withServerTransport(serverUrl, "submit", () => {
                if (!recoverable) return send(fetch);
                const timeoutMs = recovery
                    ? recovery.deadline - Date.now()
                    : deadline - Date.now();
                if (timeoutMs <= 0)
                    throw (
                        recovery?.error ??
                        new ServerRequestError(
                            "timeout",
                            serverUrl,
                            "submit",
                            "",
                        )
                    );
                return withUploadTimeout(serverUrl, timeoutMs, send);
            });
        } catch (error) {
            if (!recoverable || !isConnectionFailure(error, true)) throw error;
            recovery = {
                deadline:
                    recovery?.deadline ??
                    Math.min(
                        deadline + RECONNECT_GRACE_MS,
                        Date.now() + RECONNECT_GRACE_MS,
                    ),
                error,
            };
            const delay: number | undefined = SUBMIT_RETRY_DELAYS_MS[attempt];
            if (
                delay === undefined ||
                Date.now() + delay >= recovery.deadline
            ) {
                throw error;
            }
            await Zotero.Promise.delay(delay);
            if (Date.now() >= recovery.deadline) throw error;
        }
    }
}

export async function submitTask(
    server: TaskServer,
    endpoint: string,
    body: TaskRecord,
    pluginVersion: string,
    callbacks: TaskCallbacks = {},
): Promise<TaskPayload> {
    const serverUrl = normalizeServerAddress(server.serverUrl);
    const requestId =
        server.recoverableJobs && endpoint === "translate"
            ? Zotero.Utilities.randomString(32)
            : undefined;
    // Every replay uses the same ID and the same serialized request.
    const options: RequestInit = {
        method: "POST",
        ...(body.accountPool ? { redirect: "error" as const } : {}),
        headers: {
            "Content-Type": "application/json",
            "X-PDF2zh-Protocol": "accepted",
            "X-PDF2zh-Plugin-Version": pluginVersion,
            ...(body.accountPool
                ? { Authorization: await readPoolAuthorization(serverUrl) }
                : {}),
            ...(requestId ? { "X-PDF2zh-Request-Id": requestId } : {}),
        },
        body: JSON.stringify(body),
        cache: "no-store",
    };
    const deadline = Date.now() + INITIAL_UPLOAD_TIMEOUT_MS;
    const upload = () =>
        postTask(serverUrl, endpoint, options, Boolean(requestId), deadline);
    if (callbacks.isDisconnected?.()) return { status: "notSubmitted" };
    let { response, text } = await upload();
    for (let attempt = 0; requestId && response.status === 429; attempt++) {
        try {
            if (parseTaskPayload(text).errorType !== "JobQueueFull") break;
        } catch {
            break;
        }
        const value = response.headers?.get("Retry-After")?.trim();
        const requested =
            value && /^\d+(?:\.\d+)?$/.test(value)
                ? Number(value) * 1000
                : Date.parse(value || "") - Date.now();
        const delay =
            Number.isFinite(requested) && requested > 0
                ? Math.max(1000, requested)
                : Math.min(30000, 1000 * 2 ** Math.min(attempt, 5));
        if (Date.now() + delay >= deadline) break;
        await Zotero.Promise.delay(delay);
        if (callbacks.isDisconnected?.()) return { status: "notSubmitted" };
        if (Date.now() >= deadline) break;
        ({ response, text } = await upload());
    }
    const httpError = new ServerRequestError(
        "http",
        serverUrl,
        "submit",
        `HTTP ${response.status}`,
        response.status,
    );
    if (response.status === 413) throw httpError;
    let payload: TaskPayload;
    try {
        payload = parseTaskPayload(text);
    } catch {
        if (!response.ok) throw httpError;
        throw new ServerRequestError(
            "unexpected-response",
            serverUrl,
            "submit",
            `HTTP ${response.status}`,
            response.status,
        );
    }
    if (response.status === 429 && payload.errorType === "JobQueueFull")
        throw new FileProcessingError(
            presentableError("", { errorCode: "JOB_QUEUE_FULL" }),
        );
    if (
        !response.ok ||
        payload.status === "error" ||
        payload.status === "failed"
    ) {
        if (
            payload.message ||
            payload.userMessage ||
            payload.errorCode ||
            payload.failover
        )
            throw new FileProcessingError(formatJobError(payload));
        throw httpError;
    }
    callbacks.onWarnings?.(payload);
    if (payload.status === "success" || payload.status === "cancelled")
        return payload;
    const taskId = taskIdFromPayload(payload);
    if (!taskId) {
        if (payload.status === "accepted") {
            throw new FileProcessingError(
                getString("operation-error-no-task-id"),
            );
        }
        throw new ServerRequestError(
            "unexpected-response",
            serverUrl,
            "submit",
            "Unexpected task response",
        );
    }
    callbacks.onAccepted?.(taskId, payload.canCancel === true);
    return waitForTask(server, taskId, callbacks);
}

export async function cancelTask(serverUrl: string, taskId: string) {
    const response = await axios.post(
        `${normalizeServerAddress(serverUrl)}/api/task/cancel`,
        { taskId },
        { timeout: 10_000, validateStatus: () => true },
    );
    if (response.status !== 200 || response.data?.status !== "success") {
        throw new Error(response.data?.message || `HTTP ${response.status}`);
    }
}

async function fetchTaskRecord(
    server: TaskServer,
    taskId: string,
): Promise<TaskRecord | undefined> {
    const serverUrl = normalizeServerAddress(server.serverUrl);
    const get = (path: string) =>
        withServerTransport(serverUrl, "poll", () =>
            axios.get(`${serverUrl}${path}`, {
                timeout: 10_000,
                validateStatus: () => true,
                headers: { "Cache-Control": "no-cache" },
            }),
        );
    function checkStatus(status: number) {
        if (status < 200 || status >= 300) {
            throw new ServerRequestError(
                "http",
                serverUrl,
                "poll",
                `HTTP ${status}`,
                status,
            );
        }
    }
    function unexpectedResponse(message: string): never {
        throw new ServerRequestError(
            "unexpected-response",
            serverUrl,
            "poll",
            message,
        );
    }

    if (server.recoverableJobs) {
        const response = await get(`/api/tasks/${encodeURIComponent(taskId)}`);
        if (
            response.status === 404 &&
            response.data?.errorType === "TaskNotFound"
        ) {
            return undefined;
        }
        checkStatus(response.status);
        const task = response.data?.task as TaskRecord | undefined;
        if (!task || taskIdFromPayload(task) !== taskId) {
            unexpectedResponse("Unexpected task response");
        }
        return task;
    }

    async function findIn(kind: "tasks" | "history") {
        const response = await get(`/api/${kind}`);
        // Older Servers may expose history without the active-task route.
        if (kind === "tasks" && response.status === 404) return undefined;
        checkStatus(response.status);
        const records = response.data?.[kind];
        if (!Array.isArray(records)) {
            unexpectedResponse("Unexpected task list response");
        }
        return (records as TaskRecord[]).find(
            (task) => taskIdFromPayload(task) === taskId,
        );
    }
    return (await findIn("tasks")) ?? (await findIn("history"));
}

function taskState(task: TaskRecord, result: TaskPayload | undefined) {
    switch (task.state) {
        case "queued":
        case "running":
        case "cancelling":
            return "running";
        case "succeeded":
            return "succeeded";
        case "cancelled":
            return "cancelled";
        case "failed":
        case "interrupted":
            return "failed";
    }
    const status = task.status || result?.status;
    if (
        status === "已取消" ||
        status === "cancelled" ||
        result?.status === "cancelled"
    ) {
        return "cancelled";
    }
    const succeeded = status === "完成" || status === "success";
    if (
        status === "失败" ||
        status === "failed" ||
        result?.status === "error" ||
        (task.finished === true && !succeeded)
    ) {
        return "failed";
    }
    return succeeded || result?.status === "success" ? "succeeded" : "running";
}

function completedTaskPayload(task: TaskRecord): TaskPayload | null {
    const nested =
        task.result && typeof task.result === "object"
            ? (task.result as TaskPayload)
            : undefined;
    const state = taskState(task, nested);
    const failover = nested?.failover ?? task.failover;
    if (state === "running") return null;
    if (state === "cancelled") return { status: "cancelled" };
    if (state === "failed") {
        return {
            status: "error",
            message: formatJobError({
                ...nested,
                failover,
                userMessage: nested?.userMessage || task.userMessage,
                quality: task.quality ?? nested?.quality,
                message: nested?.message || task.error || task.message,
            }),
        };
    }
    const files = stringList(nested?.fileList ?? task.fileList);
    if (nested?.status === "success" && files.length > 0)
        return failover ? { ...nested, failover } : nested;
    return {
        status: "success",
        ...(failover ? { failover } : {}),
        quality: task.quality,
        fileList: files,
        filePaths: stringList(nested?.filePaths ?? task.filePaths),
        outputDir: String(nested?.outputDir || task.outputDir || ""),
    };
}

export async function waitForTask(
    server: TaskServer,
    taskId: string,
    callbacks: Pick<TaskCallbacks, "onRunning" | "onWarnings"> = {},
): Promise<TaskPayload> {
    const deadline = Date.now() + JOB_TIMEOUT_MS;
    let completedWithoutFilesSince: number | undefined;
    let connectionFailures = 0;
    let reconnectDeadline: number | undefined;
    while (Date.now() < deadline) {
        let task;
        try {
            task = await fetchTaskRecord(server, taskId);
            connectionFailures = 0;
            reconnectDeadline = undefined;
        } catch (error) {
            if (!isConnectionFailure(error, server.recoverableJobs))
                throw error;
            if (server.recoverableJobs) {
                reconnectDeadline ??= Date.now() + RECONNECT_GRACE_MS;
                if (Date.now() + POLL_INTERVAL_MS >= reconnectDeadline)
                    throw error;
            } else if (++connectionFailures >= 3) {
                throw error;
            }
            callbacks.onRunning?.({
                percent: 0,
                message: getString("operation-progress-reconnecting"),
            });
            await Zotero.Promise.delay(POLL_INTERVAL_MS);
            if (
                reconnectDeadline !== undefined &&
                Date.now() >= reconnectDeadline
            ) {
                throw error;
            }
            continue;
        }
        if (!task && server.recoverableJobs) {
            throw new FileProcessingError(
                getString("operation-error-task-missing"),
            );
        }
        const payload = task && completedTaskPayload(task);
        if (payload?.status === "cancelled") return payload;
        if (payload?.status === "error") {
            throw new FileProcessingError(
                payload.message || getString("operation-error-unknown"),
            );
        }
        if (payload) {
            if (
                stringList(payload.fileList).length ||
                stringList(payload.filePaths).length
            ) {
                callbacks.onWarnings?.({
                    warnings: payload.warnings ?? task?.warnings,
                });
                return payload;
            }
            completedWithoutFilesSince ??= Date.now();
            if (
                Date.now() - completedWithoutFilesSince >=
                COMPLETED_FILE_GRACE_MS
            ) {
                throw new FileProcessingError(
                    getString("operation-error-completed-no-files"),
                );
            }
        } else {
            completedWithoutFilesSince = undefined;
            if (task && task.finished !== true) {
                const percent = Number(task.progress);
                callbacks.onRunning?.({
                    percent: Number.isFinite(percent) ? percent : 0,
                    message: [
                        String(task.message || task.status || ""),
                        formatFailover(task.failover, false),
                    ]
                        .filter(Boolean)
                        .join(" · "),
                    canCancel:
                        task.canCancel === true ||
                        (task.canCancel === undefined &&
                            task.engine === "wenyi"),
                    cancelling: task.state === "cancelling",
                });
            }
        }
        await Zotero.Promise.delay(POLL_INTERVAL_MS);
    }
    throw new FileProcessingError(getString("operation-error-wait-timeout"));
}
