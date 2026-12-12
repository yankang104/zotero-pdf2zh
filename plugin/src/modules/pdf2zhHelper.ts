import { getPref } from "../utils/prefs";
import { getString } from "../utils/locale";
import { version as pluginVersion } from "../../package.json";
import type { LLMApiProtocol } from "./llmApiManager";
import { FileProcessor } from "./pdf2zhFileProcessor";
import { tableModeFromPref, supportsTableMode } from "./pdf2zhTableMode";
import {
    needsDeepSeekFlashPatch,
    supportsDeepSeekFlashPatch,
} from "./pdf2zhDeepSeekFlash";
import { buildAttachmentTitle } from "./pdf2zhTitleFormat";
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
} from "./pdf2zhTypes";
import { loadLLMApisFromPrefs } from "./preferenceScript";
import { translationConfig, wenyiModelOptions } from "./wenyiConfig";
import axios from "axios";
import { readGlossaryFile } from "./pdf2zhGlossary";
import { supportsWenyi } from "./pdf2zhWenyiSupport";
import {
    ServerRequestError,
    errorMessage,
    fetchServerHealth,
    formatServerRequestError,
    normalizeServerAddress,
    probeServerHealth,
    withServerTransport,
} from "./pdf2zhServerErrors";
import {
    formatJobError,
    submitTask,
    waitForTask,
    type TaskProgress,
} from "./pdf2zhTaskClient";

const requestHealth = (url: string) =>
    axios.get(url, {
        timeout: 10_000,
        validateStatus: () => true,
        headers: { "Cache-Control": "no-cache" },
    });

export class PDF2zhHelperFactory {
    private static readonly MAX_RETRIES = 1;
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
        } catch (error) {
            ztoolkit.getGlobal("alert")(this.userFacingError(error));
            return;
        }
        const seenAttachments = new Set<number>();
        const tasks: Array<{
            fileName: string;
            item: Zotero.Item;
            config: ServerConfig;
            endpoint: string;
        }> = [];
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
                    config: { ...config },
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
            const checked = new Map<
                string,
                Awaited<ReturnType<typeof probeServerHealth>>
            >();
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
                task.config.serverUrl = normalizeServerAddress(
                    task.config.serverUrl,
                );
                let health = checked.get(task.config.serverUrl);
                if (!health) {
                    health = await probeServerHealth(
                        task.config.serverUrl,
                        requestHealth,
                    );
                    checked.set(task.config.serverUrl, health);
                }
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
            ztoolkit.log("Server preflight failed:", error);
            ztoolkit.getGlobal("alert")(this.userFacingError(error));
            return;
        }

        const progress = JobProgressPopup.open(
            tasks.map((task) => task.fileName),
        );
        const fileProcessor = FileProcessor.getInstance();
        try {
            const result = await fileProcessor.processBatch(tasks, (update) => {
                progress.updateFile(update);
            });
            progress.complete(
                result.succeeded,
                result.failed,
                result.cancelled,
            );
        } catch (error) {
            progress.complete(0, tasks.length);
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
        const action = getString("operation-action-translate");
        let text = "";
        switch (update.phase) {
            case "submitting":
                text = getString("operation-progress-submitting", {
                    args: { fileName: update.fileName },
                });
                break;
            case "accepted":
                text = getString("operation-progress-accepted", {
                    args: { fileName: update.fileName, action },
                });
                break;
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
                text = getString("operation-progress-running", {
                    args: {
                        fileName: update.fileName,
                        action,
                        suffix: parts.length ? ` · ${parts.join(" · ")}` : "",
                    },
                });
                break;
            }
            case "importing":
                text = getString("operation-progress-importing", {
                    args: { fileName: update.fileName },
                });
                break;
            case "file-done":
                text = getString("operation-progress-file-done", {
                    args: { fileName: update.fileName },
                });
                break;
            case "file-cancelled":
                text = getString("operation-progress-file-cancelled", {
                    args: { fileName: update.fileName },
                });
                break;
            case "file-failed":
                text = getString("operation-progress-file-failed", {
                    args: {
                        fileName: update.fileName,
                        message: this.shortProgressError(
                            update.error ||
                                getString("operation-error-unknown"),
                        ),
                    },
                });
                break;
        }
        return text;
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

    // 处理单个文件
    static async processSingleFile(
        params: {
            fileName: string; // 文件名
            item: Zotero.Item; // item
            config: ServerConfig; // serverConfig
            endpoint: string; // 请求类型
        },
        onProgress?: (
            update: Omit<JobProgressUpdate, "current" | "total">,
        ) => void,
    ): Promise<"cancelled" | void> {
        const { fileName, item, config, endpoint } = params; // config
        ztoolkit.log(
            `Processing Single File: ${fileName}, ServerConfig: ${config}`,
        );
        try {
            if (config.engine === "wenyi" && endpoint !== "translate") {
                throw new Error(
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
            await this.handleResponse(response, item, config);
            onProgress?.({ phase: "file-done", fileName, endpoint });
        } catch (error) {
            ztoolkit.log(`处理单个文件失败: ${fileName}, 错误: ${error}`);
            const message = this.userFacingError(error);
            onProgress?.({
                phase: "file-failed",
                fileName,
                endpoint,
                error: message,
            });
            // alert 是模态框: 超长引擎输出会把对话框撑满屏幕且难以关闭。
            const alertMessage =
                message.length > 500
                    ? `${message.slice(0, 500).trimEnd()}…\n\n${getString("operation-error-detail-truncated")}`
                    : message;
            ztoolkit.getGlobal("alert")(
                getString("operation-error-single-file", {
                    args: { fileName, message: alertMessage },
                }),
            );
            // FileProcessor owns batch success/failure accounting. Propagate the
            // error after showing the per-file message so a failed task is not
            // counted as success.
            throw error;
        }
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
            throw new Error(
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
        onProgress?: (
            update: Omit<JobProgressUpdate, "current" | "total">,
        ) => void,
    ) {
        const { recoverableJobs, serverCapabilities, ...requestConfig } =
            config;
        const requestBody: any = {
            fileName: fileData.fileName,
            fileContent: fileData.base64,
            ...requestConfig,
            // 新协议：Server 立刻返回 accepted + taskId，插件再轮询。
            // 没带这个标记的旧插件（含 DCC 4.0.3）会走 Server 同步返回 fileList。
            asyncJob: true,
        };
        let llmApiConfig = this.getActiveLLMApiConfig(
            config.engine === "wenyi"
                ? "deepseek"
                : config.engine === "pdf2zh"
                  ? config.service
                  : config.next_service,
        );
        if (config.engine === "wenyi") {
            if (
                llmApiConfig?.service !== "deepseek" ||
                typeof llmApiConfig.apiKey !== "string" ||
                !llmApiConfig.apiKey.trim()
            ) {
                throw new Error(
                    getString("operation-error-wenyi-key-required"),
                );
            }
            // Reuse only authentication and the two shared thinking controls.
            requestBody.wenyi = {
                ...config.wenyi,
                model: wenyiModelOptions(llmApiConfig.extraData),
            };
            llmApiConfig = {
                service: "deepseek",
                apiKey: llmApiConfig.apiKey.trim(),
            };
        }
        const apiType: LLMApiProtocol | undefined = llmApiConfig?.apiType;
        const usesCustomChat = apiType === "openai-compatible";
        const hasNativeProtocol = apiType && !usesCustomChat;
        const wantsNativeProtocol =
            hasNativeProtocol &&
            this.operationTranslatesPdf(endpoint, fileData.fileName);
        if (hasNativeProtocol && !wantsNativeProtocol) {
            // The Server validates the service even for PDF-only jobs.
            requestBody[
                config.engine === "pdf2zh" ? "service" : "next_service"
            ] = "bing";
            llmApiConfig = null;
        }
        if (wantsNativeProtocol && config.engine !== "pdf2zh_next") {
            throw new Error(
                getString("custom-service-protocol-engine-required"),
            );
        }
        const wantsTableMode =
            config.engine === "pdf2zh_next" && Boolean(config.tableMode);
        const wantsFlashPatch =
            config.engine === "pdf2zh_next" &&
            needsDeepSeekFlashPatch(llmApiConfig);
        if (
            wantsTableMode ||
            wantsFlashPatch ||
            usesCustomChat ||
            wantsNativeProtocol
        ) {
            const serverUrl = this.normalizeServerUrl(config.serverUrl);
            const capabilities =
                serverCapabilities ??
                (await fetchServerHealth(serverUrl, requestHealth)).data;
            if (usesCustomChat && capabilities.customServices !== true) {
                throw new Error(getString("custom-service-server-required"));
            }
            if (
                wantsNativeProtocol &&
                (!Array.isArray(capabilities.llmApiProtocols) ||
                    !capabilities.llmApiProtocols.includes(apiType))
            ) {
                throw new Error(
                    getString("custom-service-protocol-server-required"),
                );
            }
            if (wantsFlashPatch && !supportsDeepSeekFlashPatch(capabilities)) {
                throw new Error(getString("operation-error-flash-server"));
            }
            if (wantsTableMode && config.tableMode) {
                if (supportsTableMode(config.tableMode, capabilities)) {
                    this.tableFallbackNotices.delete(serverUrl);
                } else {
                    delete requestBody.tableMode;
                    if (!this.tableFallbackNotices.has(serverUrl)) {
                        this.tableFallbackNotices.add(serverUrl);
                        new ztoolkit.ProgressWindow(
                            getString("operation-progress-title"),
                            { closeOtherProgressWindows: false },
                        )
                            .createLine({
                                text: getString(
                                    "operation-table-native-fallback",
                                ),
                                type: "default",
                            })
                            .show();
                    }
                }
            } else {
                delete requestBody.tableMode;
            }
        } else {
            delete requestBody.tableMode;
        }
        // 如果有激活的 LLM API 配置，添加到请求中
        if (llmApiConfig) {
            requestBody.llm_api = llmApiConfig;
            ztoolkit.log("llmApiConfig", {
                service: llmApiConfig.service,
                model: llmApiConfig.model,
                apiUrl: llmApiConfig.apiUrl,
                apiKey: llmApiConfig.apiKey ? "********" : "",
                extraDataKeys: Object.keys(llmApiConfig.extraData || {}),
            });
        }
        return submitTask(
            { serverUrl: config.serverUrl, recoverableJobs },
            endpoint,
            requestBody,
            pluginVersion,
            {
                onWarnings: (payload) =>
                    this.notifyServerWarnings(payload, config),
                onAccepted: () =>
                    onProgress?.({
                        phase: "accepted",
                        fileName: fileData.fileName,
                        endpoint,
                    }),
                onRunning: ({ percent, message }) =>
                    onProgress?.({
                        phase: "running",
                        fileName: fileData.fileName,
                        endpoint,
                        percent,
                        detail: message,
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
            ztoolkit.log(`[server warning] ${warning}`);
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
    ) {
        ztoolkit.log("response", response);
        if (response.status === "accepted") {
            throw new Error(getString("operation-error-task-pending"));
        }
        if (response.status !== "success") {
            ztoolkit.log(`服务器返回错误: ${response.message}`);
            throw new Error(formatJobError(response));
        }
        if (
            !Array.isArray(response.fileList) ||
            response.fileList.length === 0
        ) {
            ztoolkit.log(`服务器返回的 fileList 不是数组`);
            throw new Error(getString("operation-error-no-files"));
        }
        const type = this.isTrue(config.mono) ? PDFType.MONO : PDFType.DUAL;
        const expected = this.isTrue(config.compare) ? PDFType.COMPARE : type;
        const fileList = response.fileList as unknown[];
        const matches = fileList.filter(
            (name): name is string =>
                typeof name === "string" && this.getFileType(name) === expected,
        );
        if (matches.length !== 1) {
            throw new Error(getString("operation-error-output-mismatch"));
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
            throw new Error(getString("operation-error-no-attachment"));
        }
        const filepath = attachItem.getFilePath();
        if (!filepath) {
            throw new Error(getString("operation-error-source-missing"));
        }
        if (!isPDFPath(filepath)) {
            throw new Error(getString("operation-error-not-pdf"));
        }
        if (!(await this.safeExists(filepath))) {
            throw new Error(getString("operation-error-source-missing"));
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
            throw new Error(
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
            throw new Error(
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

    static async writeTempPdf(bytes: Uint8Array): Promise<string> {
        // Keep the temp leaf ASCII-only. PathUtils.join/filename reject some
        // Docker paths and unicode names (e.g. "Shi 等 - test.pdf") with
        // NS_ERROR_FILE_UNRECOGNIZED_PATH on Windows. importFromFile later
        // copies this file into storage/ using fileBaseName, so the temp
        // name is only a transfer vehicle.
        const tempName = `pdf2zh-${Date.now()}-${Math.random()
            .toString(36)
            .slice(2, 10)}.pdf`;
        const tempPath = PathUtils.join(PathUtils.tempDir, tempName);
        await IOUtils.write(tempPath, bytes);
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

    static async attachFromLocalPath(params: {
        localPath: string;
        fileName: string;
        item: Zotero.Item;
        config: ServerConfig;
        options: PDFOperationOptions;
        type: string;
        attachKeys: Set<string>;
    }): Promise<boolean> {
        const { localPath, fileName, item, config, options, type, attachKeys } =
            params;
        if (!localPath) {
            return false;
        }
        const exists = await this.safeExists(localPath);
        if (!exists) {
            return false;
        }
        const service =
            config.engine == "pdf2zh" ? config.service : config.next_service;
        const bytes = await IOUtils.read(localPath);
        validatePDFBytes(bytes, fileName);
        const tempPath = await this.writeTempPdf(bytes);
        try {
            const attached = await this.addAttachment({
                item,
                filePath: tempPath,
                fileName,
                options,
                type,
                service,
                attachKeys,
            });
            if (attached) {
                ztoolkit.log(`已从本地路径添加附件: ${localPath}`);
            }
            return attached;
        } finally {
            try {
                await IOUtils.remove(tempPath);
            } catch (error) {
                ztoolkit.log(`清理临时文件失败: ${tempPath}`, error);
            }
        }
    }

    static async fetchAndAttachPDF(params: {
        fileName: string;
        config: ServerConfig;
        item: Zotero.Item;
        options: PDFOperationOptions;
        type: string;
        localPath?: string;
        outputDir?: string;
        retries?: number;
        attachKeys: Set<string>;
    }) {
        const { fileName, config, item, options, type } = params;
        const service =
            config.engine == "pdf2zh" ? config.service : config.next_service;
        let httpError: unknown;
        try {
            await this.retryOperation(
                async () => {
                    const bytes = await this.downloadTranslatedFile(
                        fileName,
                        config,
                    );
                    let tempPath: string | undefined;
                    try {
                        tempPath = await this.writeTempPdf(bytes);
                        const attached = await this.addAttachment({
                            item,
                            filePath: tempPath,
                            fileName,
                            options,
                            type,
                            service,
                            attachKeys: params.attachKeys,
                        });
                        if (!attached) {
                            throw new Error(
                                getString("operation-error-import-no-item"),
                            );
                        }
                        ztoolkit.log(`已通过 HTTP 添加文件: ${fileName}`);
                    } catch (error) {
                        throw new Error(
                            getString("operation-error-import-file", {
                                args: {
                                    fileName: this.storageLeafName(fileName),
                                    detail: errorMessage(error),
                                },
                            }),
                        );
                    } finally {
                        if (tempPath) {
                            try {
                                await IOUtils.remove(tempPath);
                            } catch (error) {
                                ztoolkit.log(
                                    `清理临时文件失败: ${tempPath}`,
                                    error,
                                );
                            }
                        }
                    }
                },
                params.retries ?? this.DOWNLOAD_MAX_RETRIES,
                this.RETRY_DELAY,
            );
            return;
        } catch (error) {
            httpError = error;
            ztoolkit.log(
                `下载或导入结果失败 ${fileName}，尝试本机路径:`,
                error,
            );
        }

        for (const localPath of this.localPathCandidates(
            fileName,
            params.localPath,
            params.outputDir,
        )) {
            try {
                const attached = await this.attachFromLocalPath({
                    localPath,
                    fileName,
                    item,
                    config,
                    options,
                    type,
                    attachKeys: params.attachKeys,
                });
                if (attached) {
                    return;
                }
            } catch (error) {
                ztoolkit.log(`本地路径导入失败 ${localPath}:`, error);
            }
        }

        throw httpError instanceof Error
            ? httpError
            : new Error(
                  getString("operation-error-import-file", {
                      args: {
                          fileName: this.storageLeafName(fileName),
                          detail: errorMessage(httpError),
                      },
                  }),
              );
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
            const typography = getPref("typography");
            if (typeof typography === "string" && typography.trim()) {
                config.typography = typography.trim();
            }
        }
        return translationConfig(config, getPref);
    }

    static getActiveLLMApiConfig(service: string): any {
        // 获取当前激活的 LLM API 配置
        loadLLMApisFromPrefs();
        if (!addon.data.llmApis?.map) {
            return null;
        }
        // 查找激活的配置
        for (const [key, llmApi] of addon.data.llmApis.map) {
            if (llmApi.activate && llmApi.service == service) {
                return {
                    service: llmApi.service,
                    model: llmApi.model,
                    apiKey: llmApi.apiKey,
                    apiType: llmApi.apiType,
                    configMode: "replace",
                    apiUrl: llmApi.apiUrl,
                    extraData: llmApi.extraData || {},
                };
            }
        }
        return null;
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

    // 重试机制
    static async retryOperation<T>(
        operation: () => Promise<T>,
        maxRetries: number = this.MAX_RETRIES,
        delay: number = this.RETRY_DELAY,
    ): Promise<T> {
        let lastError: Error;
        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
                return await operation();
            } catch (error) {
                lastError =
                    error instanceof Error ? error : new Error(String(error));
                if (attempt === maxRetries) {
                    throw lastError;
                }
                ztoolkit.log(
                    `操作失败，第 ${attempt} 次重试 (共 ${maxRetries} 次): ${lastError.message}`,
                );
                await new Promise((resolve) =>
                    setTimeout(resolve, delay * attempt),
                );
            }
        }
        throw lastError!;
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

/**
 * 让 Zotero 进度窗口重新按内容自适应高度。
 * Zotero 只在窗口创建/移动时 sizeToContent, 行文字增长(长文件名换行、
 * 错误信息追加)后窗口不会跟着长, 底部内容会被裁掉。
 */
function resizeProgressWindow(helper: any): void {
    try {
        const line = helper?.lines?.[0];
        const domWindow = (line as any)?._hbox?.ownerGlobal;
        if (domWindow?.sizeToContent) {
            domWindow.sizeToContent();
        }
    } catch {
        // 内部结构变化时静默跳过, 不影响翻译流程
    }
}

class JobProgressPopup {
    private static shared: {
        window: any;
        lineCount: number;
        batches: number;
        closeToken: number;
    } | null = null;

    private window: any;
    private summaryIdx: number;
    private fileIdx: number[];
    private total: number;
    private done = 0;
    private finishedFiles = new Set<number>();
    private enabled: boolean;

    static shouldShow(): boolean {
        const raw = getPref("showProgress");
        if (raw === undefined || raw === null || raw === "") {
            return true;
        }
        return PDF2zhHelperFactory.isTrue(raw);
    }

    static open(fileNames: string[]): JobProgressPopup {
        return new JobProgressPopup(fileNames);
    }

    private constructor(fileNames: string[]) {
        this.enabled = JobProgressPopup.shouldShow();
        this.total = fileNames.length;
        this.fileIdx = [];
        this.summaryIdx = 0;
        if (!this.enabled) {
            this.window = null;
            return;
        }
        const firstOpen = !JobProgressPopup.shared?.window;
        const shared = JobProgressPopup.ensureWindow();
        this.window = shared.window;
        shared.batches += 1;
        shared.closeToken += 1;
        this.summaryIdx = shared.lineCount;
        this.createLine({
            text: getString("operation-batch-started", {
                args: { count: this.total },
            }),
            type: "default",
            progress: 0,
        });
        this.fileIdx = fileNames.map((fileName) => {
            const idx = shared.lineCount;
            this.createLine({
                text: getString("operation-progress-waiting", {
                    args: { fileName },
                }),
                type: "default",
                progress: 0,
            });
            return idx;
        });
        if (firstOpen) {
            try {
                this.window.show();
            } catch (error) {
                ztoolkit.log("显示进度窗口失败:", error);
            }
        }
    }

    private static ensureWindow() {
        if (!JobProgressPopup.shared?.window) {
            const window = new ztoolkit.ProgressWindow(
                getString("operation-progress-title"),
                {
                    // 允许点击关闭: 防止异常路径下弹窗永驻且无法交互;
                    // 任务继续时后续更新会重新 show()。
                    closeOnClick: true,
                    closeTime: -1,
                    closeOtherProgressWindows: false,
                },
            );
            JobProgressPopup.shared = {
                window,
                lineCount: 0,
                batches: 0,
                closeToken: 0,
            };
        }
        return JobProgressPopup.shared;
    }

    private createLine(line: { text: string; type: string; progress: number }) {
        if (!this.window || !JobProgressPopup.shared) {
            return;
        }
        this.window.createLine(line);
        JobProgressPopup.shared.lineCount += 1;
        resizeProgressWindow(this.window);
    }

    private changeLine(
        idx: number,
        line: { text: string; type: string; progress: number },
    ) {
        if (!this.window) {
            return;
        }
        try {
            this.window.changeLine({ idx, ...line });
            this.window.show();
            resizeProgressWindow(this.window);
        } catch (error) {
            ztoolkit.log("更新进度窗口失败:", error);
        }
    }

    updateFile(update: JobProgressUpdate) {
        if (!this.enabled) {
            return;
        }
        const idx = this.fileIdx[update.current - 1];
        if (idx === undefined) {
            return;
        }
        const fileProgress = PDF2zhHelperFactory.jobProgressPercent({
            ...update,
            current: 1,
            total: 1,
        });
        this.changeLine(idx, {
            text: PDF2zhHelperFactory.formatJobProgressText(update),
            type:
                update.phase === "file-failed"
                    ? "error"
                    : update.phase === "file-done"
                      ? "success"
                      : "default",
            progress: fileProgress,
        });
        if (
            ["file-done", "file-failed", "file-cancelled"].includes(
                update.phase,
            )
        ) {
            if (!this.finishedFiles.has(update.current)) {
                this.finishedFiles.add(update.current);
                this.done = Math.min(this.total, this.done + 1);
            }
        }
        const overall = Math.min(
            99,
            Math.round(
                ((this.done +
                    (this.finishedFiles.has(update.current)
                        ? 0
                        : fileProgress / 100)) /
                    this.total) *
                    100,
            ),
        );
        const percentText =
            update.phase === "running" &&
            typeof update.percent === "number" &&
            update.percent > 0
                ? ` · ${Math.round(update.percent)}%`
                : "";
        this.changeLine(this.summaryIdx, {
            text:
                getString("operation-progress-summary", {
                    args: { done: this.done, total: this.total },
                }) + percentText,
            type: "default",
            progress: overall,
        });
    }

    complete(succeeded: number, failed: number, cancelled = 0) {
        if (!this.enabled) {
            return;
        }
        this.changeLine(this.summaryIdx, {
            text: getString("operation-batch-completed", {
                args: {
                    succeeded,
                    failed,
                    cancelled,
                    kind:
                        cancelled > 0
                            ? "cancelled"
                            : failed > 0 && succeeded === 0
                              ? "failed"
                              : failed > 0
                                ? "mixed"
                                : "success",
                },
            }),
            type:
                failed > 0 && succeeded === 0 && cancelled === 0
                    ? "error"
                    : failed > 0 || cancelled > 0
                      ? "default"
                      : "success",
            progress: 100,
        });
        const shared = JobProgressPopup.shared;
        if (!shared) {
            return;
        }
        shared.batches = Math.max(0, shared.batches - 1);
        if (shared.batches > 0) {
            return;
        }
        const token = ++shared.closeToken;
        Zotero.Promise.delay(8000).then(() => {
            if (
                !JobProgressPopup.shared ||
                JobProgressPopup.shared.closeToken !== token ||
                JobProgressPopup.shared.batches > 0
            ) {
                return;
            }
            try {
                JobProgressPopup.shared.window?.close();
            } catch (error) {
                ztoolkit.log("关闭进度窗口失败:", error);
            }
            JobProgressPopup.shared = null;
        });
    }
}
