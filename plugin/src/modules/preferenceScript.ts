import { titlePrefixOf } from "./pdf2zhTitleFormat";
import { failoverCandidates, rpmServices } from "./pdf2zhFailover";
import { resolveApiBaseUrl } from "./llmApiUrl";
import { config, version as pluginVersion } from "../../package.json";
import { setPref, getPref } from "../utils/prefs";
import {
    llmApiManager,
    LLMApiData,
    createLLMApiFromFormData,
    emptyLLMApi,
    formatExtraDataForDisplay,
} from "./llmApiManager";
import {
    ensureLLMApiCache,
    loadLLMApisFromPrefs,
    pinLLMApi,
    removeLLMApis,
    saveLLMApi,
    toggleLLMApi,
} from "./llmApiPreferences";
import axios from "axios";
import { clearSavedServerCredentials } from "./credentialClear";
import {
    wenyiBilingualOrder,
    wenyiPipelineOptions,
    wenyiPromptGenre,
} from "./wenyiConfig";
import { getString } from "../utils/locale";
import { readGlossaryFile } from "./pdf2zhGlossary";
import {
    isPoolCatalog,
    poolIds,
    poolIssue,
    type PoolDescription,
} from "./pdf2zhPool";
import {
    ServerRequestError,
    errorMessage,
    formatServerRequestError,
    discoverLocalServerHealth,
    fetchPoolCatalog,
    readLocalPortDiscoveryFile,
    normalizeServerAddress,
    isLoopbackServer,
    showActionableErrorDialog,
} from "./pdf2zhServerErrors";

const PREF_UI_TEXT = {
    zh: {
        invalidFont: "文件类型无效，请选择 .ttf、.otf、.woff 或 .woff2 文件。",
        colService: "服务",
        colModel: "模型",
        colApiUrl: "API URL",
        colApiKey: "API Key",
        colActivate: "状态",
        enabled: "已激活",
        disabled: "未激活",
        empty: "还没有服务配置，点击下方「新增」添加。",
        apiCount: (count: number) => `${count} 项配置`,
        colExtraData: "额外参数",
        connectionTitle: "Server 连接检查",
        pending: "正在检查…",
        connected: "连接正常",
        failed: "连接失败",
        credentialClearTitle: "服务器密钥清理失败",
        credentialClearFailed: (failed: string[], total: number) =>
            `已删除本地配置。${total} 个服务中，有 ${failed.length} 个未能确认服务器密钥已清除（${failed.join("、")}）。服务器仍可能使用这些密钥，请检查服务器地址、日志和配置文件。`,
        checking: "正在检查 Server 连接...",
        successLine: (version: string) => `✓ 连接成功！Server 版本: ${version}`,
        successAlert: (url: string, version: string) =>
            `✓ 连接成功！\n\nServer 地址: ${url}\nServer 版本: ${version}\n状态: 正常运行`,
    },
    en: {
        invalidFont:
            "Invalid file type. Select a .ttf, .otf, .woff, or .woff2 file.",
        colService: "Service",
        colModel: "Model",
        colApiUrl: "API URL",
        colApiKey: "API Key",
        colActivate: "Status",
        enabled: "Active",
        disabled: "Inactive",
        empty: "No configurations yet. Click Add to create one.",
        apiCount: (count: number) =>
            `${count} configuration${count === 1 ? "" : "s"}`,
        colExtraData: "Extra Parameters",
        connectionTitle: "Server Connection Check",
        pending: "Checking…",
        connected: "Connected",
        failed: "Connection failed",
        credentialClearTitle: "Server Key Cleanup Failed",
        credentialClearFailed: (failed: string[], total: number) =>
            `Local settings were removed. The server did not confirm key removal for ${failed.length} of ${total} services (${failed.join(", ")}). It may still use those keys. Check the server address, logs and configuration file.`,
        checking: "Checking Server connection...",
        successLine: (version: string) =>
            `✓ Connected. Server version: ${version}`,
        successAlert: (url: string, version: string) =>
            `✓ Connected successfully.\n\nServer: ${url}\nVersion: ${version}\nStatus: Running`,
    },
} as const;

const SERVICE_PREFS_BY_ENGINE = {
    pdf2zh: "service",
    pdf2zh_next: "next_service",
} as const;

type ServiceMenuSnapshot = ReadonlyMap<string, ReadonlySet<string>>;

function preferenceUiLanguage(): "zh" | "en" {
    const locale = String(Zotero.locale || "en-US").toLowerCase();
    return locale.startsWith("zh") ? "zh" : "en";
}

function prefText(key: keyof (typeof PREF_UI_TEXT)["en"], ...args: any[]) {
    const value: any = (PREF_UI_TEXT as any)[preferenceUiLanguage()][key];
    return typeof value === "function" ? value(...args) : value;
}

export async function registerPrefsScripts(_window: Window) {
    if (!addon.data.prefs) {
        addon.data.prefs = {
            window: _window,
            columns: [],
            rows: [],
        };
    } else {
        addon.data.prefs.window = _window;
    }
    ensureLLMApiCache();
    bindPrefEvents();
    initializeEngineConfig();
    // A virtual table needs a visible container to measure its rows and columns.
    const advanced = _window.document.getElementById(
        `zotero-prefpane-${config.addonRef}-advanced`,
    ) as HTMLDetailsElement | null;
    if (advanced && !advanced.open) {
        loadLLMApisFromPrefs();
        refreshServiceOptions();
        const firstOpen = () => {
            if (!advanced.open) return;
            advanced.removeEventListener("toggle", firstOpen);
            void initTableUI().catch((error) => Zotero.logError(error));
        };
        advanced.addEventListener("toggle", firstOpen);
    } else {
        await initTableUI();
    }
    updateServiceConfigHint();
}

type SectionTypography = {
    scale?: number;
    family?: string;
    latin_family?: string;
};

function bindTypographyEditor(doc: Document) {
    const prefix = `zotero-prefpane-${config.addonRef}-typography-`;
    const role = doc.getElementById(
        prefix + "role",
    ) as HTMLSelectElement | null;
    const scale = doc.getElementById(
        prefix + "scale",
    ) as HTMLInputElement | null;
    const family = doc.getElementById(
        prefix + "family",
    ) as HTMLSelectElement | null;
    const latin = doc.getElementById(
        prefix + "latin",
    ) as HTMLSelectElement | null;
    if (!role || !scale || !family || !latin) return;

    const readProfile = (): Record<string, SectionTypography> => {
        try {
            const value = JSON.parse(String(getPref("typography") || "{}"));
            if (value && typeof value === "object" && !Array.isArray(value)) {
                return value;
            }
        } catch {
            // A manual preference edit can leave an incomplete JSON string.
        }
        return {};
    };
    const load = () => {
        const style = readProfile()[role.value] || {};
        scale.value = String(Math.round((style.scale ?? 1) * 100));
        family.value = style.family ?? "";
        latin.value = style.latin_family ?? "";
    };
    const save = () => {
        if (!scale.reportValidity()) return;
        const styles = readProfile();
        const style: SectionTypography = {};
        if (scale.valueAsNumber !== 100)
            style.scale = scale.valueAsNumber / 100;
        if (family.value) style.family = family.value;
        if (latin.value) style.latin_family = latin.value;
        if (Object.keys(style).length) styles[role.value] = style;
        else delete styles[role.value];
        setPref("typography", JSON.stringify(styles));
    };
    role.addEventListener("change", load);
    for (const control of [scale, family, latin]) {
        control.addEventListener("change", save);
    }
    load();
}

function bindPoolPicker(
    doc: Document,
    prefix: string,
    address: HTMLInputElement,
    input: HTMLInputElement,
) {
    const button = doc.getElementById(
        prefix + "loadAccountPools",
    ) as HTMLButtonElement | null;
    const choices = doc.getElementById(prefix + "accountPoolChoices");
    const status = doc.getElementById(prefix + "poolSelectionStatus");
    const split = doc.getElementById(
        prefix + "poolBatchSplit",
    ) as XUL.Checkbox | null;
    if (!button || !choices || !status || !split) return;
    // Zotero may bind preference values after this pane's load handler.
    input.value = String(getPref("accountPoolId") || "");
    split.checked = getPref("poolBatchSplit") === true;
    const checks = new Map<string, HTMLInputElement>();
    let catalog: PoolDescription[] | undefined;
    let generation = 0;
    const sync = () => {
        const ids = poolIds(input.value);
        for (const [id, check] of checks) check.checked = ids.includes(id);
        const issue = poolIssue(ids, split.checked, catalog);
        status.dataset.error = String(Boolean(issue));
        status.textContent = issue
            ? getString(issue)
            : ids.length || catalog
              ? getString("operation-pool-selected", {
                    args: { count: ids.length },
                })
              : "";
    };
    const clear = () => {
        generation++;
        catalog = undefined;
        checks.clear();
        choices.replaceChildren();
        button.disabled = false;
        sync();
    };
    input.addEventListener("input", sync);
    split.addEventListener("command", sync);
    address.addEventListener("input", clear);
    button.addEventListener("click", async () => {
        clear();
        const current = generation;
        const raw = address.value;
        button.disabled = true;
        status.dataset.error = "false";
        status.textContent = prefText("pending");
        try {
            const url = normalizeServerAddress(raw);
            if (!isLoopbackServer(url)) throw new Error();
            const data = await fetchPoolCatalog(url);
            if (current !== generation || raw !== address.value) return;
            if (!isPoolCatalog(data.pools)) throw new Error();
            const items: PoolDescription[] = data.pools;
            catalog = items;
            const ns = "http://www.w3.org/1999/xhtml";
            for (const item of items) {
                const label = doc.createElementNS(ns, "label");
                const check = doc.createElementNS(
                    ns,
                    "input",
                ) as HTMLInputElement;
                check.type = "checkbox";
                check.value = item.id;
                const name = doc.createElementNS(ns, "strong");
                name.textContent = item.id;
                const detail = doc.createElementNS(ns, "small");
                detail.textContent =
                    getString("operation-pool-detail", {
                        args: { model: item.model, count: item.memberCount },
                    }) +
                    (item.allowBatchSplit
                        ? ""
                        : " · " + getString("operation-pool-fixed"));
                check.addEventListener("change", () => {
                    const ids = new Set(poolIds(input.value).filter(Boolean));
                    if (check.checked) ids.add(item.id);
                    else ids.delete(item.id);
                    input.value = [...ids].join(", ");
                    const event = doc.createEvent("Event");
                    event.initEvent("input", true, false);
                    input.dispatchEvent(event);
                });
                checks.set(item.id, check);
                label.append(check, name, detail);
                choices.append(label);
            }
            sync();
        } catch {
            if (current !== generation || raw !== address.value) return;
            status.dataset.error = "true";
            status.textContent = getString("operation-error-pool-catalog");
        } finally {
            if (current === generation) button.disabled = false;
        }
    });
    sync();
    return clear;
}

function bindPrefEvents() {
    const { window } = addon.data.prefs ?? {};
    if (!window) return;
    const doc = window.document;
    if (!doc) return;
    bindTypographyEditor(doc);
    const pool = doc.getElementById(
        `zotero-prefpane-${config.addonRef}-accountPoolId`,
    ) as HTMLInputElement | null;
    pool?.addEventListener("input", () => {
        setPref("accountPoolId", pool.value);
        updateFailoverPreview(doc);
        updateServiceConfigHint();
    });
    const failover = doc.getElementById(
        `zotero-prefpane-${config.addonRef}-llmFailover`,
    ) as XUL.Checkbox | null;
    if (failover) {
        // Bind manually so cancelling the disclosure never enables the preference.
        failover.checked = getPref("llmFailover") === true;
        failover.addEventListener("command", () => {
            if (failover.checked && getPref("llmFailoverConsent") !== true) {
                if (!window.confirm(getString("failover-consent"))) {
                    failover.checked = false;
                    return;
                }
                setPref("llmFailoverConsent", true);
            }
            setPref("llmFailover", failover.checked);
            updateFailoverPreview(doc);
        });
    }
    for (const pref of ["service", "next_service"]) {
        for (const suffix of ["", "Select"]) {
            const element = doc.getElementById(
                `zotero-prefpane-${config.addonRef}-${pref}${suffix}`,
            );
            element?.addEventListener(suffix ? "command" : "input", (event) => {
                const value = (event.currentTarget as HTMLInputElement).value;
                setPref(pref, value);
                updateServiceConfigHint();
                updateFailoverPreview(doc);
            });
        }
    }
    const translateTableCheckbox = doc.getElementById(
        `zotero-prefpane-${config.addonRef}-translateTableText`,
    ) as XUL.Checkbox | null;
    const prettierTableCheckbox = doc.getElementById(
        `zotero-prefpane-${config.addonRef}-prettierTables`,
    ) as XUL.Checkbox | null;
    if (translateTableCheckbox && prettierTableCheckbox) {
        prettierTableCheckbox.disabled = getPref("translateTableText") !== true;
        const syncTableOptions = () => {
            prettierTableCheckbox.disabled = !translateTableCheckbox.checked;
        };
        translateTableCheckbox.addEventListener("command", syncTableOptions);
        translateTableCheckbox.addEventListener("change", syncTableOptions);
    }
    for (const id of ["sourceLangSelect", "targetLangSelect"]) {
        const menu = doc.querySelector<XUL.MenuList>(
            `#zotero-prefpane-${config.addonRef}-${id}`,
        );
        if (!menu || menu.getAttribute("data-pdf2zh-langs") === "ready")
            continue;
        const current = String(
            getPref(id === "sourceLangSelect" ? "sourceLang" : "targetLang") ??
                "",
        );
        const names =
            preferenceUiLanguage() === "zh"
                ? new Intl.DisplayNames(["zh-CN"], {
                      type: "language",
                      fallback: "none",
                  })
                : null;
        for (const [label, value] of Object.entries(lang_map)) {
            const name =
                names && value === "zh-CN" ? "简体中文" : names?.of(value);
            menu.appendItem(name || label, value);
        }
        if ((Object.values(lang_map) as string[]).includes(current))
            menu.value = current;
        menu.setAttribute("data-pdf2zh-langs", "ready");
    }
    // ********************* Engine *********************
    doc
        .querySelector(`#zotero-prefpane-${config.addonRef}-engine`)
        ?.addEventListener("change", (e) => {
            const value = (e.target as HTMLInputElement).value;
            if (value) {
                setPref("engine", value);
                handleEngineChange(value);
            }
        });

    const renameStyleSelect = doc.querySelector(
        `#zotero-prefpane-${config.addonRef}-renameStyle`,
    );
    doc
        .querySelector<HTMLInputElement>(
            `#zotero-prefpane-${config.addonRef}-renamePrefixLength`,
        )
        ?.addEventListener("input", () => {
            handleRenameStyleChange(
                String(
                    (renameStyleSelect as XUL.MenuList)?.value ||
                        getPref("renameStyle"),
                ),
            );
        });
    renameStyleSelect?.addEventListener("command", (e) => {
        const value = (e.currentTarget as XUL.MenuList).value;
        if (value) {
            setPref("renameStyle", value);
            handleRenameStyleChange(value);
        }
    });

    doc
        .querySelector(`#zotero-prefpane-${config.addonRef}-engineSelect`)
        ?.addEventListener("command", (e) => {
            const value = (e.currentTarget as XUL.MenuList).value;
            if (value) {
                setPref("engine", value);
                handleEngineChange(value);
            }
        });

    for (const key of ["prompt_genre", "bilingual_order"] as const) {
        doc
            .querySelector(`#zotero-prefpane-${config.addonRef}-wenyi-${key}`)
            ?.addEventListener("command", (event) => {
                setPref(
                    `wenyi.${key}`,
                    (event.currentTarget as XUL.MenuList).value,
                );
            });
    }

    // Keep the existing string preferences instead of using boolean preference bindings.
    for (const key of [
        "book_understanding",
        "translation_mode",
        "polish",
        "review",
        "annotation_alignment",
    ] as const) {
        doc
            .querySelector(`#zotero-prefpane-${config.addonRef}-wenyi-${key}`)
            ?.addEventListener("command", (event) => {
                const checked = (event.target as XUL.Checkbox).checked;
                setPref(
                    `wenyi.${key}`,
                    key === "translation_mode"
                        ? checked
                            ? "three_draft_synthesis"
                            : "standard"
                        : String(checked),
                );
                handleEngineChange(String(getPref("engine")));
            });
    }

    // ********************* pdf1.x字体 *********************
    doc
        .querySelector(`#zotero-prefpane-${config.addonRef}-fontFile-clear`)
        ?.addEventListener("click", () => {
            setPref("fontFile", "");
        });
    doc
        .getElementById(`zotero-prefpane-${config.addonRef}-fontFile`)
        ?.addEventListener("change", function (event) {
            const file = (event.target as HTMLInputElement).files?.[0];
            ztoolkit.log("Selected font file:", getPref("fontFile"));
            if (file) {
                const validExtensions = [".ttf", ".otf", ".woff", ".woff2"];
                const extension = file.name
                    .slice(file.name.lastIndexOf("."))
                    .toLowerCase();
                if (!validExtensions.includes(extension)) {
                    alert(prefText("invalidFont"));
                    setPref("fontFile", "");

                    ztoolkit.log("Selected font file1:", file);
                } else {
                    setPref("fontFile", file.mozFullPath);
                    ztoolkit.log("Selected font file2:", getPref("fontFile"));
                }
            }
        });

    // 术语表模板: source/target 必填列 + 可选 tgt_lng(按目标语言过滤,
    // 如 zh_CN)。示例行仅演示格式, 用户上传前自行替换。
    const GLOSSARY_TEMPLATE_CSV = [
        "source,target,tgt_lng",
        "attention,注意力,zh_CN",
        "reinforcement learning,强化学习,zh_CN",
        "few-shot,小样本,zh_CN",
        "",
    ].join("\n");
    const glossaryId = `zotero-prefpane-${config.addonRef}-glossaryFile`;
    const glossaryName = doc.getElementById(`${glossaryId}-name`);
    const glossaryClear = doc.getElementById(
        `${glossaryId}-clear`,
    ) as XUL.Button | null;
    const refreshGlossaryName = () => {
        const path = getPref("glossaryFile")?.toString() || "";
        if (glossaryName) {
            glossaryName.textContent = path
                ? PathUtils.filename(path)
                : getString("glossary-no-file");
            glossaryName.setAttribute("data-selected", String(Boolean(path)));
        }
        if (glossaryClear) glossaryClear.disabled = !path;
    };
    refreshGlossaryName();
    doc.getElementById(glossaryId)?.addEventListener("click", async () => {
        try {
            const path = await new ztoolkit.FilePicker(
                getString("glossary-picker"),
                "open",
                [["CSV", "*.csv"]],
                undefined,
                window,
            ).open();
            if (!path) return;
            // 内容在选取时就存进设置: 翻译时不依赖文件仍存在于原位置。
            const content = await readGlossaryFile(path);
            setPref("glossaryFile", path);
            setPref("glossaryCsv", content);
            refreshGlossaryName();
        } catch (error) {
            ztoolkit.getGlobal("alert")(errorMessage(error));
        }
    });
    doc.getElementById(`${glossaryId}-clear`)?.addEventListener("click", () => {
        setPref("glossaryFile", "");
        setPref("glossaryCsv", "");
        refreshGlossaryName();
    });
    // 与其向用户解释 CSV 表头规则, 不如直接给一份能用的模板: 下载 → 填好
    // 术语 → 上传。示例行同时演示了可选的 tgt_lng 列(按目标语言过滤)。
    doc
        .getElementById(`${glossaryId}-template`)
        ?.addEventListener("click", async () => {
            try {
                const path = await new ztoolkit.FilePicker(
                    getString("glossary-picker"),
                    "save",
                    [["CSV", "*.csv"]],
                    "glossary-template.csv",
                    window,
                ).open();
                if (!path) return;
                const target = path.toLowerCase().endsWith(".csv")
                    ? path
                    : `${path}.csv`;
                await Zotero.File.putContentsAsync(
                    target,
                    GLOSSARY_TEMPLATE_CSV,
                );
                ztoolkit.getGlobal("alert")(
                    getString("glossary-template-saved", {
                        args: { path: target },
                    }),
                );
            } catch (error) {
                ztoolkit.getGlobal("alert")(
                    getString("glossary-template-failed", {
                        args: { error: errorMessage(error) },
                    }),
                );
            }
        });

    const prefix = `zotero-prefpane-${config.addonRef}-`;
    const address = doc.getElementById(
        prefix + "new_serverip",
    ) as HTMLInputElement | null;
    const check = doc.getElementById(
        prefix + "checkConnection",
    ) as HTMLButtonElement | null;
    const resetPicker =
        pool && address
            ? bindPoolPicker(doc, prefix, address, pool)
            : undefined;
    for (const id of [
        "ykProject",
        "pluginDownload",
        "serverDownload",
        "documentation",
    ]) {
        const link = doc.getElementById(
            prefix + id,
        ) as HTMLAnchorElement | null;
        link?.addEventListener("click", (event) => {
            event.preventDefault();
            Zotero.launchURL(link.href);
        });
    }
    const status = doc.getElementById(prefix + "connectionStatus");
    if (address && check && status) {
        let generation = 0;
        doc
            .getElementById(prefix + "openWebDashboard")
            ?.addEventListener("click", () => {
                let url: string;
                try {
                    url = normalizeServerAddress(address.value);
                } catch (error) {
                    if (!(error instanceof ServerRequestError)) throw error;
                    showActionableErrorDialog({
                        message:
                            formatServerRequestError(
                                error,
                                (key, args) => getString(key, { args }),
                                "connection-test",
                            ) ?? errorMessage(error),
                        fallbackAlert: ztoolkit.getGlobal("alert"),
                    });
                    return;
                }
                Zotero.launchURL(url + "/");
            });
        const resetConnection = () => {
            generation++;
            status.textContent = "";
            delete status.dataset.state;
        };
        address.addEventListener("input", resetConnection);
        pool?.addEventListener("input", resetConnection);
        doc
            .getElementById(prefix + "poolBatchSplit")
            ?.addEventListener("command", resetConnection);
        check.addEventListener("click", async () => {
            const url = address.value;
            const request = ++generation;
            const isCurrent = () => request === generation;
            check.disabled = true;
            status.dataset.state = "pending";
            status.textContent = prefText("pending");
            try {
                const result = await checkServerConnection(url, isCurrent);
                if (isCurrent() && address.value === url) {
                    if (result?.autoSynced) {
                        address.value = result.serverUrl;
                        setPref("new_serverip", result.serverUrl);
                        resetPicker?.();
                    }
                    const state = result ? "connected" : "failed";
                    status.dataset.state = state;
                    status.textContent = prefText(state);
                }
            } finally {
                check.disabled = false;
            }
        });
    }

    // ********************* LLM API 表格 *********************
    // LLM API 表格
    doc
        .querySelector(
            `#zotero-prefpane-${config.addonRef}-llmapi-table-container`,
        )
        ?.addEventListener("showing", () => {
            ztoolkit.log("LLM API 表格容器显示事件触发");
            updateLLMApiTableUI();
        });

    // 绑定 LLM API 相关按钮事件
    const addButton = doc.getElementById(
        `zotero-prefpane-${config.addonRef}-llmapi-add`,
    );
    const removeButton = doc.getElementById(
        `zotero-prefpane-${config.addonRef}-llmapi-remove`,
    );
    const editButton = doc.getElementById(
        `zotero-prefpane-${config.addonRef}-llmapi-edit`,
    );
    const activateButton = doc.getElementById(
        `zotero-prefpane-${config.addonRef}-llmapi-activate`,
    );
    const toTopButton = doc.getElementById(
        `zotero-prefpane-${config.addonRef}-llmapi-totop`,
    );
    addButton?.addEventListener("command", async () => {
        await openLLMApiEditDialog();
    });
    removeButton?.addEventListener("command", removeSelectedApis);
    editButton?.addEventListener("command", editSelectedApi);
    activateButton?.addEventListener("command", () => {
        const keys = getLLMApiSelection();
        if (keys.length === 1) toggleApi(keys[0]);
    });
    toTopButton?.addEventListener("command", () => {
        // 将这个条目移动到所有条目的最上面
        const selectedKeys = getLLMApiSelection();
        if (selectedKeys.length === 1 && pinLLMApi(selectedKeys[0])) {
            addon.data.prefs?.tableHelper?.treeInstance?.selection.select(0);
            updateLLMApiTableUI();
        }
    });
}

// 初始化 LLM API 表格
export async function initTableUI() {
    const prefs = addon.data.prefs;
    const prefsWindow = prefs?.window;
    if (!prefs || !prefsWindow || prefsWindow.closed) return;
    loadLLMApisFromPrefs();
    const renderLock = Zotero.Promise.defer();
    prefs.tableHelper = new ztoolkit.VirtualizedTable(prefsWindow)
        .setContainerId(
            `zotero-prefpane-${config.addonRef}-llmapi-table-container`,
        )
        .setProp({
            id: `zotero-prefpane-${config.addonRef}-llmapi-table`,
            columns: [
                {
                    dataKey: "service",
                    label: prefText("colService"),
                    width: 150,
                },
                { dataKey: "model", label: prefText("colModel"), width: 200 },
                { dataKey: "apiUrl", label: prefText("colApiUrl"), width: 140 },
                { dataKey: "apiKey", label: prefText("colApiKey"), width: 100 },
                apiStatusColumn(prefsWindow.document),
                {
                    dataKey: "extraData",
                    label: prefText("colExtraData"),
                    width: 200,
                },
            ],
            showHeader: true,
            multiSelect: true,
            staticColumns: false,
            disableFontSizeScaling: true,
        })
        .setProp(
            "getRowCount",
            () => addon.data.llmApis?.cachedKeys.length || 0,
        )
        .setProp("getRowData", getRowData)
        .setProp("onSelectionChange", syncApiActions)
        .setProp("onActivate", (_event, indices?: number[]) => {
            const keys = addon.data.llmApis.cachedKeys;
            if (indices?.length === 1 && keys[indices[0]]) {
                void openLLMApiEditDialog(keys[indices[0]]);
            } else {
                editSelectedApi();
            }
            return false;
        })
        .setProp("onKeyDown", (event: KeyboardEvent) => {
            if (
                event.key === "Delete" ||
                (Zotero.isMac && event.key === "Backspace")
            ) {
                void removeSelectedApis();
                return false;
            }
            return true;
        })
        .render(-1, () => {
            renderLock.resolve();
        });
    await renderLock.promise;
    updateLLMApiTableUI();
}

function editSelectedApi() {
    const keys = getLLMApiSelection();
    if (keys.length === 1) void openLLMApiEditDialog(keys[0]);
}

async function removeSelectedApis() {
    const selected = getLLMApiSelection();
    if (!selected.length) return;
    const services = removeLLMApis(selected);
    addon.data.prefs?.tableHelper?.treeInstance?.selection.clearSelection();
    updateLLMApiTableUI();
    if (!services.size) return;
    let serverUrl: string | undefined;
    try {
        serverUrl = normalizeServerAddress(
            String(getPref("new_serverip") || ""),
        );
    } catch {
        // Missing or invalid addresses leave every selected key unconfirmed.
    }
    await clearSavedServerCredentials(
        serverUrl,
        services,
        (url, body) => axios.post(url, body, { timeout: 5000 }),
        (failed, total) =>
            showActionableErrorDialog({
                title: prefText("credentialClearTitle"),
                message: prefText("credentialClearFailed", failed, total),
                serverUrl,
                fallbackAlert: ztoolkit.getGlobal("alert"),
            }),
    );
}

function toggleApi(key: string) {
    const api = toggleLLMApi(key);
    if (!api) return;
    updateLLMApiTableUI(api);
}

function syncApiActions() {
    const prefs = addon.data.prefs;
    if (!prefs || prefs.window.closed) return;
    const doc = prefs.window.document;
    const keys = getLLMApiSelection();
    const current =
        keys.length === 1 ? addon.data.llmApis.map.get(keys[0]) : undefined;
    addon.data.llmApis.selectedKey = current?.key;
    for (const action of ["remove", "edit", "activate", "totop"]) {
        const button = doc.getElementById(
            `zotero-prefpane-${config.addonRef}-llmapi-${action}`,
        ) as XULButtonElement | null;
        if (!button) continue;
        setButtonDisabled(
            button,
            action === "remove" ? !keys.length : !current,
        );
        if (action === "activate") {
            button.setAttribute?.(
                "data-l10n-id",
                `${config.addonRef}-pref-llmapi-${current?.activate ? "deactivate" : "activate"}`,
            );
        }
    }
}

function resizeApiTable(doc: Document) {
    const id = `zotero-prefpane-${config.addonRef}-llmapi-`;
    const host = doc.getElementById(id + "table-container");
    if (!host?.parentElement) return;
    const count = addon.data.llmApis.cachedKeys.length;
    const counter = doc.getElementById(id + "count");
    if (counter) counter.textContent = prefText("apiCount", count);
    const table = host.parentElement;
    const header =
        host.querySelector(".virtualized-table-header")?.getBoundingClientRect()
            .height || 28;
    const row =
        host
            .querySelector(".virtualized-table-body .row")
            ?.getBoundingClientRect().height || 34;
    // Retain one line for an empty state, then let Zotero's own list scroll.
    // Zotero reserves 12px inside the list in addition to the two outer rules.
    table.style.height =
        Math.ceil(header + Math.min(8, Math.max(1, count)) * row + 14) + "px";
    table.dataset.empty = count ? "" : prefText("empty");
}

function apiStatusColumn(doc: Document) {
    return {
        dataKey: "activate",
        label: prefText("colActivate"),
        width: 94,
        minWidth: 65,
        renderCell(index: number, text: string, column: { className: string }) {
            const key = addon.data.llmApis.cachedKeys[index];
            const api = addon.data.llmApis.map.get(key);
            const cell = doc.createElementNS(
                "http://www.w3.org/1999/xhtml",
                "span",
            );
            cell.className = `cell ${column.className} api-status`;
            const button = doc.createElementNS(
                "http://www.w3.org/1999/xhtml",
                "button",
            );
            button.setAttribute("type", "button");
            button.setAttribute("role", "switch");
            button.setAttribute("aria-checked", String(!!api?.activate));
            button.setAttribute(
                "aria-label",
                [api?.service, api?.model, prefText("colActivate")].join(" "),
            );
            button.textContent = text;
            for (const evt of ["mousedown", "mouseup", "dblclick", "keydown"]) {
                button.addEventListener(evt, (event) =>
                    event.stopPropagation(),
                );
            }
            button.addEventListener("click", (event) => {
                event.stopPropagation();
                if (event.detail < 2) toggleApi(key);
            });
            cell.appendChild(button);
            return cell;
        },
    };
}
let activeApiEditor: Window | undefined;

// 打开 LLM API 编辑对话框
async function openLLMApiEditDialog(key?: string) {
    if (activeApiEditor && !activeApiEditor.closed) {
        activeApiEditor.focus();
        return false;
    }
    const llmApi = key ? addon.data.llmApis?.map.get(key) : emptyLLMApi;
    if (!llmApi) {
        return false;
    }

    const dialogData = {
        service: llmApi.service || "",
        apiType: llmApi.apiType,
        model: llmApi.model || "",
        rpm: llmApi.rpm,
        apiKey: llmApi.apiKey || "",
        apiUrl: llmApi.apiUrl || "",
        activate: llmApi.activate || false,
        extraData: llmApi.extraData || {},
    };

    // 创建窗口参数
    const windowArgs: {
        _initPromise: any;
        Zotero: typeof Zotero;
        serverUrl: string;
        rpmServices: string[];
        resolveApiBaseUrl: typeof resolveApiBaseUrl;
        data: Omit<LLMApiData, "key">;
        isEdit: boolean;
        result?: {
            success: boolean;
            data: Omit<LLMApiData, "key">;
            isEdit: boolean;
            originalKey?: string;
        };
    } = {
        _initPromise: Zotero.Promise.defer(),
        Zotero,
        rpmServices,
        resolveApiBaseUrl,
        serverUrl: (getPref("new_serverip")?.toString() || "")
            .trim()
            .replace(/\/+$/, ""),
        data: dialogData,
        isEdit: !!key,
    };

    // The modeless editor can outlive the Preferences window.
    const serviceMenus = snapshotServiceMenus();
    const dialogWindow = Zotero.getMainWindow().openDialog(
        `chrome://${config.addonRef}/content/llmApiEditor.xhtml`,
        `${config.addonRef}-llmApiEditor`,
        `chrome,centerscreen,resizable,dialog=no,width=720,height=686`,
        windowArgs,
    );
    if (!dialogWindow) {
        return false;
    }
    activeApiEditor = dialogWindow;
    // 等待对话框初始化完成
    // Closing a failed editor must also release the caller.
    dialogWindow.addEventListener(
        "unload",
        () => {
            if (activeApiEditor === dialogWindow) activeApiEditor = undefined;
            windowArgs._initPromise.resolve();
        },
        { once: true },
    );
    await windowArgs._initPromise.promise;
    // 等待对话框关闭
    const result = await new Promise<any>((resolve) => {
        const checkClosed = () => {
            if (dialogWindow.closed) {
                resolve(windowArgs.result);
            } else {
                setTimeout(checkClosed, 100);
            }
        };
        checkClosed();
    });

    if (!result || !result.success) {
        return false;
    }

    try {
        // 如果是编辑现有配置，使用现有key；否则创建新的key
        const newLLMApi = createLLMApiFromFormData({
            ...result.data,
            key: key || Zotero.Utilities.generateObjectKey(),
        });
        saveLLMApi(newLLMApi);
        // 更新表格
        updateLLMApiTableUI(newLLMApi, serviceMenus);
        return true;
    } catch (error) {
        return false;
    }
}

function updateLLMApiTableUI(
    api?: LLMApiData,
    serviceMenus?: ServiceMenuSnapshot,
) {
    refreshServiceOptions(api, serviceMenus);
    const prefs = addon.data.prefs;
    if (!prefs || prefs.window.closed) return;
    updateServiceConfigHint();
    syncApiActions();
    resizeApiTable(prefs.window.document);
    prefs.tableHelper?.treeInstance?.invalidate();
    const win = prefs.window;
    win.requestAnimationFrame?.(() => {
        if (win.closed || addon.data.prefs?.window !== win) return;
        resizeApiTable(win.document);
        prefs.tableHelper?.treeInstance?.invalidate();
    });
}

function poolSelected() {
    const id = getPref("accountPoolId");
    return (
        getPref("engine") === "pdf2zh_next" &&
        typeof id === "string" &&
        Boolean(id.trim())
    );
}

function updateFailoverPreview(doc: Document) {
    const pooled = poolSelected();
    const prefix = `zotero-prefpane-${config.addonRef}-`;
    const failover = doc.getElementById(
        prefix + "llmFailover",
    ) as XUL.Checkbox | null;
    const split = doc.getElementById(
        prefix + "poolBatchSplit",
    ) as XUL.Checkbox | null;
    if (failover) failover.disabled = pooled;
    if (split) split.disabled = !pooled;
    const preview = doc.getElementById(
        `zotero-prefpane-${config.addonRef}-llmFailoverPreview`,
    );
    if (!preview) return;
    preview.hidden =
        pooled ||
        getPref("engine") !== "pdf2zh_next" ||
        getPref("llmFailover") !== true;
    if (preview.hidden) return;
    const { primary, backups, excluded } = failoverCandidates(
        String(getPref("next_service") || ""),
        addon.data.llmApis.map.values(),
    );
    const label = (api: LLMApiData) =>
        [api.service, api.model].filter(Boolean).join(" · ");
    const count = backups.length + (primary ? 1 : 0);
    const lines = [getString("failover-count", { args: { count } })];
    lines.push(
        primary
            ? `1. ${label(primary)} (${getString("failover-primary")})`
            : getString("operation-error-failover-primary"),
    );
    for (const [index, api] of backups.entries())
        lines.push(`${index + 2}. ${label(api)}`);
    if (primary && !backups.length) lines.push(getString("failover-no-backup"));
    for (const { api, reason } of excluded)
        lines.push(`${label(api)} — ${getString(`failover-${reason}`)}`);
    preview.textContent = lines.join("\n");
}

function updateServiceConfigHint() {
    const doc = addon.data.prefs?.window?.document;
    const hint = doc?.getElementById(
        `zotero-prefpane-${config.addonRef}-serviceConfigHint`,
    ) as HTMLElement | null;
    if (!hint) return;
    const engine = String(getPref("engine") || "pdf2zh_next");
    if (
        engine === "pdf2zh_next" &&
        String(getPref("accountPoolId") || "").trim()
    ) {
        hint.style.display = "none";
        return;
    }
    const service =
        engine === "wenyi"
            ? "deepseek"
            : String(
                  getPref(engine === "pdf2zh" ? "service" : "next_service") ||
                      "",
              );
    const configured = llmApiManager.getActiveLLMApiByService(service);
    const noKey = [
        "siliconflowfree",
        "bing",
        "google",
        "argos",
        "ollama",
        "xinference",
        "claudecode",
    ].includes(service.toLowerCase());
    hint.style.display =
        !service || noKey || configured?.apiKey?.trim() ? "none" : "block";
}

function nativeServiceOptions(select: XUL.MenuList) {
    const custom = new Set(select.querySelectorAll("[data-custom-service]"));
    const options = new Set<string>();
    for (let index = 0; index < select.itemCount; index++) {
        const item = select.getItemAtIndex(index);
        if (!custom.has(item)) options.add(item.value);
    }
    return options;
}

function snapshotServiceMenus(): ServiceMenuSnapshot {
    const menus = new Map<string, Set<string>>();
    const window = addon.data.prefs?.window;
    if (!window || window.closed) return menus;
    for (const pref of Object.values(SERVICE_PREFS_BY_ENGINE)) {
        const select = window.document.getElementById(
            `zotero-prefpane-${config.addonRef}-${pref}Select`,
        ) as XUL.MenuList | null;
        if (select) menus.set(pref, nativeServiceOptions(select));
    }
    return menus;
}

function supportsCustomApi(apiType: LLMApiData["apiType"], engine: string) {
    return Boolean(
        apiType &&
            (engine === "pdf2zh_next" || apiType === "openai-compatible"),
    );
}

function refreshServiceOptions(
    api?: LLMApiData,
    serviceMenus?: ServiceMenuSnapshot,
) {
    const window = addon.data.prefs?.window;
    const doc = window?.closed ? undefined : window?.document;
    const engine = getPref("engine");
    const activatedService = api?.activate ? api.service : undefined;
    const apiType = api?.apiType;
    const apis = Array.from(addon.data.llmApis?.map.values() || []);
    const activeApiTypes = new Map(
        apis
            .filter((entry) => entry.activate)
            .map((entry) => [entry.service, entry.apiType]),
    );
    // The legacy Server uses the case-sensitive "ModelScope" key for this preset.
    const unsupportedLegacyPreset =
        engine === "pdf2zh" && activatedService === "modelscope" && !apiType;
    for (const [optionEngine, pref] of Object.entries(
        SERVICE_PREFS_BY_ENGINE,
    )) {
        const id = `zotero-prefpane-${config.addonRef}-${pref}`;
        const select = doc?.getElementById(`${id}Select`) as
            | XUL.MenuList
            | null
            | undefined;
        let current = getPref(pref)?.toString() || "";
        const nativeOptions = select
            ? nativeServiceOptions(select)
            : serviceMenus?.get(pref);
        const existing = new Set(nativeOptions);
        if (select) {
            select
                .querySelectorAll("[data-custom-service]")
                .forEach((option) => option.remove());
            for (const entry of apis) {
                if (
                    !entry.apiType ||
                    !supportsCustomApi(
                        activeApiTypes.get(entry.service) ?? entry.apiType,
                        optionEngine,
                    ) ||
                    existing.has(entry.service)
                )
                    continue;
                const option = select.appendItem(entry.service, entry.service);
                option.setAttribute("data-custom-service", "true");
                existing.add(entry.service);
            }
        }
        if (
            engine === optionEngine &&
            !(engine === "pdf2zh_next" && getPref("llmFailover") === true) &&
            activatedService &&
            !unsupportedLegacyPreset &&
            (apiType
                ? supportsCustomApi(apiType, optionEngine)
                : nativeOptions?.has(activatedService))
        ) {
            current = activatedService;
            setPref(pref, current);
            const input = doc?.getElementById(id) as
                | HTMLInputElement
                | null
                | undefined;
            if (input) input.value = current;
        }
        if (select && existing.has(current)) select.value = current;
    }
    if (doc) updateFailoverPreview(doc);
}

function setButtonDisabled(button: XUL.Button, disabled: boolean) {
    if (button) {
        button.disabled = disabled;
    }
}

function getRowData(index: number) {
    const keys = addon.data.llmApis?.cachedKeys || [];
    let llmApi = emptyLLMApi;
    if (keys && keys.length > index) {
        const key = keys[index];
        llmApi = addon.data.llmApis?.map.get(key) || emptyLLMApi;
    }
    return {
        key: llmApi.key || "",
        service: llmApi.service || "",
        model: llmApi.model || "",
        apiUrl: llmApi.apiUrl || "",
        apiKey: llmApi.apiKey ? "••••" : "—",
        extraData: formatExtraDataForDisplay(llmApi.extraData),
        activate: prefText(llmApi.activate ? "enabled" : "disabled"),
    };
}

// 获取 LLM API 选择
function getLLMApiSelection() {
    const indices =
        addon.data.prefs?.tableHelper?.treeInstance?.selection.selected;
    if (!indices) {
        return [];
    }
    const keys = addon.data.llmApis?.cachedKeys || [];
    return Array.from(indices)
        .map((i) => keys[i])
        .filter(Boolean);
}

// ------------ pdf2zh 1.x & pdf2zh 2.x switch ------------
// 初始化引擎配置显示
function initializeEngineConfig() {
    const { window } = addon.data.prefs ?? {};
    if (!window) {
        ztoolkit.log("Window object not found");
        return;
    }
    // 延迟执行，确保DOM完全加载
    setTimeout(() => {
        const engineSelect = window.document.querySelector(
            `#zotero-prefpane-${config.addonRef}-engineSelect`,
        ) as XUL.MenuList | null;
        if (engineSelect) {
            const currentEngine =
                engineSelect.value || String(getPref("engine"));
            handleEngineChange(currentEngine);
        }
        const renameStyleSelect = window.document.querySelector(
            `#zotero-prefpane-${config.addonRef}-renameStyle`,
        ) as XUL.MenuList | null;
        if (renameStyleSelect) {
            handleRenameStyleChange(renameStyleSelect.value);
        }
    }, 100);
}

// 附件标题格式切换处理函数 (#310)
function handleRenameStyleChange(style: string) {
    const { window } = addon.data.prefs ?? {};
    if (!window) return;
    const example = window.document.querySelector<HTMLElement>(
        `#zotero-prefpane-${config.addonRef}-renameExample`,
    );
    const words = window.document.querySelector<HTMLInputElement>(
        `#zotero-prefpane-${config.addonRef}-renamePrefixLength`,
    );
    const prefix = titlePrefixOf(
        "Attention Is All You Need",
        Number(words?.value) || 20,
    );
    example?.setAttribute(
        "data-l10n-args",
        JSON.stringify({
            example: "{titlePrefix}[$5]-{year}-{service}-{type}",
            prefix,
        }),
    );
    example?.setAttribute(
        "data-l10n-id",
        `${config.addonRef}-pref-rename-example-${style || "shortTitle"}`,
    );
    const showPrefixLength =
        style === "titlePrefix" || style === "shortTitleOrPrefix";
    const showTemplate = style === "custom";
    const prefixInputs = window.document.getElementsByClassName(
        "rename-prefix-length",
    );
    for (const el of prefixInputs as any as HTMLElement[]) {
        el.style.display = showPrefixLength ? "" : "none";
    }
    const templateInputs =
        window.document.getElementsByClassName("rename-template");
    for (const el of templateInputs as any as HTMLElement[]) {
        el.style.display = showTemplate ? "" : "none";
    }
}

// 引擎切换处理函数
function handleEngineChange(engine: string) {
    updateServiceConfigHint();
    ztoolkit.log("引擎切换处理函数", engine);
    const { window } = addon.data.prefs ?? {};
    if (!window) {
        ztoolkit.log("窗口对象不存在");
        return;
    }
    updateFailoverPreview(window.document);
    if (engine === "wenyi") {
        const genre = window.document.querySelector<XUL.MenuList>(
            `#zotero-prefpane-${config.addonRef}-wenyi-prompt_genre`,
        );
        if (genre) {
            genre.value = wenyiPromptGenre(getPref);
        }
        const pipeline = wenyiPipelineOptions(getPref);
        for (const [key, value] of Object.entries(pipeline)) {
            const element = window.document.querySelector<XUL.Checkbox>(
                `#zotero-prefpane-${config.addonRef}-wenyi-${key}`,
            );
            if (element) {
                element.checked =
                    key === "translation_mode"
                        ? value === "three_draft_synthesis"
                        : value === true;
            }
        }
        const polish = window.document.querySelector<XUL.Checkbox>(
            `#zotero-prefpane-${config.addonRef}-wenyi-polish`,
        );
        if (polish) {
            polish.disabled =
                pipeline.translation_mode === "three_draft_synthesis";
        }
        const order = window.document.querySelector<XUL.MenuList>(
            `#zotero-prefpane-${config.addonRef}-wenyi-bilingual_order`,
        );
        if (order) {
            order.value = wenyiBilingualOrder(getPref);
        }
    }
    for (const [className, visible] of Object.entries({
        "pdf1x-config": engine === "pdf2zh",
        "pdf2x-config": engine === "pdf2zh_next",
        "wenyi-config": engine === "wenyi",
        "legacy-pdf-config": engine !== "wenyi",
    })) {
        for (const element of window.document.querySelectorAll(
            `.${className}`,
        ) as unknown as HTMLElement[]) {
            element.style.display = visible ? "" : "none";
        }
    }
}

const lang_map = {
    English: "en",
    "Simplified Chinese": "zh-CN",
    "Traditional Chinese - Hong Kong": "zh-HK",
    "Traditional Chinese - Taiwan": "zh-TW",
    Japanese: "ja",
    Korean: "ko",
    Polish: "pl",
    Russian: "ru",
    Spanish: "es",
    Portuguese: "pt",
    "Brazilian Portuguese": "pt-BR",
    French: "fr",
    Malay: "ms",
    Indonesian: "id",
    Turkmen: "tk",
    "Filipino (Tagalog)": "tl",
    Vietnamese: "vi",
    "Kazakh (Latin)": "kk",
    German: "de",
    Dutch: "nl",
    Irish: "ga",
    Italian: "it",
    Greek: "el",
    Swedish: "sv",
    Danish: "da",
    Norwegian: "no",
    Icelandic: "is",
    Finnish: "fi",
    Ukrainian: "uk",
    Czech: "cs",
    Romanian: "ro",
    Hungarian: "hu",
    Slovak: "sk",
    Croatian: "hr",
    Estonian: "et",
    Latvian: "lv",
    Lithuanian: "lt",
    Belarusian: "be",
    Macedonian: "mk",
    Albanian: "sq",
    "Serbian (Cyrillic)": "sr",
    Slovenian: "sl",
    Catalan: "ca",
    Bulgarian: "bg",
    Maltese: "mt",
    Swahili: "sw",
    Amharic: "am",
    Oromo: "om",
    Tigrinya: "ti",
    "Haitian Creole": "ht",
    Latin: "la",
    Lao: "lo",
    Malayalam: "ml",
    Gujarati: "gu",
    Thai: "th",
    Burmese: "my",
    Tamil: "ta",
    Telugu: "te",
    Oriya: "or",
    Armenian: "hy",
    "Mongolian (Cyrillic)": "mn",
    Georgian: "ka",
    Khmer: "km",
    Bosnian: "bs",
    Luxembourgish: "lb",
    Romansh: "rm",
    Turkish: "tr",
    Sinhala: "si",
    Uzbek: "uz",
    Kyrgyz: "ky",
    Tajik: "tg",
    Abkhazian: "ab",
    Afar: "aa",
    Afrikaans: "af",
    Akan: "ak",
    Aragonese: "an",
    Avaric: "av",
    Ewe: "ee",
    Aymara: "ay",
    Ojibwa: "oj",
    Occitan: "oc",
    Ossetian: "os",
    Pali: "pi",
    Bashkir: "ba",
    Basque: "eu",
    Breton: "br",
    Chamorro: "ch",
    Chechen: "ce",
    Chuvash: "cv",
    Tswana: "tn",
    "Ndebele, South": "nr",
    Ndonga: "ng",
    Faroese: "fo",
    Fijian: "fj",
    "Frisian, Western": "fy",
    Ganda: "lg",
    Kongo: "kg",
    Kalaallisut: "kl",
    "Church Slavic": "cu",
    Guarani: "gn",
    Interlingua: "ia",
    Herero: "hz",
    Kikuyu: "ki",
    Rundi: "rn",
    Kinyarwanda: "rw",
    Galician: "gl",
    Kanuri: "kr",
    Cornish: "kw",
    Komi: "kv",
    Xhosa: "xh",
    Corsican: "co",
    Cree: "cr",
    Quechua: "qu",
    "Kurdish (Latin)": "ku",
    Kuanyama: "kj",
    Limburgan: "li",
    Lingala: "ln",
    Manx: "gv",
    Malagasy: "mg",
    Marshallese: "mh",
    Maori: "mi",
    Navajo: "nv",
    Nauru: "na",
    Nyanja: "ny",
    "Norwegian Nynorsk": "nn",
    Sardinian: "sc",
    "Northern Sami": "se",
    Samoan: "sm",
    Sango: "sg",
    Shona: "sn",
    Esperanto: "eo",
    "Scottish Gaelic": "gd",
    Somali: "so",
    "Southern Sotho": "st",
    Tatar: "tt",
    Tahitian: "ty",
    Tongan: "to",
    Twi: "tw",
    Walloon: "wa",
    Welsh: "cy",
    Venda: "ve",
    Volapük: "vo",
    Interlingue: "ie",
    "Hiri Motu": "ho",
    Igbo: "ig",
    Ido: "io",
    Inuktitut: "iu",
    Inupiaq: "ik",
    "Sichuan Yi": "ii",
    Yoruba: "yo",
    Zhuang: "za",
    Tsonga: "ts",
    Zulu: "zu",
};

// ********************* Server连接检查 *********************
// 新增：测试Server连接功能的实现
// 使用axios请求/health端点来验证服务器是否正常运行
// 包含详细的错误处理和故障排除提示
async function checkServerConnection(
    serverUrl: string,
    isCurrent: () => boolean,
) {
    const progressWindow = new ztoolkit.ProgressWindow(
        prefText("connectionTitle"),
        { closeOnClick: false, closeTime: -1 },
    ).createLine({
        text: prefText("checking"),
        type: "default",
        progress: 50,
    });
    progressWindow.show();

    try {
        const get = (url: string, timeout = 10_000) =>
            axios.get(url, {
                timeout,
                headers: { "Cache-Control": "no-cache" },
                validateStatus: () => true,
            });
        const pooled = poolSelected();
        const result = await discoverLocalServerHealth(serverUrl, get, {
            requireLocalPool: pooled,
            preferredVersion: pluginVersion,
            probeGet: (url) => get(url, 1_500),
            readDiscoveryPort: readLocalPortDiscoveryFile,
        });
        if (pooled) {
            const data = await fetchPoolCatalog(result.serverUrl);
            if (data.accountPool !== true || !isPoolCatalog(data.pools))
                throw new Error(getString("operation-error-pool-server"));
            const ids = poolIds(String(getPref("accountPoolId")));
            const library =
                Zotero.getActiveZoteroPane()?.getSelectedLibraryID?.();
            const issue = poolIssue(
                ids,
                getPref("poolBatchSplit") === true,
                data.pools,
                library || undefined,
            );
            if (issue) throw new Error(getString(issue));
            if (ids.length > 1 && data.multiAccountPool !== true)
                throw new Error(getString("operation-error-pool-upgrade"));
        }
        if (!isCurrent()) {
            progressWindow.close();
            return null;
        }
        const version = result.version;
        progressWindow.changeLine({
            text: prefText("successLine", version),
            type: "success",
            progress: 100,
        });
        setTimeout(() => {
            progressWindow.close();
            if (!isCurrent()) return;
            ztoolkit.getGlobal("alert")(
                prefText("successAlert", result.serverUrl, version) +
                    (result.autoSynced
                        ? "\n" +
                          getString("operation-server-port-synced", {
                              args: { address: serverUrl },
                          })
                        : ""),
            );
        }, 1000);
        return result;
    } catch (error) {
        if (!isCurrent()) {
            progressWindow.close();
            return null;
        }
        ztoolkit.log("Server connection failed");
        const message =
            formatServerRequestError(
                error,
                (key, args) => getString(key, { args }),
                "connection-test",
            ) ?? errorMessage(error);

        progressWindow.changeLine({
            text: message.split("\n", 1)[0],
            type: "error",
            progress: 100,
        });
        setTimeout(() => {
            progressWindow.close();
            if (!isCurrent()) return;
            showActionableErrorDialog({
                message,
                serverUrl:
                    error instanceof ServerRequestError &&
                    error.kind !== "invalid-address" &&
                    error.kind !== "missing-address"
                        ? serverUrl
                        : undefined,
                fallbackAlert: ztoolkit.getGlobal("alert"),
            });
        }, 1500);
        return null;
    }
}
