import type { TranslationOutput } from "./pdf2zhTypes";
import { getString } from "../utils/locale";
import readerToolbarStyles from "../../addon/content/readerToolbar.css";
import readerToolbarIcon from "../../addon/content/icons/favicon@0.5x.svg";

type ReaderInstance = _ZoteroTypes.ReaderInstance;
type ReaderLifecycle = ReaderInstance & {
    _isUninitialized: boolean;
    _isTabClosed: boolean;
    _isReaderInitialized: boolean;
};

interface ReaderToolbarEvent {
    reader: ReaderInstance;
    doc: Document;
    append: (...nodes: Element[]) => void;
}

interface ReaderToolbarRecord {
    hostWindow: Window;
    section?: HTMLDivElement;
    root: HTMLDivElement;
    listener: EventListener;
}

export class PDF2zhReaderUI {
    private static readonly records = new Map<
        ReaderInstance,
        ReaderToolbarRecord
    >();
    private static readonly rootId = "pdf2zh-reader-toolbar";
    private static readonly menuId = "pdf2zh-reader-menu";
    private static readonly stylesheetId = "pdf2zh-reader-toolbar-stylesheet";

    static renderToolbar(event: ReaderToolbarEvent): void {
        if (!addon.data.alive) return;
        const { reader } = event;
        if (!reader._window || reader.itemID == null) return;
        if (reader.type !== "pdf") return;
        const existingRecord = this.records.get(reader);
        if (existingRecord) {
            existingRecord.hostWindow = this.getReaderHostWindow(reader);
            event.append(existingRecord.root);
            existingRecord.section = this.getSection(existingRecord.root);
            return;
        }
        const document = event.doc;
        this.loadStylesheet(document);

        const root = document.createElement("div");
        root.id = this.rootId;
        const button = document.createElement("button");
        button.className = "pdf2zh-reader-toolbar-button";
        button.type = "button";
        const icon = document.createElement("img");
        icon.src = readerToolbarIcon;
        icon.className = "pdf2zh-reader-toolbar-icon";
        icon.alt = "";
        const chevron = document.createElement("span");
        chevron.className = "pdf2zh-reader-toolbar-chevron";
        chevron.setAttribute("aria-hidden", "true");
        button.append(icon, getString("prefs-menu-reader-translate"), chevron);
        button.setAttribute("aria-controls", this.menuId);
        button.setAttribute("aria-expanded", "false");

        const menu = document.createElement("div");
        menu.id = this.menuId;
        menu.hidden = true;
        const setMenuOpen = (open: boolean) => {
            menu.hidden = !open;
            button.setAttribute("aria-expanded", String(open));
        };

        const commands: { label: string; output?: TranslationOutput }[] = [
            {
                label: getString("prefs-menu-reader-mono"),
                output: "mono",
            },
            {
                label: getString("prefs-menu-reader-dual"),
                output: "dual",
            },
            {
                label: getString("prefs-menu-reader-settings"),
            },
        ];
        for (const command of commands) {
            const item = document.createElement("button");
            item.type = "button";
            item.textContent = command.label;
            item.addEventListener("click", () => {
                setMenuOpen(false);
                button.focus();
                if (command.output) {
                    addon.hooks.onDialogEvents({
                        output: command.output,
                        items: [this.getCurrentAttachment(reader)],
                        sourceWindow: this.getReaderHostWindow(reader),
                    });
                    return;
                }
                addon.hooks.openPreferences();
            });
            menu.append(item);
        }
        button.addEventListener("click", () => {
            setMenuOpen(menu.hidden);
        });
        root.addEventListener("keydown", (event) => {
            if (event.key !== "Escape" || menu.hidden) return;
            setMenuOpen(false);
            button.focus();
            event.preventDefault();
            event.stopPropagation();
        });
        root.addEventListener("focusout", (event) => {
            if (!root.contains(event.relatedTarget as Node | null)) {
                setMenuOpen(false);
            }
        });
        const listener: EventListener = (event) => {
            if (!root.contains(event.target as Node)) {
                setMenuOpen(false);
            }
        };
        document.addEventListener("click", listener);
        root.append(button, menu);
        event.append(root);
        this.records.set(reader, {
            hostWindow: this.getReaderHostWindow(reader),
            section: this.getSection(root),
            root,
            listener,
        });
    }

    static async attachExistingReaders(): Promise<void> {
        const readers = Zotero.Reader._readers as ReaderLifecycle[];
        await Promise.all(
            readers.map(async (reader) => {
                if (
                    !addon.data.alive ||
                    reader._isUninitialized ||
                    reader._isTabClosed ||
                    !reader._isReaderInitialized
                )
                    return;
                if (reader._initPromise) await reader._initPromise;
                if (
                    !addon.data.alive ||
                    !Zotero.Reader._readers.includes(reader) ||
                    reader._isUninitialized ||
                    reader._isTabClosed ||
                    !reader._isReaderInitialized
                )
                    return;
                if (reader.type !== "pdf") return;
                if (
                    !reader._window ||
                    reader.itemID == null ||
                    !reader._iframeWindow
                )
                    return;
                const document = reader._iframeWindow.document;
                const customSections = document.querySelector(
                    ".toolbar .end .custom-sections",
                );
                if (!customSections) return;
                if (!addon.data.alive) return;
                this.renderToolbar({
                    reader,
                    doc: document,
                    append: (node) => {
                        const section = document.createElement("div");
                        section.className = "section";
                        section.append(node);
                        customSections.append(section);
                    },
                });
            }),
        );
    }

    static removeToolbars(window?: Window): void {
        for (const [reader, record] of this.records) {
            if (window && record.hostWindow !== window) continue;
            record.root.ownerDocument.removeEventListener(
                "click",
                record.listener,
            );
            if (record.section) {
                record.section.replaceChildren();
                record.section.remove();
            } else {
                record.root.remove();
            }
            this.records.delete(reader);
            if (!record.root.ownerDocument.getElementById(this.rootId)) {
                record.root.ownerDocument
                    .getElementById(this.stylesheetId)
                    ?.remove();
            }
        }
    }

    static getReaderHostWindow(reader: ReaderInstance): Window {
        return reader._window!;
    }

    static getCurrentAttachment(reader: ReaderInstance): Zotero.Item {
        return Zotero.Items.get(reader.itemID!) as Zotero.Item;
    }

    private static loadStylesheet(document: Document): void {
        if (document.getElementById(this.stylesheetId)) return;
        // The Reader content document cannot load the addon's chrome URLs.
        const stylesheet = document.createElement("style");
        stylesheet.id = this.stylesheetId;
        stylesheet.textContent = readerToolbarStyles;
        document.head.append(stylesheet);
    }

    private static getSection(
        root: HTMLDivElement,
    ): HTMLDivElement | undefined {
        const parent = root.parentElement;
        return parent?.classList.contains("section")
            ? (parent as HTMLDivElement)
            : undefined;
    }
}
