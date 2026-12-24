import { getPref, setPref } from "../utils/prefs";
import { getString } from "../utils/locale";
import { version as pluginVersion } from "../../package.json";
import type { ProviderSnapshot } from "./pdf2zhFailover";
import { getActiveProvider, getProviderCandidates } from "./llmApiPreferences";
import { buildPdfRequest, checkProviders } from "./pdf2zhRequest";
import { isPoolCatalog, poolIds, poolIssue, poolSelection } from "./pdf2zhPool";
import { sourcePages } from "./errorCatalog";
import { FileProcessor, processSingleFile } from "./pdf2zhFileProcessor";
import { AttachmentImporter, storageLeafName } from "./pdf2zhAttachmentImport";
import { tableModeFromPref } from "./pdf2zhTableMode";
import {
    classifyPDFFileName,
    isPDFPath,
    stringList,
    validatePDFBytes,
} from "./pdf2zhAttachmentUtils";
import {
    ServerConfig,
    PDFType,
    PDFOperationOptions,
    JobProgressUpdate,
    TranslationInvocation,
    TranslationOutput,
    TranslationTask,
    BatchResult,
    ReportProgress,
} from "./pdf2zhTypes";
import { translationConfig } from "./wenyiConfig";
import axios from "axios";
import { readGlossaryFile } from "./pdf2zhGlossary";
import { supportsWenyi } from "./pdf2zhWenyiSupport";
import {
    FileProcessingError,
    ServerRequestError,
    errorMessage,
    fetchServerHealth,
    fetchPoolCatalog,
    formatServerRequestError,
    discoverLocalServerHealth,
    readLocalPortDiscoveryFile,
    showActionableErrorDialog,
    isConnectionFailure,
    withServerTransport,
} from "./pdf2zhServerErrors";
import {
    cancelTask,
    submitTask,
    waitForTask,
    type TaskProgress,
} from "./pdf2zhTaskClient";

const requestHealth = (url: string, timeout = 10_000) =>
    axios.get(url, {
        timeout,
        validateStatus: () => true,
        headers: { "Cache-Control": "no-cache" },
    });

export class PDF2zhHelperFactory {
    private static readonly tableFallbackNotices = new Set<string>();
    private static readonly activeTranslations = new Set<string>();
    // server 提示「复用了磁盘上保存的 API Key」时只弹一次，避免批量翻译刷屏。
    private static readonly serverWarningsShown = new Set<string>();

    // **** 由hooks.ts调用, main entries *****
    static async processWorker(
        invocation: TranslationInvocation | TranslationOutput,
    ) {
        if (typeof invocation === "string") {
            return this.processSelectedWorker(invocation);
        }
        return this.processInvocation(invocation);
    }

    private static async processSelectedWorker(output: TranslationOutput) {
        const pane = ztoolkit.getGlobal("ZoteroPane");
        return this.processInvocation({
            output,
            items: pane.getSelectedItems(),
            sourceWindow: ztoolkit.getGlobal("window"),
        });
    }

    private static async processInvocation({
        output,
        items,
        sourceWindow = ztoolkit.getGlobal("window"),
    }: TranslationInvocation) {
        const endpoint = "translate";
        const alert = (message: string) => sourceWindow.alert(message);
        if (items.length == 0) {
            alert(getString("operation-error-no-selection"));
            return;
        }
        let config: ServerConfig;
        try {
            config = this.getServerConfig(output);
            config.failoverPlan = this.snapshotProviders(config);
        } catch (error) {
            alert(this.userFacingError(error));
            return;
        }
        const seenAttachments = new Set<number>();
        const tasks: TranslationTask[] = [];
        for (const item of items) {
            try {
                const { attachment, filepath } =
                    await this.validatePDFAttachment(item);
                if (seenAttachments.has(attachment.id)) continue;
                seenAttachments.add(attachment.id);
                const fileName = PathUtils.filename(filepath);
                if (this.getFileType(fileName) !== PDFType.ORIGIN) {
                    throw new Error(getString("operation-error-translate"));
                }
                tasks.push({
                    fileName,
                    item: attachment,
                    config: {
                        ...config,
                        layoutLibraryId: attachment.libraryID,
                        ...(config.accountPool && {
                            accountPool: {
                                ...config.accountPool,
                                libraryId: attachment.libraryID,
                            },
                        }),
                    },
                    endpoint,
                });
            } catch (error) {
                ztoolkit.log("PDF selection failed:", error);
                alert(this.userFacingError(error));
            }
        }
        if (tasks.length === 0) {
            return;
        }

        // One check per server per batch, before reading/uploading PDF contents.
        // An offline Server produces one actionable message, not one per file.
        try {
            const health = await discoverLocalServerHealth(
                config.serverUrl,
                requestHealth,
                {
                    preferredVersion: pluginVersion,
                    requireLocalPool: Boolean(config.accountPool),
                    probeGet: (url) => requestHealth(url, 1500),
                    readDiscoveryPort: readLocalPortDiscoveryFile,
                },
            );
            if (
                health.autoSynced &&
                getPref("new_serverip") === config.serverUrl
            ) {
                setPref("new_serverip", health.serverUrl);
            }
            config.serverUrl = health.serverUrl;
            if (config.accountPool) {
                const data = await fetchPoolCatalog(health.serverUrl);
                if (data.accountPool !== true || !isPoolCatalog(data.pools))
                    throw new FileProcessingError(
                        getString("operation-error-pool-server"),
                    );
                const ids = config.accountPool.ids ?? [config.accountPool.id];
                if (ids.length > 1 && data.multiAccountPool !== true)
                    throw new FileProcessingError(
                        getString("operation-error-pool-upgrade"),
                    );
                for (const task of tasks) {
                    const issue = poolIssue(
                        ids,
                        config.accountPool.splitBatches,
                        data.pools,
                        task.item.libraryID ?? 0,
                    );
                    if (issue) throw new FileProcessingError(getString(issue));
                }
                health.capabilities.accountPool = true;
                health.capabilities.multiAccountPool =
                    data.multiAccountPool === true;
            }
            checkProviders(config.failoverPlan, health.capabilities);
            // 主来源: 选择文件时已存入设置的术语内容(翻译时零磁盘读取)。
            // 路径 pref 只作旧版本升级兼容的兜底(老用户还没重新选择过)。
            // 注意: pref 读取可能是布尔 false, `?.toString()||""` 会把它变成
            // 字符串 "false"(truthy)——这里必须按类型过滤。
            const prefText = (key: string) => {
                const value = getPref(key);
                return typeof value === "string" ? value : "";
            };
            const glossaryStored = prefText("glossaryCsv");
            const glossaryPath = prefText("glossaryFile");
            let glossaryCsv: string | undefined;
            for (const task of tasks) {
                task.config.serverUrl = health.serverUrl;
                task.config.recoverableJobs = health.recoverableJobs;
                task.config.serverCapabilities = health.capabilities;
                // Wenyi 引擎需要 server 明确声明支持(/health engines 字段):
                // 旧 server 收到 wenyi 任务只会给出晦涩报错, 这里前置拦截。
                if (task.config.engine === "wenyi" && !supportsWenyi(health)) {
                    throw new Error(getString("operation-error-wenyi-server"));
                }
                if (
                    (glossaryStored || glossaryPath) &&
                    task.config.engine === "pdf2zh_next"
                ) {
                    if (!health.supportsGlossaryUpload) {
                        throw new Error(getString("glossary-error-server"));
                    }
                    glossaryCsv ??=
                        glossaryStored ||
                        (glossaryPath
                            ? await readGlossaryFile(glossaryPath)
                            : "");
                    task.config.glossaryCsv = glossaryCsv;
                }
            }
        } catch (error) {
            ztoolkit.log("Server preflight failed");
            showActionableErrorDialog({
                message: this.userFacingError(error),
                serverUrl:
                    error instanceof ServerRequestError &&
                    (error.kind === "invalid-address" ||
                        error.kind === "missing-address")
                        ? undefined
                        : config.serverUrl,
                fallbackAlert: alert,
            });
            return;
        }

        const activeKeys = new Set<string>();
        try {
            const availableTasks = tasks.filter((task) => {
                const key = `${task.item.libraryID}:${task.item.id}:${output}`;
                if (this.activeTranslations.has(key)) return false;
                this.activeTranslations.add(key);
                activeKeys.add(key);
                return true;
            });
            if (availableTasks.length < tasks.length) {
                alert(getString("operation-error-translation-already-running"));
            }
            if (availableTasks.length === 0) return;

            const progress = JobProgressPopup.open(
                availableTasks.map((task) => task.fileName),
                config.serverUrl,
                sourceWindow,
            );
            const fileProcessor = FileProcessor.getInstance();
            try {
                const result = await fileProcessor.processBatch(
                    availableTasks,
                    this.processSingleFile.bind(this),
                    (update) => progress.updateFile(update),
                    (index) => progress.startFile(index),
                    config.accountPool
                        ? availableTasks[0].config.serverCapabilities
                              ?.maxConcurrentJobs
                        : 1,
                );
                progress.complete(result);
            } catch (error) {
                progress.close();
                throw error;
            }
        } finally {
            for (const key of activeKeys) this.activeTranslations.delete(key);
        }
    }

    static userFacingError(error: unknown): string {
        return (
            formatServerRequestError(error, (key, args) =>
                getString(key, { args }),
            ) ?? errorMessage(error)
        );
    }

    static formatJobProgressText(update: JobProgressUpdate): string {
        switch (update.phase) {
            case "submitting":
                return getString("operation-panel-submitting");
            case "accepted":
                return getString("operation-panel-accepted");
            case "running": {
                const parts: string[] = [];
                if (
                    typeof update.percent === "number" &&
                    Number.isFinite(update.percent) &&
                    update.percent > 0
                ) {
                    parts.push(`${Math.round(update.percent)}%`);
                }
                if (update.detail) {
                    parts.push(update.detail);
                }
                return (
                    parts.join(" · ") || getString("operation-action-translate")
                );
            }
            case "importing":
                return getString("operation-panel-importing");
            case "file-done":
                return [getString("operation-panel-done"), update.detail]
                    .filter(Boolean)
                    .join("\n");
            case "file-partial": {
                const { translated, unresolved, pages } = update.quality;
                const coverage = getString("operation-panel-partial", {
                    args: {
                        translated,
                        total: translated + unresolved,
                        unresolved,
                        pages: sourcePages(pages),
                    },
                });
                return [coverage, update.detail].filter(Boolean).join("\n");
            }
            case "file-not-submitted":
                return getString("operation-progress-not-submitted");
            case "file-cancelled":
                return getString("operation-progress-skipped");
            case "file-failed":
                return this.userFacingError(update.error);
        }
    }

    static shortProgressError(message: string): string {
        const compact = message.split(/\r?\n/, 1)[0].trim();
        if (compact.length <= 80) {
            return compact;
        }
        return `${compact.slice(0, 77)}...`;
    }

    static jobProgressPercent(update: JobProgressUpdate): number {
        const fileFraction = (() => {
            if (update.phase === "submitting") {
                return 0.05;
            }
            if (update.phase === "accepted") {
                return 0.12;
            }
            if (update.phase === "running") {
                const raw =
                    typeof update.percent === "number" &&
                    Number.isFinite(update.percent)
                        ? Math.min(Math.max(update.percent, 0), 100)
                        : 0;
                return 0.12 + (raw / 100) * 0.73;
            }
            if (update.phase === "importing") {
                return 0.9;
            }
            return 1;
        })();
        return Math.round(
            ((update.current - 1 + fileFraction) / update.total) * 100,
        );
    }

    private static operationTranslatesPdf(endpoint: string, fileName: string) {
        return (
            endpoint === "translate" ||
            ((endpoint === "compare" || endpoint === "crop-compare") &&
                this.getFileType(fileName) === PDFType.ORIGIN)
        );
    }

    private static snapshotProviders(
        config: ServerConfig,
    ): ProviderSnapshot[] | null {
        if (config.engine !== "pdf2zh_next") return null;
        if (config.accountPool) return [];
        if (getPref("llmFailover") !== true) {
            const selected = getActiveProvider(config.next_service);
            return selected ? [selected] : [];
        }
        const candidates = getProviderCandidates(config.next_service);
        if (!candidates.length) {
            throw new FileProcessingError(
                getString("operation-error-failover-primary"),
            );
        }
        return candidates;
    }

    private static requestProviders(
        config: ServerConfig,
        translatesPdf: boolean,
    ): ProviderSnapshot[] {
        if (config.engine === "pdf2zh_next" && translatesPdf) {
            const plan =
                config.failoverPlan === undefined
                    ? this.snapshotProviders(config)
                    : config.failoverPlan;
            if (plan) return plan; // An empty preflight selection is frozen too.
        }
        const service =
            config.engine === "wenyi"
                ? "deepseek"
                : config.engine === "pdf2zh"
                  ? config.service
                  : config.next_service;
        const active = getActiveProvider(service);
        return active ? [active] : [];
    }

    private static readonly attachmentImporter = new AttachmentImporter({
        getPDFOptions: (type) => this.getPDFOptions(type),
        downloadTranslatedFile: (fileName, serverUrl) =>
            this.downloadTranslatedFile(fileName, serverUrl),
        safeExists: (path) => this.safeExists(path),
        importFromFile: (options) => Zotero.Attachments.importFromFile(options),
    });

    static processSingleFile(
        task: TranslationTask,
        report?: ReportProgress,
        isDisconnected?: () => boolean,
    ) {
        return processSingleFile(
            task,
            {
                prepareFileData: (item) => this.prepareFileData(item),
                sendRequest: (source, config, endpoint, progress) =>
                    this.sendRequest(
                        source,
                        config,
                        endpoint,
                        progress,
                        isDisconnected,
                    ),
                importTranslatedAttachments: (task, response) =>
                    this.attachmentImporter.importTranslatedAttachments(
                        task,
                        response,
                    ),
            },
            report,
            isDisconnected,
        );
    }

    // 准备文件数据
    static async prepareFileData(
        item: Zotero.Item,
    ): Promise<{ fileName: string; base64: string }> {
        const { filepath } = await this.validatePDFAttachment(item);
        const fileName = PathUtils.filename(filepath);
        let base64: string;
        try {
            base64 = await this.readPDFAsBase64(filepath);
        } catch (error) {
            ztoolkit.log("Failed to read the source PDF:", error);
            throw new FileProcessingError(
                getString("operation-error-source-read", {
                    args: { detail: errorMessage(error) },
                }),
            );
        }
        return { fileName, base64 }; // 返回PDF数据用于传输, 返回fileName
    }

    static async sendRequest(
        fileData: { fileName: string; base64: string },
        config: ServerConfig,
        endpoint: string,
        onProgress?: ReportProgress,
        isDisconnected?: () => boolean,
    ) {
        const translatesPdf = this.operationTranslatesPdf(
            endpoint,
            fileData.fileName,
        );
        const providers = this.requestProviders(config, translatesPdf);
        const input = { fileData, config, translatesPdf, providers };
        const serverUrl = this.normalizeServerUrl(config.serverUrl);
        const { requestBody, tableFallback } =
            buildPdfRequest(input, config.serverCapabilities) ??
            buildPdfRequest(
                input,
                (await fetchServerHealth(serverUrl, requestHealth)).data,
            );
        if (tableFallback === false) {
            this.tableFallbackNotices.delete(serverUrl);
        } else if (tableFallback && !this.tableFallbackNotices.has(serverUrl)) {
            this.tableFallbackNotices.add(serverUrl);
            new ztoolkit.ProgressWindow(getString("operation-progress-title"), {
                closeOtherProgressWindows: false,
            })
                .createLine({
                    text: getString("operation-table-native-fallback"),
                    type: "default",
                })
                .show();
        }
        let cancel: (() => Promise<void>) | undefined;
        return submitTask(
            {
                serverUrl: config.serverUrl,
                recoverableJobs: config.recoverableJobs,
            },
            endpoint,
            requestBody,
            pluginVersion,
            {
                isDisconnected,
                onWarnings: (payload) =>
                    this.notifyServerWarnings(payload, config),
                onAccepted: (taskId, canCancel) => {
                    cancel = () => cancelTask(config.serverUrl, taskId);
                    onProgress?.({
                        phase: "accepted",
                        fileName: fileData.fileName,
                        endpoint,
                        cancel: canCancel ? cancel : undefined,
                    });
                },
                onRunning: ({ percent, message, canCancel, cancelling }) =>
                    onProgress?.({
                        phase: "running",
                        fileName: fileData.fileName,
                        endpoint,
                        percent,
                        detail: message,
                        cancel: canCancel ? cancel : undefined,
                        cancelling,
                    }),
            },
        );
    }

    static notifyServerWarnings(
        payload: Record<string, unknown>,
        config: ServerConfig,
    ) {
        const warnings = stringList(payload.warnings);
        if (!warnings.length) {
            return;
        }
        const serverUrl = this.normalizeServerUrl(config.serverUrl);
        for (const warning of warnings) {
            const noticeKey = `${serverUrl}|${warning}`;
            if (this.serverWarningsShown.has(noticeKey)) {
                continue;
            }
            this.serverWarningsShown.add(noticeKey);
            new ztoolkit.ProgressWindow(getString("operation-progress-title"), {
                closeOtherProgressWindows: false,
            })
                .createLine({ text: warning, type: "fail" })
                .show();
        }
    }

    static waitForAcceptedTask(
        config: ServerConfig,
        taskId: string,
        onRunning?: (progress: TaskProgress) => void,
    ) {
        return waitForTask(config, taskId, {
            onRunning,
            onWarnings: (payload) => this.notifyServerWarnings(payload, config),
        });
    }

    // ************* PDF Utils *************
    static async blobToBase64(blob: Blob): Promise<string> {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result as string);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
        });
    }
    static async safeExists(path: string) {
        try {
            return await IOUtils.exists(path);
        } catch (error) {
            ztoolkit.log(`检查路径 ${path} 时出错:`, error);
            return false;
        }
    }

    static async getAttachmentItem(
        item: Zotero.Item,
    ): Promise<Zotero.Item | false> {
        let attachItem;
        if (item.isAttachment()) {
            attachItem = item;
        } else if (item.isRegularItem()) {
            const bestItem = await item.getBestAttachment(); // 最早添加的附件Item
            attachItem = bestItem;
        }
        if (!attachItem) return false;
        return attachItem;
    }

    static async validatePDFAttachment(item: Zotero.Item) {
        const attachItem = await this.getAttachmentItem(item);
        if (!attachItem) {
            throw new FileProcessingError(
                getString("operation-error-no-attachment"),
            );
        }
        const filepath = attachItem.getFilePath();
        if (!filepath) {
            throw new FileProcessingError(
                getString("operation-error-source-missing"),
            );
        }
        if (!isPDFPath(filepath)) {
            throw new FileProcessingError(getString("operation-error-not-pdf"));
        }
        if (!(await this.safeExists(filepath))) {
            throw new FileProcessingError(
                getString("operation-error-source-missing"),
            );
        }
        return { attachment: attachItem, filepath };
    }

    static async readPDFAsBase64(filepath: string): Promise<string> {
        const contentRaw = await IOUtils.read(filepath);
        const blob = new Blob([contentRaw], { type: "application/pdf" });
        return this.blobToBase64(blob);
    }

    static getPDFOptions(type: string): PDFOperationOptions {
        return {
            rename: this.isTrue(getPref("rename")),
            openAfterProcess: this.isTrue(getPref(`${type}-open`)),
            renameStyle: getPref("renameStyle")?.toString() || "shortTitle",
            renamePrefixLength: Number(getPref("renamePrefixLength")) || 20,
            renameTemplate: getPref("renameTemplate")?.toString() || "",
        };
    }
    // *************** PDF文件类型管理 ***************
    // 这段逻辑应该放到server里面, 不需要在插件中
    static getFileType(fileName: string): string {
        return classifyPDFFileName(fileName);
    }

    // ************* 从 Server.py 获取PDF文件 *************
    static normalizeServerUrl(serverUrl: string): string {
        return (serverUrl || "").trim().replace(/\/+$/, "");
    }

    static translatedFileUrl(serverUrl: string, fileName: string): string {
        return `${this.normalizeServerUrl(serverUrl)}/translatedFile/${encodeURIComponent(fileName)}`;
    }

    static async downloadTranslatedFile(
        fileName: string,
        serverUrl: string,
    ): Promise<Uint8Array> {
        const url = this.translatedFileUrl(serverUrl, fileName);
        const buffer = await withServerTransport(
            serverUrl,
            "download",
            async () => {
                const response = await fetch(url, { method: "GET" });
                if (!response.ok) {
                    throw new ServerRequestError(
                        "http",
                        serverUrl,
                        "download",
                        `HTTP ${response.status}`,
                        response.status,
                    );
                }
                return response.arrayBuffer();
            },
        );
        if (!buffer || buffer.byteLength === 0) {
            throw new FileProcessingError(
                getString("operation-error-result-empty", {
                    args: { fileName: storageLeafName(fileName) },
                }),
            );
        }
        const bytes = new Uint8Array(buffer);
        try {
            validatePDFBytes(bytes, fileName);
        } catch (error) {
            ztoolkit.log("Invalid PDF returned by Server:", error);
            throw new FileProcessingError(
                getString("operation-error-result-invalid", {
                    args: {
                        fileName: storageLeafName(fileName),
                        detail: errorMessage(error),
                    },
                }),
            );
        }
        return bytes;
    }

    // ************* Config *************
    static getServerConfig(output: TranslationOutput): ServerConfig {
        const engine = getPref("engine")?.toString() || "";
        const babeldoc = this.isTrue(getPref("babeldoc"));
        // The native 1.x engine emits alternating pages. Its existing compare
        // output pairs those pages. Next and 1.x BabelDOC render side by side.
        const legacyCompare =
            output === "dual" && engine === "pdf2zh" && !babeldoc;
        const config: ServerConfig = {
            serverUrl: getPref("new_serverip")?.toString() || "",

            service: getPref("service")?.toString() || "",
            next_service: getPref("next_service")?.toString() || "",
            engine,

            sourceLang: getPref("sourceLang")?.toString() || "",
            targetLang: getPref("targetLang")?.toString() || "",

            skipLastPages: getPref("skipLastPages")?.toString() || "",
            threadNum: getPref("threadNum")?.toString() || "",
            qps: getPref("qps")?.toString() || "10",
            poolSize: getPref("poolSize")?.toString() || "0",

            // generate
            mono: String(output === "mono"),
            dual: String(output === "dual" && !legacyCompare),
            compare: String(legacyCompare),

            // pdf1x专用配置
            babeldoc: String(babeldoc),
            skipSubsetFonts: getPref("skipSubsetFonts")?.toString() || "",
            fontFile: getPref("fontFile")?.toString() || "",

            // pdf2x专用配置
            fontFamily: getPref("fontFamily")?.toString() || "",
            dualMode: "LR",
            transFirst: getPref("transFirst")?.toString() || "",
            ocr: getPref("ocr")?.toString() || "",
            autoOcr: getPref("autoOcr")?.toString() || "",
            noWatermark: getPref("noWatermark")?.toString() || "",
            saveGlossary: getPref("saveGlossary")?.toString() || "",
            disableGlossary: getPref("disableGlossary")?.toString() || "",
            noDual: String(output !== "dual"),
            noMono: String(output !== "mono"),
            skipClean: getPref("skipClean")?.toString() || "",
            disableRichTextTranslate:
                getPref("disableRichTextTranslate")?.toString() || "",
            mathCompatibility:
                getPref("mathCompatibility")?.toString() || "false",
            enhanceCompatibility:
                getPref("enhanceCompatibility")?.toString() || "",
            translateTableText: getPref("translateTableText")?.toString() || "",
            tableMode: tableModeFromPref(
                getPref("prettierTables"),
                getPref("translateTableText"),
            ),
            ignoreCache: getPref("ignoreCache") === true ? "true" : "",
            onlyIncludeTranslatedPage:
                getPref("onlyIncludeTranslatedPage")?.toString() || "",
        };
        if (engine === "pdf2zh_next") {
            const pool = getPref("accountPoolId");
            if (typeof pool === "string" && pool.trim()) {
                const ids = poolIds(pool);
                const split = getPref("poolBatchSplit") === true;
                const issue = poolIssue(ids, split);
                if (issue) throw new FileProcessingError(getString(issue));
                config.accountPool = poolSelection(ids, split);
                config.next_service = ids.join("+");
            }
            const typography = getPref("typography");
            if (typeof typography === "string" && typography.trim()) {
                config.typography = typography.trim();
            }
        }
        return translationConfig(config, getPref);
    }

    // **************** Utils ****************
    static isTrue(value: string | number | boolean | undefined): boolean {
        if (value == undefined) return false;
        return (
            value == true ||
            value == "true" ||
            value == "1" ||
            value == "True" ||
            value == "TRUE" ||
            value == 1
        );
    }
}

function panelElement<K extends keyof HTMLElementTagNameMap>(
    doc: Document,
    tag: K,
    className: string,
    text = "",
) {
    const node = doc.createElementNS(
        "http://www.w3.org/1999/xhtml",
        tag,
    ) as HTMLElementTagNameMap[K];
    node.className = className;
    node.textContent = text;
    return node;
}

class JobProgressPopup {
    private connectionDialogShown = false;
    private readonly skipped = new Set<number>();
    private readonly finishedFiles = new Set<number>();
    private readonly total: number;
    private panel?: HTMLElement;
    private host?: HTMLElement;
    private summary?: HTMLElement;
    private dismiss?: HTMLButtonElement;
    private rows: ReturnType<JobProgressPopup["createRow"]>[] = [];

    static shouldShow(): boolean {
        const raw = getPref("showProgress");
        if (raw === undefined || raw === null || raw === "") {
            return true;
        }
        return PDF2zhHelperFactory.isTrue(raw);
    }

    static open(
        fileNames: string[],
        serverUrl: string,
        sourceWindow: Window,
    ): JobProgressPopup {
        return new JobProgressPopup(fileNames, serverUrl, sourceWindow);
    }

    private constructor(
        fileNames: string[],
        private readonly serverUrl: string,
        private readonly sourceWindow: Window,
    ) {
        this.total = fileNames.length;
        if (!JobProgressPopup.shouldShow()) return;
        const doc = this.sourceWindow.document;
        const id = "pdf2zh-yk-progress";
        let host = doc.getElementById(id);
        if (!host) {
            host = panelElement(doc, "div", "pdf2zh-progress-host");
            host.id = id;
            // Keep the host out of the pane layout while the stylesheet loads.
            host.style.position = "fixed";
            (
                doc.getElementById("zotero-pane-stack") ?? doc.documentElement
            ).append(host);
        }
        this.host = host;
        const panel = (this.panel = panelElement(doc, "section", "job-panel"));
        const styles = panelElement(doc, "link", "job-styles");
        styles.rel = "stylesheet";
        styles.href = `chrome://${addon.data.config.addonRef}/content/zoteroPane.css`;
        const header = panelElement(doc, "div", "job-header");
        const heading = panelElement(doc, "div", "job-heading");
        const title = panelElement(
            doc,
            "strong",
            "job-title",
            getString("operation-progress-title"),
        );
        this.summary = panelElement(
            doc,
            "span",
            "job-summary",
            getString("operation-progress-summary", {
                args: { done: 0, total: this.total },
            }),
        );
        this.summary.setAttribute("role", "status");
        heading.append(title, this.summary);
        const toggle = panelElement(
            doc,
            "button",
            "job-toggle",
            getString("operation-progress-collapse"),
        );
        const list = panelElement(doc, "div", "job-list");
        toggle.setAttribute("aria-expanded", "true");
        toggle.addEventListener("click", () => {
            list.hidden = !list.hidden;
            toggle.setAttribute("aria-expanded", String(!list.hidden));
            toggle.textContent = getString(
                list.hidden
                    ? "operation-progress-expand"
                    : "operation-progress-collapse",
            );
        });
        const dismiss = (this.dismiss = panelElement(
            doc,
            "button",
            "job-dismiss",
            getString("operation-progress-close"),
        ));
        dismiss.hidden = true;
        dismiss.addEventListener("click", () => this.close());
        header.append(heading, toggle, dismiss);
        this.rows = fileNames.map((fileName, index) =>
            this.createRow(doc, list, fileName, index),
        );
        panel.append(styles, header, list);
        host.append(panel);
    }

    private createRow(
        doc: Document,
        list: HTMLElement,
        fileName: string,
        index: number,
    ) {
        const row = panelElement(doc, "div", "job-row");
        const number = panelElement(
            doc,
            "span",
            "job-number",
            String(index + 1).padStart(2, "0"),
        );
        number.setAttribute("aria-hidden", "true");
        const label = panelElement(doc, "div", "job-file", fileName);
        label.title = fileName;
        label.tabIndex = 0;
        const status = panelElement(
            doc,
            "div",
            "job-status",
            getString("operation-progress-queued"),
        );
        const bar = panelElement(doc, "progress", "job-progress");
        bar.max = 100;
        bar.value = 0;
        bar.setAttribute("aria-label", fileName);
        const button = panelElement(
            doc,
            "button",
            "job-action",
            getString("operation-progress-cancel"),
        );
        const state = {
            element: row,
            status,
            bar,
            button,
            waiting: true,
            pending: false,
            confirmed: false,
            lastStatus: status.textContent,
            details: undefined as (() => void) | undefined,
            cancel: undefined as JobProgressUpdate["cancel"],
        };
        button.addEventListener("click", async () => {
            if (state.details) return state.details();
            if (state.waiting) {
                this.skipped.add(index);
                row.setAttribute("data-phase", "file-cancelled");
                status.textContent = getString("operation-progress-skipped");
                button.hidden = true;
                return;
            }
            if (!state.cancel || state.pending) return;
            state.pending = button.disabled = true;
            button.textContent = getString("operation-progress-cancelling");
            try {
                await state.cancel();
            } catch (error) {
                if (this.finishedFiles.has(index + 1) || state.confirmed)
                    return;
                state.pending = button.disabled = false;
                button.hidden = !state.cancel;
                status.textContent = state.lastStatus;
                button.textContent = getString("operation-progress-cancel");
                this.sourceWindow.alert(
                    getString("operation-progress-cancel-error", {
                        args: { detail: errorMessage(error) },
                    }),
                );
            }
        });
        row.append(number, label, button, status, bar);
        list.append(row);
        return state;
    }

    startFile(index: number) {
        const row = this.rows[index];
        if (row) {
            row.waiting = false;
            row.button.hidden = true;
            if (!this.skipped.has(index))
                row.status.textContent = getString(
                    "operation-progress-processing",
                );
        }
        return this.skipped.has(index);
    }

    updateFile(update: JobProgressUpdate) {
        const message = PDF2zhHelperFactory.formatJobProgressText(update);
        const row = this.rows[update.current - 1];
        if (!this.panel && update.phase === "file-partial") {
            this.sourceWindow.alert(`${update.fileName}\n${message}`);
        }
        if (update.phase === "file-failed") {
            ztoolkit.log("PDF processing failed");
            // Keep long engine output from filling the modal dialog.
            const alertMessage =
                message.length > 500
                    ? `${message.slice(0, 500).trimEnd()}…\n\n${getString("operation-error-detail-truncated")}`
                    : message;
            const details = () =>
                showActionableErrorDialog({
                    message: getString("operation-error-single-file", {
                        args: {
                            fileName: update.fileName,
                            message: alertMessage,
                        },
                    }),
                    copyText: `${update.fileName}\n\n${message}`,
                    serverUrl: this.serverUrl,
                    fallbackAlert: (message) =>
                        this.sourceWindow.alert(message),
                });
            if (row) row.details = details;
            if (isConnectionFailure(update.error, true)) {
                if (!this.connectionDialogShown) {
                    this.connectionDialogShown = true;
                    details();
                }
            } else if (!row || this.total === 1) details();
        }
        if (!row || !this.summary) return;
        row.element.setAttribute("data-phase", update.phase);
        row.bar.value = PDF2zhHelperFactory.jobProgressPercent({
            ...update,
            current: 1,
            total: 1,
        });
        const terminal = update.phase.startsWith("file-");
        if (terminal) this.finishedFiles.add(update.current);
        row.cancel = update.cancel;
        if (update.cancelling) row.confirmed = row.pending = true;
        if (terminal || update.phase === "importing") row.pending = false;
        row.button.hidden = !row.cancel || row.pending;
        row.lastStatus =
            update.phase === "file-failed"
                ? PDF2zhHelperFactory.shortProgressError(message)
                : message;
        row.status.textContent = row.pending
            ? getString("operation-progress-cancelling")
            : row.lastStatus;
        if (update.phase === "file-failed") {
            row.status.title = message;
            row.button.hidden = row.button.disabled = false;
            row.button.textContent = getString("operation-progress-details");
        }
        const percentText =
            update.phase === "running" &&
            typeof update.percent === "number" &&
            update.percent > 0
                ? ` · ${Math.round(update.percent)}%`
                : "";
        this.summary.textContent =
            getString("operation-progress-summary", {
                args: { done: this.finishedFiles.size, total: this.total },
            }) + percentText;
    }

    complete({
        succeeded,
        partial,
        failed,
        cancelled,
        notSubmitted,
    }: BatchResult) {
        if (!this.summary || !this.host || !this.panel) return;
        this.summary.textContent = getString("operation-batch-completed", {
            args: {
                succeeded,
                partial,
                failed,
                cancelled,
                notSubmitted,
                kind:
                    notSubmitted > 0
                        ? "disconnected"
                        : partial > 0
                          ? "partial"
                          : cancelled > 0
                            ? "cancelled"
                            : failed > 0 && succeeded === 0
                              ? "failed"
                              : failed > 0
                                ? "mixed"
                                : "success",
            },
        });
        if (failed && this.dismiss) {
            this.dismiss.hidden = false;
            return;
        }
        Zotero.Promise.delay(8000).then(() => this.close());
    }

    close() {
        this.panel?.remove();
        if (this.host && !this.host.children.length) this.host.remove();
    }
}
