import { getPref, setPref } from "../utils/prefs";
import { getString } from "../utils/locale";
import { version as pluginVersion } from "../../package.json";
import type { ProviderSnapshot } from "./pdf2zhFailover";
import { getActiveProvider, getProviderCandidates } from "./llmApiPreferences";
import { buildPdfRequest, checkProviders } from "./pdf2zhRequest";
import { isPoolCatalog, poolIds, poolIssue, poolSelection } from "./pdf2zhPool";
import { sourcePages } from "./errorCatalog";
import { FileProcessor } from "./pdf2zhFileProcessor";
import { tableModeFromPref } from "./pdf2zhTableMode";
import {
    buildAttachmentTitle,
    extractServiceFromAttachmentTitle,
} from "./pdf2zhTitleFormat";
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
    TranslationOutput,
    TranslationTask,
    FileOutcome,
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
    formatFailover,
    formatJobError,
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

interface AttachmentRequest {
    fileName: string;
    preservedService?: string;
    localPath?: string;
    outputDir?: string;
    config: ServerConfig;
    item: Zotero.Item;
    options: PDFOperationOptions;
    type: string;
    attachKeys: Set<string>;
}

export class PDF2zhHelperFactory {
    private static readonly imports = new Map<number, Promise<void>>();
    private static readonly RETRY_DELAY = 2000; // 2秒
    // 下载/补拉附件可以多试几次：文件往往已经在 translated 目录里了。
    private static readonly DOWNLOAD_MAX_RETRIES = 3;
    private static readonly tableFallbackNotices = new Set<string>();
    // server 提示「复用了磁盘上保存的 API Key」时只弹一次，避免批量翻译刷屏。
    private static readonly serverWarningsShown = new Set<string>();

    // **** 由hooks.ts调用, main entries *****
    static async processWorker(output: TranslationOutput) {
        const endpoint = "translate";
        const pane = ztoolkit.getGlobal("ZoteroPane");
        const selectedItems = pane.getSelectedItems();
        if (selectedItems.length == 0) {
            ztoolkit.getGlobal("alert")(
                getString("operation-error-no-selection"),
            );
            return;
        }
        let config: ServerConfig;
        try {
            config = this.getServerConfig(output);
            config.failoverPlan = this.snapshotProviders(config);
        } catch (error) {
            ztoolkit.getGlobal("alert")(this.userFacingError(error));
            return;
        }
        const seenAttachments = new Set<number>();
        const tasks: TranslationTask[] = [];
        for (const item of selectedItems) {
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
                ztoolkit.getGlobal("alert")(this.userFacingError(error));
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
                fallbackAlert: ztoolkit.getGlobal("alert"),
            });
            return;
        }

        const progress = JobProgressPopup.open(
            tasks.map((task) => task.fileName),
            config.serverUrl,
        );
        const fileProcessor = FileProcessor.getInstance();
        try {
            const result = await fileProcessor.processBatch(
                tasks,
                (task, report) => this.processSingleFile(task, report),
                (update) => progress.updateFile(update),
                (index) => progress.startFile(index),
                config.accountPool
                    ? tasks[0].config.serverCapabilities?.maxConcurrentJobs
                    : 1,
            );
            progress.complete(result);
        } catch (error) {
            progress.close();
            throw error;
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

    // 处理单个文件
    static async processSingleFile(
        { fileName, item, config, endpoint }: TranslationTask,
        onProgress?: ReportProgress,
    ): Promise<FileOutcome> {
        if (config.engine === "wenyi" && endpoint !== "translate") {
            throw new FileProcessingError(
                getString("operation-error-wenyi-translate-only"),
            );
        }
        const fileData = await this.prepareFileData(item);
        onProgress?.({ phase: "submitting", fileName, endpoint });
        const response = await this.sendRequest(
            fileData,
            config,
            endpoint,
            onProgress,
        );
        if (response.status === "cancelled") {
            onProgress?.({ phase: "file-cancelled", fileName, endpoint });
            return "cancelled";
        }
        onProgress?.({ phase: "importing", fileName, endpoint });
        let preservedService: string | undefined;
        if (
            endpoint !== "translate" &&
            this.getFileType(fileName) !== PDFType.ORIGIN
        ) {
            const parent =
                item.isAttachment() && item.parentItemID
                    ? Zotero.Items.get(item.parentItemID)
                    : null;
            preservedService = extractServiceFromAttachmentTitle(
                String(item.getField("title")),
                parent
                    ? [
                          String(parent.getField("title")),
                          String(parent.getField("shortTitle")),
                      ]
                    : [],
            );
        }
        // The same parent can occur in several selections or concurrent batches.
        const parent = item.parentItemID || item.id;
        const previous = this.imports.get(parent) ?? Promise.resolve();
        const current = previous
            .catch(() => {})
            .then(() =>
                this.handleResponse(response, item, config, preservedService),
            );
        this.imports.set(parent, current);
        try {
            await current;
        } finally {
            if (this.imports.get(parent) === current)
                this.imports.delete(parent);
        }
        const detail = formatFailover(response.failover, true);
        if (response.quality?.outcome === "partial") {
            onProgress?.({
                phase: "file-partial",
                fileName,
                endpoint,
                quality: response.quality,
                detail,
            });
            return "partial";
        }
        onProgress?.({ phase: "file-done", fileName, endpoint, detail });
        return "succeeded";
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

    static async handleResponse(
        response: any,
        item: Zotero.Item,
        config: ServerConfig,
        preservedService?: string,
    ) {
        if (response.status === "accepted") {
            throw new FileProcessingError(
                getString("operation-error-task-pending"),
            );
        }
        if (response.status !== "success") {
            throw new FileProcessingError(formatJobError(response));
        }
        if (
            !Array.isArray(response.fileList) ||
            response.fileList.length === 0
        ) {
            ztoolkit.log(`服务器返回的 fileList 不是数组`);
            throw new FileProcessingError(
                getString("operation-error-no-files"),
            );
        }
        const type = this.isTrue(config.mono) ? PDFType.MONO : PDFType.DUAL;
        const expected = this.isTrue(config.compare) ? PDFType.COMPARE : type;
        const fileList = response.fileList as unknown[];
        const matches = fileList.filter(
            (name): name is string =>
                typeof name === "string" && this.getFileType(name) === expected,
        );
        if (matches.length !== 1) {
            throw new FileProcessingError(
                getString("operation-error-output-mismatch"),
            );
        }
        const [fileName] = matches;
        const filePath = Array.isArray(response.filePaths)
            ? response.filePaths[fileList.indexOf(fileName)]
            : undefined;
        await this.fetchAndAttachPDF({
            fileName,
            config,
            item,
            type,
            options: this.getPDFOptions(type),
            localPath: typeof filePath === "string" ? filePath : "",
            outputDir:
                typeof response.outputDir === "string"
                    ? response.outputDir
                    : "",
            attachKeys: new Set(),
            preservedService,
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
        config: ServerConfig,
    ): Promise<Uint8Array> {
        const url = this.translatedFileUrl(config.serverUrl, fileName);
        const buffer = await withServerTransport(
            config.serverUrl,
            "download",
            async () => {
                const response = await fetch(url, { method: "GET" });
                if (!response.ok) {
                    throw new ServerRequestError(
                        "http",
                        config.serverUrl,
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
                    args: { fileName: this.storageLeafName(fileName) },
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
                        fileName: this.storageLeafName(fileName),
                        detail: errorMessage(error),
                    },
                }),
            );
        }
        return bytes;
    }

    static storageLeafName(fileName: string): string {
        const leaf = String(fileName || "")
            .replace(/^.*[/\\]/, "")
            .replace(/^job-[0-9a-f]{32}\./, "")
            .trim();
        return leaf || "translated.pdf";
    }

    static storageFileBaseName(fileName: string): string {
        const leaf = this.storageLeafName(fileName);
        return leaf.replace(/\.pdf$/i, "") || leaf;
    }

    static safeStorageLeafName(fileName: string): string {
        const leaf = this.storageLeafName(fileName);
        // Preserve the translated filename structure and semantic suffixes;
        // only cross-platform-invalid characters are normalized by Zotero.
        return Zotero.File.getValidFileName(leaf) || "translated.pdf";
    }

    private static importError(fileName: string, error: unknown) {
        return new FileProcessingError(
            getString("operation-error-import-file", {
                args: {
                    fileName: this.storageLeafName(fileName),
                    detail: errorMessage(error),
                },
            }),
        );
    }

    static async writeTempPdf(
        bytes: Uint8Array,
        fileName: string,
    ): Promise<string> {
        // Keep the temp leaf ASCII-only. PathUtils.join/filename reject some
        // Docker paths and unicode names (e.g. "Shi 等 - test.pdf") with
        // NS_ERROR_FILE_UNRECOGNIZED_PATH on Windows. importFromFile later
        // copies this file into storage/ using fileBaseName, so the temp
        // name is only a transfer vehicle.
        const tempName = `pdf2zh-${Date.now()}-${Math.random()
            .toString(36)
            .slice(2, 10)}.pdf`;
        const tempPath = PathUtils.join(PathUtils.tempDir, tempName);
        await IOUtils.write(tempPath, bytes).catch((error) => {
            throw this.importError(fileName, error);
        });
        return tempPath;
    }

    static localPathCandidates(
        fileName: string,
        localPath?: string,
        outputDir?: string,
    ): string[] {
        const candidates = [localPath || ""];
        if (outputDir) {
            try {
                candidates.push(PathUtils.join(outputDir, fileName));
            } catch (error) {
                ztoolkit.log(
                    `拼接本地输出路径失败: ${outputDir} / ${fileName}`,
                    error,
                );
            }
        }
        return candidates.filter(
            (path, index, all) => path && all.indexOf(path) === index,
        );
    }

    private static async importPdfBytes(
        bytes: Uint8Array,
        params: AttachmentRequest,
    ) {
        const { fileName, config, item, options, type, attachKeys } = params;
        const tempPath = await this.writeTempPdf(bytes, fileName);
        try {
            const attached = await this.addAttachment({
                item,
                filePath: tempPath,
                fileName,
                options,
                type,
                service:
                    params.preservedService ||
                    (config.engine === "pdf2zh"
                        ? config.service
                        : config.next_service),
                attachKeys,
            });
            if (!attached) {
                throw this.importError(
                    fileName,
                    getString("operation-error-import-no-item"),
                );
            }
        } finally {
            try {
                await IOUtils.remove(tempPath);
            } catch (error) {
                ztoolkit.log(`清理临时文件失败: ${tempPath}`, error);
            }
        }
    }

    static async attachFromLocalPath(
        params: AttachmentRequest,
    ): Promise<boolean> {
        const { fileName, localPath, outputDir } = params;
        let readError: FileProcessingError | undefined;
        for (const path of this.localPathCandidates(
            fileName,
            localPath,
            outputDir,
        )) {
            if (!(await this.safeExists(path))) continue;
            let bytes: Uint8Array;
            try {
                bytes = await IOUtils.read(path);
                validatePDFBytes(bytes, fileName);
            } catch (error) {
                readError = this.importError(fileName, error);
                continue;
            }
            await this.importPdfBytes(bytes, params);
            return true;
        }
        if (readError) throw readError;
        return false;
    }

    static async fetchAndAttachPDF(
        params: AttachmentRequest & { retries?: number },
    ) {
        const { fileName, config } = params;
        const attempts = params.retries ?? this.DOWNLOAD_MAX_RETRIES;
        let bytes: Uint8Array;
        for (let attempt = 1; ; attempt++) {
            try {
                bytes = await this.downloadTranslatedFile(fileName, config);
                break;
            } catch (error) {
                if (!(error instanceof FileProcessingError)) throw error;
                if (attempt >= attempts) {
                    if (await this.attachFromLocalPath(params)) return;
                    throw error;
                }
                ztoolkit.log(`下载失败，第 ${attempt} 次重试: ${fileName}`);
                await new Promise((resolve) =>
                    setTimeout(resolve, this.RETRY_DELAY * attempt),
                );
            }
        }
        await this.importPdfBytes(bytes, params);
    }

    static async addAttachment(params: {
        item: Zotero.Item;
        filePath: string; // 文件路径(已经保存到Zotero临时文件夹)
        fileName: string;
        options: PDFOperationOptions; // PDF(rename, open)
        type: string; // PDF处理类型(用于短标题)
        service: string; // 服务(用于短标题)
        attachKeys: Set<string>;
    }): Promise<boolean> {
        const { item, filePath, fileName, options, type, service, attachKeys } =
            params;
        const parentItemID = this.getParentItemID(item); // 如果本身就是parent条目, 那么会返回id.item
        let targetItem = item;
        if (item.isAttachment() && parentItemID) {
            targetItem = Zotero.Items.get(parentItemID);
        }
        // Server filenames may be valid on Linux/Docker but invalid on the
        // Zotero host (notably Windows). Sanitize using Zotero's own rules
        // before using the name in storage or as the attachment title.
        const leafName = this.safeStorageLeafName(fileName);
        // 标题格式 (#310): 短标题 / 标题前缀-年份 / 完整标题 / 自定义模板。
        const newTitle = buildAttachmentTitle({
            title: targetItem.getField("title") || "",
            shortTitle: targetItem.getField("shortTitle") || "",
            firstCreator: targetItem.getField("firstCreator") || "",
            date: targetItem.getField("date") || "",
            service,
            type,
            style: getPref("renameStyle")?.toString() || "shortTitle",
            prefixLength: Number(getPref("renamePrefixLength")) || 20,
            template: getPref("renameTemplate")?.toString() || "",
        });
        const attachKey = `${parentItemID ?? "none"}::${service}::${type}::${leafName}`;
        if (attachKeys.has(attachKey)) {
            ztoolkit.log(`跳过本轮重复附件: ${newTitle}`);
            return true;
        }
        // parentItemID and collections cannot both be provided.
        // fileBaseName is the storage leaf without extension; title is only
        // the Zotero item display name. The storage name keeps translated/'s
        // naming format after cross-platform-invalid characters are normalized.
        const attachment = await Zotero.Attachments.importFromFile({
            file: filePath,
            parentItemID: parentItemID == undefined ? undefined : parentItemID,
            libraryID: item.libraryID,
            collections:
                parentItemID == undefined
                    ? this.getCollections(item)
                    : undefined,
            fileBaseName: this.storageFileBaseName(leafName),
            title: options.rename ? newTitle : leafName,
        }).catch((error) => {
            // Zotero reports library failures as Error across the sandbox boundary.
            if (error.name !== "Error") throw error;
            throw this.importError(fileName, error);
        });
        if (!attachment?.id) {
            ztoolkit.log(`importFromFile 未返回附件: ${newTitle}`);
            return false;
        }
        attachKeys.add(attachKey);
        if (options.openAfterProcess) {
            try {
                Zotero.Reader.open(attachment.id);
            } catch (error) {
                ztoolkit.log(
                    `附件已添加，但打开阅读器失败: ${newTitle}`,
                    error,
                );
            }
        }
        return true;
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

    // 获取item的 partent itemID
    static getParentItemID(item: Zotero.Item): number | undefined {
        let ID;
        if (item.isAttachment()) {
            const parentItemID = item.parentItemID;
            ID =
                parentItemID != null && parentItemID !== false
                    ? parentItemID
                    : undefined;
        } else {
            ID = item.id;
        }
        return ID;
    }

    // 获取item对应的分类(collections)
    static getCollections(item: Zotero.Item): number[] | undefined {
        const collections = item.getCollections();
        return collections.length > 0 ? [collections[0]] : undefined;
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

    static open(fileNames: string[], serverUrl: string): JobProgressPopup {
        return new JobProgressPopup(fileNames, serverUrl);
    }

    private constructor(
        fileNames: string[],
        private readonly serverUrl: string,
    ) {
        this.total = fileNames.length;
        if (!JobProgressPopup.shouldShow()) return;
        const doc = ztoolkit.getGlobal("window").document;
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
                ztoolkit.getGlobal("alert")(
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
            ztoolkit.getGlobal("alert")(`${update.fileName}\n${message}`);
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
                    fallbackAlert: ztoolkit.getGlobal("alert"),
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

    complete({ succeeded, partial, failed, cancelled }: BatchResult) {
        if (!this.summary || !this.host || !this.panel) return;
        this.summary.textContent = getString("operation-batch-completed", {
            args: {
                succeeded,
                partial,
                failed,
                cancelled,
                kind:
                    partial > 0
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
