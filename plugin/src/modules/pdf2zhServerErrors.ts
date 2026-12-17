export type ServerRequestPhase = "check" | "submit" | "poll" | "download";
type ServerErrorKind =
    | "missing-address"
    | "invalid-address"
    | "pool-local"
    | "pool-version"
    | "pool-authorization"
    | "unreachable"
    | "timeout"
    | "unexpected-response"
    | "http";

// Expected file and server errors can be reported at the batch boundary.
export class FileProcessingError extends Error {}

export class ServerRequestError extends FileProcessingError {
    readonly kind: ServerErrorKind;
    readonly serverUrl: string;
    readonly phase: ServerRequestPhase;
    readonly status?: number;

    constructor(
        kind: ServerErrorKind,
        serverUrl: string,
        phase: ServerRequestPhase,
        detail: string,
        status?: number,
    ) {
        super(detail);
        this.name = "ServerRequestError";
        this.kind = kind;
        this.serverUrl = serverUrl;
        this.phase = phase;
        this.status = status;
    }
}

export function isGatewayInterruption(status?: number): boolean {
    return status === 502 || status === 503 || status === 504;
}

export function isConnectionFailure(
    error: unknown,
    includeGateway = false,
): error is ServerRequestError {
    return (
        error instanceof ServerRequestError &&
        (error.kind === "unreachable" ||
            error.kind === "timeout" ||
            (includeGateway &&
                error.kind === "http" &&
                isGatewayInterruption(error.status)))
    );
}

export function errorMessage(error: unknown): string {
    // Zotero errors can cross window/sandbox boundaries: instanceof Error alone
    // does not reliably recognize DOMException or another window's Error.
    if (error && typeof error === "object" && "message" in error) {
        return String(error.message);
    }
    return String(error ?? "Unknown error");
}

export function normalizeServerAddress(value: string): string {
    const address = value.trim().replace(/\/+$/, "");
    if (!address) {
        throw new ServerRequestError("missing-address", "", "check", "");
    }
    try {
        const URLConstructor =
            typeof URL === "undefined" ? ztoolkit.getGlobal("URL") : URL;
        const parsed = new URLConstructor(address);
        if (
            !/^https?:\/\//i.test(address) ||
            !parsed.hostname ||
            parsed.search ||
            parsed.hash
        ) {
            throw new Error("Expected an HTTP(S) Server base address");
        }
        return address;
    } catch {
        throw new ServerRequestError("invalid-address", address, "check", "");
    }
}

export async function withServerTransport<T>(
    serverUrl: string,
    phase: ServerRequestPhase,
    request: () => Promise<T>,
): Promise<T> {
    try {
        return await request();
    } catch (error) {
        if (error instanceof ServerRequestError) throw error;
        const fields = (error || {}) as {
            code?: string;
            name?: string;
            response?: { status?: number };
        };
        const message = errorMessage(error);
        const status = fields.response?.status;
        if (status) {
            throw new ServerRequestError(
                "http",
                serverUrl,
                phase,
                `HTTP ${status}`,
                status,
            );
        }
        const timeout =
            fields.code === "ECONNABORTED" ||
            fields.code === "ETIMEDOUT" ||
            fields.name === "TimeoutError" ||
            /timed?\s*out|timeout/i.test(message);
        throw new ServerRequestError(
            timeout ? "timeout" : "unreachable",
            serverUrl,
            phase,
            message,
        );
    }
}

export interface ServerCapabilities {
    edition?: unknown;
    nextPreparation?: unknown;
    customServices?: unknown;
    llmRpm?: unknown;
    accountPool?: unknown;
    multiAccountPool?: unknown;
    maxConcurrentJobs?: unknown;
    llmFailover?: unknown;
    llmFailoverServices?: unknown;
    llmApiProtocols?: unknown;
    deepseekFlashThinkingPatch?: unknown;
    tableModes?: unknown;
}

type HealthTransport = (
    url: string,
) => Promise<{ status: number; data: unknown }>;

// Inject the transport to support Zotero's existing Axios adapter.
export async function fetchServerHealth(value: string, get: HealthTransport) {
    const serverUrl = normalizeServerAddress(value);
    const response = await withServerTransport(serverUrl, "check", () =>
        get(`${serverUrl}/health`),
    );
    if (response.status < 200 || response.status >= 300) {
        throw new ServerRequestError(
            "http",
            serverUrl,
            "check",
            `HTTP ${response.status}`,
            response.status,
        );
    }
    const data = response.data as
        | (ServerCapabilities & {
              status?: unknown;
              version?: unknown;
              message?: unknown;
              supportsGlossaryUpload?: unknown;
              recoverableJobs?: unknown;
              engines?: unknown;
          })
        | null;
    if (data?.status !== "ok") {
        throw new ServerRequestError(
            "unexpected-response",
            serverUrl,
            "check",
            "Unexpected health response",
        );
    }
    return { serverUrl, data };
}

export async function probeServerHealth(value: string, get: HealthTransport) {
    const { serverUrl, data } = await fetchServerHealth(value, get);
    if (typeof data.version !== "string" || !data.version.trim()) {
        throw new ServerRequestError(
            "unexpected-response",
            serverUrl,
            "check",
            "Unexpected health response",
        );
    }
    return {
        serverUrl,
        version: data.version,
        capabilities: data,
        ...(data.supportsGlossaryUpload === true
            ? { supportsGlossaryUpload: true as const }
            : {}),
        ...(data.recoverableJobs === true
            ? { recoverableJobs: true as const }
            : {}),
        ...(Array.isArray(data.engines)
            ? { engines: data.engines.filter((e) => typeof e === "string") }
            : {}),
    };
}

type Translate = (key: string, args?: Record<string, unknown>) => string;

export function formatServerRequestError(
    error: unknown,
    text: Translate,
    context: "task" | "connection-test" = "task",
): string | null {
    if (!(error instanceof ServerRequestError)) return null;
    let kind: string = error.kind;
    if (kind === "http") {
        if (error.status === 401 || error.status === 403)
            kind = "access-denied";
        else if (error.status === 404) {
            kind =
                error.phase === "download"
                    ? "file-missing"
                    : "unexpected-response";
        } else if (error.status === 413) kind = "file-too-large";
    }
    const parts = [
        text(`server-error-${kind}-title`, { status: error.status ?? "" }),
        text(`server-error-${kind}-help`),
    ];
    if (context === "task") {
        const rejected =
            error.phase === "submit" &&
            (kind === "file-too-large" || kind === "access-denied");
        if (kind !== "file-missing") {
            parts.push(
                text(
                    rejected
                        ? "server-error-phase-rejected"
                        : `server-error-phase-${error.phase}`,
                ),
            );
        }
    }
    const alreadyShown =
        kind === "http" && error.message === `HTTP ${error.status}`;
    if (error.message && !alreadyShown) {
        const detail = error.message
            .replace(/https?:\/\/[^\s]+/gi, "[URL]")
            .replace(/\s+/g, " ")
            .slice(0, 300);
        parts.push(text("server-error-details", { detail }));
    }
    return parts.join("\n\n");
}

export const LOCAL_PORT_POOL = [
    8890, 8891, 8892, 8893, 8894, 8895, 8896, 8897, 8898, 8899,
] as const;

export async function readLocalPortDiscoveryFile(): Promise<number | null> {
    const env = (globalThis as any).Services?.env;
    if (!env) return null;
    const home = env.get("HOME") || env.get("USERPROFILE");
    if (!home) return null;
    const file = PathUtils.join(home, ".zotero-pdf2zh", "server-port.json");
    if (!(await IOUtils.exists(file))) return null;
    const { port } = (await IOUtils.readJSON(file)) as { port: number };
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error("Invalid PDF2zh Server discovery port");
    }
    return port;
}

export function isLoopbackServer(value: string) {
    const URLConstructor =
        typeof URL === "undefined" ? ztoolkit.getGlobal("URL") : URL;
    const configured = new URLConstructor(normalizeServerAddress(value));
    return (
        configured.protocol === "http:" &&
        configured.pathname === "/" &&
        !configured.username &&
        !configured.password &&
        ["localhost", "127.0.0.1", "[::1]"].includes(configured.hostname)
    );
}

export async function readPoolAuthorization(serverUrl: string) {
    if (!isLoopbackServer(serverUrl))
        throw new ServerRequestError("pool-local", serverUrl, "check", "");
    const URLConstructor =
        typeof URL === "undefined" ? ztoolkit.getGlobal("URL") : URL;
    const port = new URLConstructor(serverUrl).port || "80";
    try {
        const env = (globalThis as any).Services.env;
        const home = env.get("USERPROFILE") || env.get("HOME");
        if (!home) throw new Error();
        const path = PathUtils.join(
            home,
            ".zotero-pdf2zh",
            `pool-${port}.token`,
        );
        const token = await IOUtils.readUTF8(path);
        if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error();
        return `Bearer ${token}`;
    } catch {
        throw new ServerRequestError(
            "pool-authorization",
            serverUrl,
            "check",
            "",
        );
    }
}

export async function fetchPoolCatalog(serverUrl: string) {
    const authorization = await readPoolAuthorization(serverUrl);
    const transport = ztoolkit.getGlobal("window") as Window &
        typeof globalThis;
    const controller = new transport.AbortController();
    const timer = transport.setTimeout(() => controller.abort(), 5000);
    try {
        return await withServerTransport(serverUrl, "check", async () => {
            const response = await transport.fetch(
                `${serverUrl}/api/account-pools`,
                {
                    headers: { Authorization: authorization },
                    cache: "no-store",
                    redirect: "error",
                    signal: controller.signal,
                },
            );
            if (!response.ok)
                throw new ServerRequestError(
                    response.status === 403 ? "pool-authorization" : "http",
                    serverUrl,
                    "check",
                    "",
                    response.status,
                );
            const data: unknown = await response.json();
            if (
                !data ||
                typeof data !== "object" ||
                !("status" in data) ||
                data.status !== "ok" ||
                !("pools" in data) ||
                !("accountPool" in data) ||
                !("multiAccountPool" in data)
            )
                throw new ServerRequestError(
                    "unexpected-response",
                    serverUrl,
                    "check",
                    "",
                );
            return {
                pools: data.pools,
                accountPool: data.accountPool === true,
                multiAccountPool: data.multiAccountPool === true,
            };
        });
    } finally {
        transport.clearTimeout(timer);
    }
}

export async function discoverLocalServerHealth(
    value: string,
    get: HealthTransport,
    options: {
        preferredVersion?: string;
        probeGet?: HealthTransport;
        readDiscoveryPort?: () => Promise<number | null>;
        portPool?: readonly number[];
        requireLocalPool?: boolean;
    } = {},
) {
    const address = normalizeServerAddress(value);
    const URLConstructor =
        typeof URL === "undefined" ? ztoolkit.getGlobal("URL") : URL;
    const configured = new URLConstructor(address);
    const local = isLoopbackServer(address);
    if (options.requireLocalPool) {
        if (!local)
            throw new ServerRequestError("pool-local", address, "check", "");
        const health = await probeServerHealth(address, get);
        const version = /^(\d+)\.(\d+)\.(\d+)(?:\+.*)?$/.exec(health.version);
        if (
            !version ||
            health.capabilities.edition !== "YK" ||
            Number(version[1]) < 4 ||
            (Number(version[1]) === 4 &&
                (Number(version[2]) < 2 ||
                    (Number(version[2]) === 2 && Number(version[3]) < 13)))
        ) {
            throw new ServerRequestError("pool-version", address, "check", "");
        }
        return { ...health, autoSynced: false };
    }
    let primary: Awaited<ReturnType<typeof probeServerHealth>> | undefined;
    let primaryError: ServerRequestError | undefined;
    try {
        primary = await probeServerHealth(address, get);
        // A previous release can still be serving the default port. Never
        // redirect a working custom endpoint or a matching YK installation.
        if (
            !local ||
            configured.port !== "8891" ||
            !options.preferredVersion ||
            primary.version === options.preferredVersion
        ) {
            return { ...primary, autoSynced: false };
        }
    } catch (error) {
        if (!(error instanceof ServerRequestError) || !local) throw error;
        primaryError = error;
    }
    const ports = new Set<number>();
    if (options.readDiscoveryPort) {
        try {
            const port = await options.readDiscoveryPort();
            if (port !== null) ports.add(port);
        } catch (error) {
            // The discovery file is optional. The fixed loopback pool still applies.
            console.warn(
                "PDF2zh discovery file could not be read:",
                errorMessage(error),
            );
        }
    }
    for (const port of options.portPool ?? LOCAL_PORT_POOL) ports.add(port);
    ports.delete(Number(configured.port || "80"));
    const probes = await Promise.allSettled(
        [...ports].map((port) => {
            const url = new URLConstructor(address);
            url.port = String(port);
            return probeServerHealth(url.origin, options.probeGet ?? get);
        }),
    );
    const matches = [];
    for (const probe of probes) {
        if (probe.status === "rejected") {
            if (!(probe.reason instanceof ServerRequestError))
                throw probe.reason;
        } else if (
            probe.value.capabilities.message === "PDF2zh Server is running"
        ) {
            matches.push(probe.value);
        }
    }
    const paired = matches.filter(
        (h) =>
            h.capabilities.edition === "YK" &&
            h.version === options.preferredVersion,
    );
    if (paired.length === 1) return { ...paired[0], autoSynced: true };
    if (primary) return { ...primary, autoSynced: false };
    if (matches.length === 0) throw primaryError;
    if (matches.length > 1) {
        const activePorts = matches
            .map((h) => new URLConstructor(h.serverUrl).port)
            .join(", ");
        throw new ServerRequestError(
            "unexpected-response",
            address,
            "check",
            `Multiple PDF2zh Servers found on ports ${activePorts}. Select the intended Server address in settings.`,
        );
    }
    return { ...matches[0], autoSynced: true };
}

export interface ActionableErrorDialogOptions {
    title?: string;
    message: string;
    serverUrl?: string;
    copyText?: string;
    locale?: string;
    promptService?: {
        BUTTON_POS_0: number;
        BUTTON_POS_1: number;
        BUTTON_POS_2: number;
        BUTTON_TITLE_IS_STRING: number;
        confirmEx: (
            parent: unknown,
            dialogTitle: string,
            text: string,
            buttonFlags: number,
            button0Title: string | null,
            button1Title: string | null,
            button2Title: string | null,
            checkMsg: string | null,
            checkState: { value: boolean },
        ) => number;
    };
    openUrl?: (url: string) => void;
    copyToClipboard?: (text: string) => void;
    fallbackAlert?: (message: string) => void;
}

export function showActionableErrorDialog(
    options: ActionableErrorDialogOptions,
) {
    const prompt =
        options.promptService ?? (globalThis as any).Services?.prompt;
    if (!prompt) {
        (options.fallbackAlert ?? ztoolkit.getGlobal("alert"))(options.message);
        return;
    }
    const parent =
        typeof Zotero === "undefined" ? null : Zotero.getMainWindow();
    const zh = (
        options.locale ?? (typeof Zotero === "undefined" ? "en" : Zotero.locale)
    )
        .toLowerCase()
        .startsWith("zh");
    const copyLabel = zh ? "复制错误信息" : "Copy Error";
    const web = options.serverUrl;
    const flags =
        (prompt.BUTTON_POS_0 |
            prompt.BUTTON_POS_1 |
            (web ? prompt.BUTTON_POS_2 : 0)) *
        prompt.BUTTON_TITLE_IS_STRING;
    const clicked = prompt.confirmEx(
        parent,
        options.title ?? "Zotero PDF2zh (YK)",
        options.message,
        flags,
        zh ? "关闭" : "Close",
        web
            ? zh
                ? "打开网页日志与自检"
                : "Open Web Logs & Doctor"
            : copyLabel,
        web ? copyLabel : null,
        null,
        { value: false },
    );
    if (clicked === 1 && web) {
        (options.openUrl ?? Zotero.launchURL)(
            normalizeServerAddress(web) + "/#doctor",
        );
    } else if (clicked === (web ? 2 : 1)) {
        (
            options.copyToClipboard ??
            Zotero.Utilities.Internal.copyTextToClipboard
        )(options.copyText ?? options.message);
    }
}
