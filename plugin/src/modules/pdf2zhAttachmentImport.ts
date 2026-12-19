import { getString } from "../utils/locale";
import { classifyPDFFileName, validatePDFBytes } from "./pdf2zhAttachmentUtils";
import { FileProcessingError, errorMessage } from "./pdf2zhServerErrors";
import type { TaskPayload } from "./pdf2zhTaskClient";
import {
    buildAttachmentTitle,
    extractServiceFromAttachmentTitle,
} from "./pdf2zhTitleFormat";
import {
    PDFType,
    type PDFOperationOptions,
    type TranslationTask,
} from "./pdf2zhTypes";

interface AttachmentOperations {
    getPDFOptions(type: PDFType): PDFOperationOptions;
    downloadTranslatedFile(
        fileName: string,
        serverUrl: string,
    ): Promise<Uint8Array>;
    safeExists(path: string): Promise<boolean>;
    importFromFile: typeof Zotero.Attachments.importFromFile;
}

interface AttachmentRequest {
    fileName: string;
    localPath?: string;
    outputDir?: string;
    serverUrl: string;
    service: string;
    item: Zotero.Item;
    options: PDFOperationOptions;
    type: PDFType;
}

export function storageLeafName(fileName: string): string {
    const leaf = String(fileName || "")
        .replace(/^.*[/\\]/, "")
        .replace(/^job-[0-9a-f]{32}\./, "")
        .trim();
    return leaf || "translated.pdf";
}

export class AttachmentImporter {
    private readonly imports = new Map<number, Promise<void>>();
    private readonly retryDelay = 2000;
    private readonly downloadAttempts = 3;

    constructor(private readonly operations: AttachmentOperations) {}

    async importTranslatedAttachments(
        task: TranslationTask,
        response: TaskPayload,
    ) {
        const { item } = task;
        const parent = item.parentItemID || item.id;
        const previous = this.imports.get(parent);
        const write = () => this.importResult(task, response);
        const current = previous ? previous.then(write, write) : write();
        this.imports.set(parent, current);
        try {
            await current;
        } finally {
            if (this.imports.get(parent) === current)
                this.imports.delete(parent);
        }
    }

    private async importResult(
        { item, fileName: sourceName, config, endpoint }: TranslationTask,
        response: TaskPayload,
    ) {
        const { fileList, filePaths, outputDir } = response;
        if (!Array.isArray(fileList) || fileList.length === 0) {
            throw new FileProcessingError(
                getString("operation-error-no-files"),
            );
        }
        const type = config.mono === "true" ? PDFType.MONO : PDFType.DUAL;
        const expected = config.compare === "true" ? PDFType.COMPARE : type;
        const matches = new Set(
            fileList.filter(
                (name): name is string =>
                    typeof name === "string" &&
                    classifyPDFFileName(name) === expected,
            ),
        );
        if (matches.size !== 1) {
            throw new FileProcessingError(
                getString("operation-error-output-mismatch"),
            );
        }
        const [fileName] = matches;
        const filePath = Array.isArray(filePaths)
            ? filePaths[fileList.indexOf(fileName)]
            : undefined;
        let preservedService: string | undefined;
        if (
            endpoint !== "translate" &&
            classifyPDFFileName(sourceName) !== PDFType.ORIGIN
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
        await this.fetchAndAttachPDF({
            fileName,
            item,
            type,
            serverUrl: config.serverUrl,
            service:
                preservedService ||
                (config.engine === "pdf2zh"
                    ? config.service
                    : config.next_service),
            options: this.operations.getPDFOptions(type),
            localPath: typeof filePath === "string" ? filePath : undefined,
            outputDir: typeof outputDir === "string" ? outputDir : undefined,
        });
    }

    private storageFileBaseName(fileName: string): string {
        const leaf = storageLeafName(fileName);
        return leaf.replace(/\.pdf$/i, "") || leaf;
    }

    private safeStorageLeafName(fileName: string): string {
        const leaf = storageLeafName(fileName);
        return Zotero.File.getValidFileName(leaf) || "translated.pdf";
    }

    private importError(fileName: string, error: unknown) {
        return new FileProcessingError(
            getString("operation-error-import-file", {
                args: {
                    fileName: storageLeafName(fileName),
                    detail: errorMessage(error),
                },
            }),
        );
    }

    private async writeTempPdf(
        bytes: Uint8Array,
        fileName: string,
    ): Promise<string> {
        const tempName = `pdf2zh-${Date.now()}-${Math.random()
            .toString(36)
            .slice(2, 10)}.pdf`;
        const tempPath = PathUtils.join(PathUtils.tempDir, tempName);
        await IOUtils.write(tempPath, bytes).catch((error) => {
            throw this.importError(fileName, error);
        });
        return tempPath;
    }

    private localPathCandidates(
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

    private async importPdfBytes(bytes: Uint8Array, params: AttachmentRequest) {
        const { fileName } = params;
        const tempPath = await this.writeTempPdf(bytes, fileName);
        try {
            const attached = await this.addAttachment(params, tempPath);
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

    private async attachFromLocalPath(
        params: AttachmentRequest,
    ): Promise<boolean> {
        const { fileName, localPath, outputDir } = params;
        let readError: FileProcessingError | undefined;
        for (const path of this.localPathCandidates(
            fileName,
            localPath,
            outputDir,
        )) {
            if (!(await this.operations.safeExists(path))) continue;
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

    private async fetchAndAttachPDF(params: AttachmentRequest) {
        const { fileName, serverUrl } = params;
        let bytes: Uint8Array;
        for (let attempt = 1; ; attempt++) {
            try {
                bytes = await this.operations.downloadTranslatedFile(
                    fileName,
                    serverUrl,
                );
                break;
            } catch (error) {
                if (!(error instanceof FileProcessingError)) throw error;
                if (attempt >= this.downloadAttempts) {
                    if (await this.attachFromLocalPath(params)) return;
                    throw error;
                }
                ztoolkit.log(`下载失败，第 ${attempt} 次重试: ${fileName}`);
                await new Promise((resolve) =>
                    setTimeout(resolve, this.retryDelay * attempt),
                );
            }
        }
        await this.importPdfBytes(bytes, params);
    }

    private async addAttachment(
        params: AttachmentRequest,
        filePath: string,
    ): Promise<boolean> {
        const { item, fileName, options, type, service } = params;
        const parentItemID = this.getParentItemID(item);
        let targetItem = item;
        if (item.isAttachment() && parentItemID) {
            targetItem = Zotero.Items.get(parentItemID);
        }
        const leafName = this.safeStorageLeafName(fileName);
        const newTitle = buildAttachmentTitle({
            title: targetItem.getField("title") || "",
            shortTitle: targetItem.getField("shortTitle") || "",
            firstCreator: targetItem.getField("firstCreator") || "",
            date: targetItem.getField("date") || "",
            service,
            type,
            style: options.renameStyle,
            prefixLength: options.renamePrefixLength,
            template: options.renameTemplate,
        });
        const attachment = await this.operations
            .importFromFile({
                file: filePath,
                parentItemID,
                libraryID: item.libraryID,
                collections:
                    parentItemID == undefined
                        ? this.getCollections(item)
                        : undefined,
                fileBaseName: this.storageFileBaseName(leafName),
                title: options.rename ? newTitle : leafName,
            })
            .catch((error) => {
                if (error.name !== "Error") throw error;
                throw this.importError(fileName, error);
            });
        if (!attachment?.id) {
            ztoolkit.log(`importFromFile 未返回附件: ${newTitle}`);
            return false;
        }
        if (options.openAfterProcess) {
            try {
                await Zotero.Reader.open(attachment.id);
            } catch (error) {
                ztoolkit.log(
                    `附件已添加，但打开阅读器失败: ${newTitle}`,
                    error,
                );
            }
        }
        return true;
    }

    private getParentItemID(item: Zotero.Item): number | undefined {
        if (!item.isAttachment()) return item.id;
        return item.parentItemID || undefined;
    }

    private getCollections(item: Zotero.Item): number[] | undefined {
        const collections = item.getCollections();
        return collections.length > 0 ? [collections[0]] : undefined;
    }
}
