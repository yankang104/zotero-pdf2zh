import { FileProcessingError, isConnectionFailure } from "./pdf2zhServerErrors";
import type {
    BatchResult,
    JobProgressUpdate,
    ReportProgress,
    RunFile,
    TranslationTask,
} from "./pdf2zhTypes";

export class FileProcessor {
    private static instance: FileProcessor;
    private eventListeners: Array<(event: string, data: any) => void> = [];

    static getInstance(): FileProcessor {
        if (!FileProcessor.instance) {
            FileProcessor.instance = new FileProcessor();
        }
        return FileProcessor.instance;
    }
    addEventListener(listener: (event: string, data: any) => void) {
        this.eventListeners.push(listener);
        return () => {
            this.eventListeners = this.eventListeners.filter(
                (candidate) => candidate !== listener,
            );
        };
    }

    private emit(event: string, data: any) {
        [...this.eventListeners].forEach((listener) => {
            try {
                listener(event, data);
            } catch (error) {
                ztoolkit.log(`事件监听器错误:`, error);
            }
        });
    }

    // 批量处理文件
    async processBatch(
        tasks: TranslationTask[],
        runFile: RunFile,
        onProgress?: (update: JobProgressUpdate) => void,
        isSkipped?: (index: number) => boolean,
        concurrency: unknown = 1,
    ): Promise<BatchResult> {
        this.emit("batchStarted", { totalTasks: tasks.length });
        const result = {
            total: tasks.length,
            succeeded: 0,
            partial: 0,
            failed: 0,
            cancelled: 0,
        };
        let disconnected = false;
        let cursor = 0;
        const processFile = async (index: number) => {
            const task = tasks[index];
            const report: ReportProgress = (update) => {
                onProgress?.({
                    ...update,
                    current: index + 1,
                    total: tasks.length,
                });
            };
            if (disconnected || isSkipped?.(index)) {
                result.cancelled++;
                report({
                    phase: disconnected
                        ? "file-not-submitted"
                        : "file-cancelled",
                    fileName: task.fileName,
                    endpoint: task.endpoint,
                });
                return;
            }
            try {
                const outcome = await runFile(task, report);
                result[outcome]++;
            } catch (error) {
                if (!(error instanceof FileProcessingError)) throw error;
                disconnected ||= isConnectionFailure(error, true);
                result.failed++;
                report({
                    phase: "file-failed",
                    fileName: task.fileName,
                    endpoint: task.endpoint,
                    error,
                });
            }
        };
        const worker = async () => {
            while (cursor < tasks.length) {
                try {
                    await processFile(cursor++);
                } catch (error) {
                    cursor = tasks.length;
                    throw error;
                }
            }
        };
        const slots =
            typeof concurrency === "number" && Number.isInteger(concurrency)
                ? Math.max(1, Math.min(8, concurrency))
                : 1;
        const workers = await Promise.allSettled(
            Array.from({ length: Math.min(tasks.length, slots) }, worker),
        );
        for (const outcome of workers) {
            if (outcome.status === "rejected") throw outcome.reason;
        }
        this.emit("batchCompleted", result);
        return result;
    }
}
