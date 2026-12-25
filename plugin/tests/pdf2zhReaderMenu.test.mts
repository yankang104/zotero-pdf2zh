import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { stripTypeScriptTypes } from "node:module";

class FakeElement {
    readonly children: Array<FakeElement | string> = [];
    readonly attributes = new Map<string, string>();
    readonly listeners = new Map<string, (event: any) => unknown>();
    parent?: FakeElement;
    id = "";
    className = "";
    textContent = "";
    src = "";
    type = "";
    hidden = false;
    ownerDocument: FakeDocument;
    readonly tagName: string;
    style = {
        setProperty: (name: string, value: string) => {
            this.styles.set(name, value);
        },
    };
    readonly styles = new Map<string, string>();

    constructor(ownerDocument: FakeDocument, tagName: string) {
        this.ownerDocument = ownerDocument;
        this.tagName = tagName;
    }

    get classList() {
        return {
            add: (name: string) => {
                const classes = new Set(
                    this.className.split(/\s+/).filter(Boolean),
                );
                classes.add(name);
                this.className = Array.from(classes).join(" ");
            },
            contains: (name: string) =>
                this.className.split(/\s+/).includes(name),
        };
    }

    get parentElement() {
        return this.parent;
    }

    append(...nodes: Array<FakeElement | string>) {
        for (const node of nodes) {
            if (typeof node === "string") {
                this.children.push(node);
                continue;
            }
            if (node.parent) {
                node.parent.children.splice(
                    node.parent.children.indexOf(node),
                    1,
                );
            }
            node.parent = this;
            this.children.push(node);
            this.ownerDocument.index(node);
        }
    }

    replaceChildren(...nodes: Array<FakeElement | string>) {
        for (const child of this.children) {
            if (typeof child === "string") continue;
            child.parent = undefined;
            this.ownerDocument.unindex(child);
        }
        this.children.length = 0;
        this.append(...nodes);
    }

    setAttribute(name: string, value: string) {
        this.attributes.set(name, value);
    }

    getAttribute(name: string) {
        return this.attributes.get(name) ?? null;
    }

    removeAttribute(name: string) {
        this.attributes.delete(name);
    }

    addEventListener(name: string, listener: (event: any) => unknown) {
        this.listeners.set(name, listener);
    }

    removeEventListener(name: string, listener: (event: any) => unknown) {
        if (this.listeners.get(name) === listener) this.listeners.delete(name);
    }

    click() {
        return this.listeners.get("click")?.({ target: this });
    }

    focus() {}

    contains(target: FakeElement) {
        return (
            this === target ||
            this.children.some(
                (child) => typeof child !== "string" && child.contains(target),
            )
        );
    }

    remove() {
        if (!this.parent) return;
        this.parent.children.splice(this.parent.children.indexOf(this), 1);
        this.ownerDocument.unindex(this);
        this.parent = undefined;
    }
}

class FakeDocument {
    readonly elements = new Map<string, FakeElement>();
    readonly listeners = new Map<string, (event: any) => unknown>();
    readonly documentElement = new FakeElement(this, "html");
    readonly head = new FakeElement(this, "head");
    readonly body = new FakeElement(this, "body");
    readonly itemPopup = new FakeElement(this, "menupopup");
    readonly customSections = new FakeElement(this, "div");

    constructor() {
        this.itemPopup.id = "zotero-itemmenu";
        this.customSections.className = "custom-sections";
        const end = new FakeElement(this, "div");
        end.className = "end";
        end.append(this.customSections);
        const toolbar = new FakeElement(this, "div");
        toolbar.className = "toolbar";
        toolbar.append(end);
        this.index(this.itemPopup);
        this.documentElement.append(this.head, this.body, toolbar);
    }

    createElement(tagName: string) {
        return new FakeElement(this, tagName);
    }

    createElementNS(_namespace: string, tagName: string) {
        return this.createElement(tagName);
    }

    getElementById(id: string) {
        return this.elements.get(id) ?? null;
    }

    querySelector(selector: string) {
        if (selector === ".toolbar .end .custom-sections")
            return this.customSections;
        if (!selector.startsWith("#")) return null;
        return this.getElementById(selector.slice(1));
    }

    addEventListener(name: string, listener: (event: any) => unknown) {
        this.listeners.set(name, listener);
    }

    removeEventListener(name: string, listener: (event: any) => unknown) {
        if (this.listeners.get(name) === listener) this.listeners.delete(name);
    }

    index(node: FakeElement) {
        if (node.id) this.elements.set(node.id, node);
        for (const child of node.children) {
            if (typeof child !== "string") this.index(child);
        }
    }

    unindex(node: FakeElement) {
        if (node.id && this.elements.get(node.id) === node)
            this.elements.delete(node.id);
        for (const child of node.children) {
            if (typeof child !== "string") this.unindex(child);
        }
    }
}

function sourceModule(
    path: string,
    imports: Record<string, any>,
    context: any,
) {
    let source = fs.readFileSync(
        new URL(`../src/${path}`, import.meta.url),
        "utf8",
    );
    const exports = {} as Record<string, any>;
    const exportedNames = Array.from(
        source.matchAll(
            /^export\s+(?:class|function|const|let|var|enum)\s+([\w$]+)/gm,
        ),
        (match) => match[1],
    );
    source = stripTypeScriptTypes(source, { mode: "transform" });
    source = source.replace(
        /^import\s+\{([^}]*)\}\s+from\s+["']([^"']+)["'];/gm,
        (_statement, specifiers: string, moduleName: string) => {
            const bindings = specifiers
                .split(",")
                .map((specifier) => specifier.trim())
                .filter(
                    (specifier) => specifier && !specifier.startsWith("type "),
                )
                .map((specifier) => specifier.replace(/\s+as\s+/, ": "))
                .join(", ");
            return `const { ${bindings} } = require(${JSON.stringify(moduleName)});`;
        },
    );
    source = source.replace(
        /^import\s+([\w$]+)\s+from\s+["']([^"']+)["'];/gm,
        (_statement, name: string, moduleName: string) =>
            `const ${name} = require(${JSON.stringify(moduleName)}).default;`,
    );
    source = source.replace(
        /^export\s+(class|function|const|let|var|enum)\s+/gm,
        "$1 ",
    );
    source = source.replace(/^export\s+default\s+/gm, "exports.default = ");
    source += `\n${exportedNames.map((name) => `exports.${name} = ${name};`).join("\n")}`;
    const run = vm.runInContext(
        `(function(require, exports) { ${source}\n})`,
        context,
    );
    run((name: string) => {
        assert.ok(name in imports, `Unmocked module: ${name}`);
        return imports[name];
    }, exports);
    return exports;
}

function createWindow() {
    const document = new FakeDocument();
    return {
        document,
        closed: false,
        alerts: [] as string[],
        alert(message: string) {
            this.alerts.push(message);
        },
    };
}

function createReader(
    itemID: number,
    sourceWindow = createWindow(),
    readerWindow = createWindow(),
) {
    return {
        itemID,
        type: "pdf",
        _isReaderInitialized: true,
        _isUninitialized: false,
        _isTabClosed: false,
        _window: sourceWindow,
        _iframeWindow: readerWindow,
        sourceWindow,
        readerWindow,
    };
}

function createIntegratedHarness() {
    const mainWindow = createWindow();
    const mainWindows = [mainWindow];
    const readers: any[] = [];
    const items = new Map<number, any>();
    const selectedItems: any[] = [];
    const invocations: any[] = [];
    const openedPreferences: string[] = [];
    const registrations: Array<{
        name: string;
        handler: (event: any) => unknown;
    }> = [];
    const unregistrations: Array<[string, (event: any) => unknown]> = [];
    const registeredMenus: any[] = [];
    const addon: any = {
        data: {
            alive: true,
            config: {
                addonRef: "pdf2zh-yk",
                addonName: "Zotero PDF2zh (YK)",
                addonID: "pdf2zh-test",
                addonInstance: "pdf2zhYK",
            },
        },
        hooks: {},
    };
    const Zotero: any = {
        initializationPromise: Promise.resolve(),
        unlockPromise: Promise.resolve(),
        uiReadyPromise: Promise.resolve(),
        PreferencePanes: { register: async () => "pdf2zh-pane" },
        getMainWindows: () => mainWindows,
        getMainWindow: () => mainWindow,
        Items: { get: (id: number) => items.get(id) },
        Reader: {
            _readers: readers,
            registerEventListener(
                name: string,
                handler: (event: any) => unknown,
            ) {
                registrations.push({ name, handler });
            },
            unregisterEventListener(
                name: string,
                handler: (event: any) => unknown,
            ) {
                unregistrations.push([name, handler]);
            },
        },
        Utilities: {
            Internal: {
                openPreferences: (pane: string) => openedPreferences.push(pane),
            },
        },
        logError() {},
        Promise: { delay: async () => {} },
    };
    const ztoolkit = {
        Menu: {
            register(target: FakeElement, options: any) {
                registeredMenus.push(options);
                const root = target.ownerDocument.createElement(options.tag);
                root.id = options.id;
                root.textContent = options.label;
                for (const childOptions of options.children ?? []) {
                    const child = target.ownerDocument.createElement(
                        childOptions.tag,
                    );
                    child.id = childOptions.id;
                    child.textContent = childOptions.label;
                    child.commandListener = childOptions.commandListener;
                    root.append(child);
                }
                target.append(root);
            },
        },
        unregisterAll() {},
        getGlobal: (name: string) =>
            name === "ZoteroPane"
                ? { getSelectedItems: () => selectedItems }
                : {},
    };
    const context = vm.createContext({
        addon,
        Zotero,
        ztoolkit,
        rootURI: "test/",
    });
    const locale = {
        getString: (key: string) => key,
        initLocale() {},
    };
    const reader = sourceModule(
        "modules/pdf2zhReader.ts",
        {
            "../utils/locale": locale,
            "../../addon/content/readerToolbar.css": {
                default: fs.readFileSync(
                    new URL(
                        "../addon/content/readerToolbar.css",
                        import.meta.url,
                    ),
                    "utf8",
                ),
            },
            "../../addon/content/icons/favicon@0.5x.svg": {
                default: "data:image/svg+xml,test-icon",
            },
        },
        context,
    );
    const menuFactory = sourceModule(
        "modules/pdf2zh.ts",
        { "../utils/locale": locale, "zotero-plugin-toolkit": {} },
        context,
    );
    const hooks = sourceModule(
        "hooks.ts",
        {
            "./modules/pdf2zh": menuFactory,
            "./modules/pdf2zhHelper": {
                PDF2zhHelperFactory: {
                    processWorker: (invocation: any) =>
                        invocations.push(invocation),
                },
            },
            "./modules/pdf2zhReader": reader,
            "./modules/pdf2zhTypes": {},
            "./utils/locale": locale,
            "./modules/preferenceScript": {
                registerPrefsScripts: async () => {},
            },
        },
        context,
    ).default;
    addon.hooks = hooks;
    return {
        addon,
        hooks,
        mainWindow,
        readers,
        items,
        selectedItems,
        invocations,
        openedPreferences,
        registrations,
        unregistrations,
        registeredMenus,
        reader,
    };
}

function findElement(root: FakeElement, textContent: string) {
    if (root.textContent === textContent) return root;
    for (const child of root.children) {
        if (typeof child === "string") continue;
        const match = findElement(child, textContent);
        if (match) return match;
    }
    return undefined;
}

function findElementByClass(root: FakeElement, className: string) {
    if (root.classList.contains(className)) return root;
    for (const child of root.children) {
        if (typeof child === "string") continue;
        const match = findElementByClass(child, className);
        if (match) return match;
    }
    return undefined;
}

function appendReaderSection(
    document: FakeDocument,
    customSections: FakeElement,
    appendedNodes: FakeElement[],
) {
    return (...nodes: FakeElement[]) => {
        appendedNodes.push(...nodes);
        const section = document.createElement("div");
        section.className = "section";
        section.append(...nodes);
        customSections.append(section);
    };
}

test("Reader toolbar appends synchronously and routes only its item, output, and source window", () => {
    const run = createIntegratedHarness();
    const sourceWindow = createWindow();
    const readerWindow = createWindow();
    const attachment = { id: 73, libraryID: 9 };
    run.items.set(73, attachment);
    const reader = createReader(73, sourceWindow, readerWindow);
    const appendedNodes: FakeElement[] = [];

    run.reader.PDF2zhReaderUI.renderToolbar({
        reader,
        doc: readerWindow.document,
        append: appendReaderSection(
            readerWindow.document,
            readerWindow.document.customSections,
            appendedNodes,
        ),
    });

    assert.equal(appendedNodes.length, 1);
    const appendedRoot = appendedNodes[0];
    const toolbarButton = findElementByClass(
        appendedRoot,
        "pdf2zh-reader-toolbar-button",
    );
    const bilingualItem = findElement(appendedRoot, "prefs-menu-reader-dual");
    assert.ok(toolbarButton);
    assert.ok(bilingualItem);
    toolbarButton.click();
    bilingualItem.click();

    const rerenderedNodes: FakeElement[] = [];
    run.reader.PDF2zhReaderUI.renderToolbar({
        reader,
        doc: readerWindow.document,
        append: appendReaderSection(
            readerWindow.document,
            readerWindow.document.customSections,
            rerenderedNodes,
        ),
    });

    assert.equal(run.invocations.length, 1);
    assert.equal(run.invocations[0].output, "dual");
    assert.equal(run.invocations[0].items[0], attachment);
    assert.equal(run.invocations[0].sourceWindow, sourceWindow);
    assert.equal(rerenderedNodes.length, 1);
    assert.equal(rerenderedNodes[0], appendedRoot);
    assert.equal(
        rerenderedNodes[0].parentElement?.classList.contains("section"),
        true,
    );
});

test("Reader renders a styled dropdown with a bundled icon and routes all three actions", async () => {
    const run = createIntegratedHarness();
    await run.hooks.onStartup();
    const reader = createReader(73);
    const document = reader.readerWindow.document;
    const appendedNodes: FakeElement[] = [];
    run.registrations[0].handler({
        reader,
        doc: document,
        append: appendReaderSection(
            document,
            document.customSections,
            appendedNodes,
        ),
    });

    const stylesheet = document.getElementById(
        "pdf2zh-reader-toolbar-stylesheet",
    );
    assert.equal(stylesheet?.tagName, "style");
    assert.match(stylesheet.textContent, /-moz-window-dragging:\s*no-drag/);
    const button = findElementByClass(
        appendedNodes[0],
        "pdf2zh-reader-toolbar-button",
    );
    const menu = document.getElementById("pdf2zh-reader-menu");
    assert.ok(button && menu);
    const icon = findElementByClass(button, "pdf2zh-reader-toolbar-icon");
    assert.equal(icon?.src, "data:image/svg+xml,test-icon");
    assert.ok(findElementByClass(button, "pdf2zh-reader-toolbar-chevron"));
    assert.equal(button.getAttribute("aria-controls"), menu.id);
    assert.equal(menu.hidden, true);
    assert.deepEqual(
        menu.children.map((item) =>
            typeof item === "string" ? item : item.textContent,
        ),
        [
            "prefs-menu-reader-mono",
            "prefs-menu-reader-dual",
            "prefs-menu-reader-settings",
        ],
    );

    const attachment = { id: 73, libraryID: 9 };
    run.items.set(73, attachment);
    for (const output of ["dual", "mono"]) {
        button.click();
        assert.equal(menu.hidden, false);
        assert.equal(button.getAttribute("aria-expanded"), "true");
        const item = findElement(menu, `prefs-menu-reader-${output}`);
        assert.ok(item);
        item.click();
        assert.equal(menu.hidden, true);
        assert.equal(button.getAttribute("aria-expanded"), "false");
    }
    assert.deepEqual(
        run.invocations.map(({ output, items }) => [output, items[0]]),
        [
            ["dual", attachment],
            ["mono", attachment],
        ],
    );

    button.click();
    const settings = findElement(menu, "prefs-menu-reader-settings");
    assert.ok(settings);
    settings.click();
    assert.deepEqual(run.openedPreferences, ["pdf2zh-pane"]);
    assert.equal(menu.hidden, true);

    button.click();
    document.listeners.get("click")?.({ target: document.body });
    assert.equal(menu.hidden, true);
});

test("Reader with no resolvable attachment never falls back to selected library items", () => {
    const run = createIntegratedHarness();
    const fallbackItem = { id: 81, libraryID: 9 };
    run.selectedItems.push(fallbackItem);
    const sourceWindow = createWindow();
    const readerWindow = createWindow();
    const reader = createReader(404, sourceWindow, readerWindow);
    const appendRoot: FakeElement[] = [];

    run.reader.PDF2zhReaderUI.renderToolbar({
        reader,
        doc: readerWindow.document,
        append: appendReaderSection(
            readerWindow.document,
            readerWindow.document.customSections,
            appendRoot,
        ),
    });
    const monoItem = findElement(appendRoot[0], "prefs-menu-reader-mono");
    assert.ok(monoItem);
    monoItem.click();

    assert.equal(run.invocations.length, 1);
    assert.equal(run.invocations[0].items[0], undefined);
    assert.notEqual(run.invocations[0].items[0], fallbackItem);
});

test("startup registers Reader toolbar, attaches an initialized Reader, and unregisters the same event handler", async () => {
    const run = createIntegratedHarness();
    let resolveReaderInit!: () => void;
    const readerInit = new Promise<void>((resolve) => {
        resolveReaderInit = resolve;
    });
    const sourceWindow = createWindow();
    const readerWindow = createWindow();
    const attachment = { id: 95, libraryID: 2 };
    const reader = createReader(95, sourceWindow, readerWindow);
    reader._initPromise = readerInit;
    run.items.set(95, attachment);
    run.readers.push(reader);

    const startup = run.hooks.onStartup();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(run.registrations.length, 1);
    assert.equal(run.registrations[0].name, "renderToolbar");
    assert.equal(readerWindow.document.customSections.children.length, 0);
    resolveReaderInit();
    await startup;

    assert.equal(readerWindow.document.customSections.children.length, 1);
    assert.equal(
        readerWindow.document.customSections.children[0].className,
        "section",
    );
    assert.equal(
        readerWindow.document.customSections.children[0].children.length,
        1,
    );
    const registeredHandler = run.registrations[0].handler;
    const newlyOpenedReader = createReader(101, createWindow(), createWindow());
    const newlyOpenedNodes: FakeElement[] = [];
    registeredHandler({
        reader: newlyOpenedReader,
        doc: newlyOpenedReader.readerWindow.document,
        append: appendReaderSection(
            newlyOpenedReader.readerWindow.document,
            newlyOpenedReader.readerWindow.document.customSections,
            newlyOpenedNodes,
        ),
    });
    assert.equal(newlyOpenedNodes.length, 1);
    assert.equal(
        newlyOpenedReader.readerWindow.document.customSections.children.length,
        1,
    );
    await run.hooks.onShutdown();
    assert.deepEqual(run.unregistrations, [
        ["renderToolbar", registeredHandler],
    ]);
});

function createHelperHarness() {
    const batches: Array<{
        output: string;
        item: any;
        release: () => void;
    }> = [];
    const processor = {
        async processBatch(tasks: any[]) {
            let release!: () => void;
            const waiting = new Promise<void>((resolve) => {
                release = resolve;
            });
            const task = tasks[0];
            batches.push({
                output: task.config.mono === "true" ? "mono" : "dual",
                item: task.item,
                release,
            });
            await waiting;
            return {
                total: tasks.length,
                succeeded: tasks.length,
                partial: 0,
                failed: 0,
                cancelled: 0,
                notSubmitted: 0,
            };
        },
    };
    class FileProcessor {
        static getInstance() {
            return processor;
        }
    }
    class AttachmentImporter {
        constructor(_operations: any) {}
    }
    class ServerRequestError extends Error {}
    class FileProcessingError extends Error {}
    const pdfType = {
        MONO: "mono",
        DUAL: "dual",
        ORIGIN: "origin",
        UNKNOWN: "unknown",
    };
    const importedTypes = new Proxy(
        { PDFType: pdfType },
        { get: (target, property) => Reflect.get(target, property) },
    );
    const context = vm.createContext({
        addon: { data: { config: { addonRef: "pdf2zh-yk" } } },
        PathUtils: { filename: () => "paper.pdf" },
        Zotero: { Promise: { delay: async () => {} } },
        ztoolkit: {
            getGlobal: () => ({ getSelectedItems: () => [] }),
            log() {},
        },
    });
    const locale = { getString: (key: string) => key };
    const modules = {
        "../utils/prefs": { getPref: () => false, setPref() {} },
        "../utils/locale": locale,
        "../../package.json": { version: "test" },
        "./llmApiPreferences": {
            getActiveProvider() {},
            getProviderCandidates: () => [],
        },
        "./pdf2zhRequest": { buildPdfRequest() {}, checkProviders() {} },
        "./pdf2zhPool": {
            isPoolCatalog() {},
            poolIds() {},
            poolIssue() {},
            poolSelection() {},
        },
        "./errorCatalog": { sourcePages() {} },
        "./pdf2zhFileProcessor": {
            FileProcessor,
            processSingleFile: async () => "succeeded",
        },
        "./pdf2zhAttachmentImport": {
            AttachmentImporter,
            storageLeafName: (name: string) => name,
        },
        "./pdf2zhTableMode": { tableModeFromPref() {} },
        "./pdf2zhAttachmentUtils": {
            classifyPDFFileName: () => "origin",
            isPDFPath: () => true,
            stringList: () => [],
            validatePDFBytes() {},
        },
        "./pdf2zhTypes": importedTypes,
        "./wenyiConfig": { translationConfig: {} },
        axios: { default: { get: async () => ({ status: 200, data: {} }) } },
        "./pdf2zhGlossary": { readGlossaryFile: async () => "" },
        "./pdf2zhWenyiSupport": { supportsWenyi: () => true },
        "./pdf2zhServerErrors": {
            FileProcessingError,
            ServerRequestError,
            errorMessage: (error: unknown) => String(error),
            fetchServerHealth: async () => ({ data: {} }),
            fetchPoolCatalog: async () => ({}),
            formatServerRequestError: () => undefined,
            discoverLocalServerHealth: async (serverUrl: string) => ({
                serverUrl,
                capabilities: {},
                autoSynced: false,
                supportsGlossaryUpload: false,
            }),
            readLocalPortDiscoveryFile: async () => undefined,
            showActionableErrorDialog() {},
            isConnectionFailure: () => false,
            withServerTransport: async (
                _url: string,
                _phase: string,
                run: () => unknown,
            ) => run(),
        },
        "./pdf2zhTaskClient": {
            cancelTask: async () => {},
            submitTask: async () => ({}),
            waitForTask: async () => ({}),
        },
    };
    const helper = sourceModule(
        "modules/pdf2zhHelper.ts",
        modules,
        context,
    ).PDF2zhHelperFactory;
    helper.getServerConfig = (output: string) => ({
        serverUrl: "http://127.0.0.1:8891",
        engine: "pdf2zh",
        mono: String(output === "mono"),
        dual: String(output === "dual"),
    });
    helper.snapshotProviders = () => null;
    helper.validatePDFAttachment = async (item: any) => ({
        attachment: item,
        filepath: "/papers/paper.pdf",
    });
    helper.getFileType = () => pdfType.ORIGIN;
    return { helper, batches };
}

async function waitForBatchCount(batches: any[], expected: number) {
    while (batches.length < expected) {
        await new Promise((resolve) => setImmediate(resolve));
    }
}

test("duplicate Reader submissions lock by attachment and output, then release on completion", async () => {
    const run = createHelperHarness();
    const item = { id: 114, libraryID: 6 };
    const sourceWindow = createWindow();
    const monoInvocation = { output: "mono", items: [item], sourceWindow };
    const dualInvocation = { output: "dual", items: [item], sourceWindow };

    const firstMono = run.helper.processWorker(monoInvocation);
    await waitForBatchCount(run.batches, 1);
    const duplicateMono = run.helper.processWorker(monoInvocation);
    await duplicateMono;
    assert.equal(run.batches.length, 1);

    const firstDual = run.helper.processWorker(dualInvocation);
    await waitForBatchCount(run.batches, 2);
    assert.deepEqual(
        run.batches.map((batch) => batch.output),
        ["mono", "dual"],
    );

    run.batches[0].release();
    await firstMono;
    const retriedMono = run.helper.processWorker(monoInvocation);
    await waitForBatchCount(run.batches, 3);
    assert.equal(run.batches[2].output, "mono");
    run.batches[2].release();
    run.batches[1].release();
    await Promise.all([retriedMono, firstDual]);
});

test("existing right-click menu stays singular and keeps both output commands", async () => {
    const run = createIntegratedHarness();
    await run.hooks.onMainWindowLoad(run.mainWindow);
    await run.hooks.onMainWindowLoad(run.mainWindow);

    assert.equal(run.registeredMenus.length, 1);
    assert.deepEqual(
        Array.from(run.registeredMenus[0].children, (item: any) => item.label),
        ["prefs-menu-translate-mono", "prefs-menu-translate-dual"],
    );
    for (const item of run.registeredMenus[0].children) item.commandListener();
    assert.deepEqual(run.invocations, ["mono", "dual"]);
});
