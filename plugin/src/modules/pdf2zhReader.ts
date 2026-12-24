import type { TranslationOutput } from "./pdf2zhTypes";
import { getString } from "../utils/locale";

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
    reader: ReaderInstance;
    hostWindow: Window;
    section?: HTMLDivElement;
    root: HTMLDivElement;
    button: HTMLButtonElement;
    menu: HTMLDivElement;
    listener: EventListener;
}

export class PDF2zhReaderUI {
    private static readonly records = new Map<
        ReaderInstance,
        ReaderToolbarRecord
    >();
    private static readonly rootId = "pdf2zh-reader-toolbar";
    private static readonly buttonClass = "pdf2zh-reader-toolbar-button";
    private static readonly menuClass = "pdf2zh-reader-menu";
    private static readonly itemClass = "pdf2zh-reader-menu-item";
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
        root.className = "pdf2zh-reader-toolbar";
        const button = document.createElement("button");
        button.className = this.buttonClass;
        button.type = "button";
        const icon = document.createElement("img");
        icon.src = `chrome://${addon.data.config.addonRef}/content/icons/favicon@0.5x.svg`;
        icon.className = "pdf2zh-reader-toolbar-icon";
        icon.alt = "";
        icon.setAttribute("aria-hidden", "true");
        button.append(icon, addon.data.config.addonName);
        button.setAttribute("aria-haspopup", "menu");
        button.setAttribute("aria-expanded", "false");

        const menu = document.createElement("div");
        menu.className = this.menuClass;
        menu.setAttribute("role", "menu");
        menu.hidden = true;

        const attachment = this.getCurrentAttachment(reader);
        const commands: {
            id: string;
            label: string;
            output?: TranslationOutput;
        }[] = [
            {
                id: "dual",
                label: getString("prefs-menu-reader-dual"),
                output: "dual",
            },
            {
                id: "mono",
                label: getString("prefs-menu-reader-mono"),
                output: "mono",
            },
            {
                id: "settings",
                label: getString("prefs-menu-reader-settings"),
            },
        ];
        for (const command of commands) {
            const item = document.createElement("button");
            item.className = this.itemClass;
            item.type = "button";
            item.textContent = command.label;
            item.setAttribute("role", "menuitem");
            item.addEventListener("click", () => {
                menu.hidden = true;
                button.setAttribute("aria-expanded", "false");
                if (command.output) {
                    addon.hooks.onDialogEvents({
                        output: command.output,
                        items: [attachment],
                        sourceWindow: this.getReaderHostWindow(reader),
                    });
                    return;
                }
                addon.hooks.openPreferences();
            });
            menu.append(item);
        }
        button.addEventListener("click", () => {
            menu.hidden = !menu.hidden;
            button.setAttribute("aria-expanded", String(!menu.hidden));
        });
        root.addEventListener("keydown", (event) => {
            if (event.key !== "Escape" || menu.hidden) return;
            menu.hidden = true;
            button.setAttribute("aria-expanded", "false");
            button.focus();
            event.stopPropagation();
        });
        const listener: EventListener = (event) => {
            const target = event.target as Node;
            if (!root.contains(target)) {
                menu.hidden = true;
                button.setAttribute("aria-expanded", "false");
            }
        };
        document.addEventListener("click", listener);
        root.append(button, menu);
        event.append(root);
        this.records.set(reader, {
            reader,
            hostWindow: this.getReaderHostWindow(reader),
            section: this.getSection(root),
            root,
            button,
            menu,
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
            if (
                !record.root.ownerDocument.querySelector(`.${this.buttonClass}`)
            ) {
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
        const stylesheet = document.createElement("link");
        stylesheet.id = this.stylesheetId;
        stylesheet.rel = "stylesheet";
        stylesheet.href = `chrome://${addon.data.config.addonRef}/content/readerToolbar.css`;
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
