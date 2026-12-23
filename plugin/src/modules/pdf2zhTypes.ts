export enum PDFType {
    MONO = "mono",
    DUAL = "dual",
    MONO_CUT = "mono-cut",
    DUAL_CUT = "dual-cut",
    CROP_COMPARE = "crop-compare",
    COMPARE = "compare",
    ORIGIN_CUT = "origin-cut",
    ORIGIN = "origin",
    UNKNOWN = "unknown",
}

export type TranslationOutput = "mono" | "dual";

export interface TranslationInvocation {
    output: TranslationOutput;
    items: readonly Zotero.Item[];
    sourceWindow?: Window;
}

export interface WenyiOptions {
    prompt_genre?: "academic" | "literary";
    pipeline?: {
        book_understanding?: boolean;
        translation_mode?: "standard" | "three_draft_synthesis";
        polish?: boolean;
        review?: boolean;
        annotation_alignment?: boolean;
    };
    output?: {
        bilingual_order?: "target_first" | "source_first";
    };
    model?: {
        thinking?: boolean;
        reasoning_effort?: "low" | "high" | "max";
    };
}

export type AccountPoolSelection = (
    | { id: string; ids?: never }
    | { ids: string[]; id?: never }
) & { libraryId?: number; splitBatches: boolean };

export interface ServerConfig {
    layoutLibraryId?: number;
    accountPool?: AccountPoolSelection;
    // Next batch snapshot, including the selected provider when failover is off.
    failoverPlan?: import("./pdf2zhFailover").ProviderSnapshot[] | null;
    glossaryCsv?: string;
    recoverableJobs?: true;
    serverCapabilities?: import("./pdf2zhServerErrors").ServerCapabilities;
    serverUrl: string;
    threadNum: string;
    qps: string;
    poolSize: string;
    engine: string;
    service: string;
    next_service: string;

    skipLastPages: string;
    sourceLang: string;
    targetLang: string;
    // generate
    mono: string;
    dual: string;
    compare: string;

    // pdf1x专用配置
    babeldoc: string;
    skipSubsetFonts: string;
    fontFile: string;

    // pdf2x专用配置
    ocr: string;
    autoOcr: string;
    transFirst: string;
    noWatermark: string;
    fontFamily: string;
    typography?: string;
    dualMode: string;
    saveGlossary: string;
    disableGlossary: string;
    noDual: string;
    noMono: string;
    skipClean: string;
    disableRichTextTranslate: string;
    enhanceCompatibility: string;
    mathCompatibility?: string;
    translateTableText: string;
    tableMode?: import("./pdf2zhTableMode").TableMode | "";
    ignoreCache: string;
    onlyIncludeTranslatedPage: string;
    wenyi?: WenyiOptions;
}

export interface PDFOperationOptions {
    rename: boolean;
    openAfterProcess: boolean;
    renameStyle: string;
    renamePrefixLength: number;
    renameTemplate: string;
}

export interface TranslationQuality {
    outcome: "complete" | "partial" | "untranslated" | "no_content";
    translated: number;
    unresolved: number;
    pages: number[];
}

export interface TranslationTask {
    fileName: string;
    item: Zotero.Item;
    config: ServerConfig;
    endpoint: string;
}

export type ReportProgress = (update: FileProgressUpdate) => void;

export type FileOutcome =
    | "succeeded"
    | "partial"
    | "cancelled"
    | "notSubmitted";
export type BatchResult = Record<FileOutcome | "failed" | "total", number>;
export type RunFile = (
    task: TranslationTask,
    report: ReportProgress,
    isDisconnected: () => boolean,
) => Promise<FileOutcome>;

type FileProgressUpdate = {
    fileName: string;
    endpoint: string;
    percent?: number;
    detail?: string;
    cancel?: () => Promise<void>;
    cancelling?: boolean;
} & (
    | {
          phase:
              | "submitting"
              | "accepted"
              | "running"
              | "importing"
              | "file-done"
              | "file-cancelled"
              | "file-not-submitted";
      }
    | { phase: "file-partial"; quality: TranslationQuality }
    | {
          phase: "file-failed";
          error: import("./pdf2zhServerErrors").FileProcessingError;
      }
);

export type JobProgressUpdate = FileProgressUpdate & {
    current: number;
    total: number;
};
