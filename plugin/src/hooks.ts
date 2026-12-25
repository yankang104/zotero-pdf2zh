import { closeResponsesBridges } from "./modules/responsesBridge";
// lifecycle hooks
import { PDF2zhBasicFactory, PDF2zhUIFactory } from "./modules/pdf2zh";
import { PDF2zhHelperFactory } from "./modules/pdf2zhHelper";
import { PDF2zhReaderUI } from "./modules/pdf2zhReader";
import type {
    TranslationInvocation,
    TranslationOutput,
} from "./modules/pdf2zhTypes";
import { getString, initLocale } from "./utils/locale";
import { registerPrefsScripts } from "./modules/preferenceScript";

const readerToolbarHandler = PDF2zhReaderUI.renderToolbar.bind(PDF2zhReaderUI);
let prefsPaneId: string;

async function onStartup() {
    await Promise.all([
        Zotero.initializationPromise,
        Zotero.unlockPromise,
        Zotero.uiReadyPromise,
    ]);
    if (!addon.data.alive) return;
    initLocale(); // 初始化多语言
    prefsPaneId = await PDF2zhBasicFactory.registerPrefs(); // 注册偏好设置
    if (!addon.data.alive) return;
    await Promise.all(
        Zotero.getMainWindows().map((win) => onMainWindowLoad(win)),
    );
    Zotero.Reader.registerEventListener("renderToolbar", readerToolbarHandler);
    if (!addon.data.alive) {
        Zotero.Reader.unregisterEventListener(
            "renderToolbar",
            readerToolbarHandler,
        );
        return;
    }
    await PDF2zhReaderUI.attachExistingReaders();
    if (!addon.data.alive) {
        Zotero.Reader.unregisterEventListener(
            "renderToolbar",
            readerToolbarHandler,
        );
        return;
    }
}

async function onMainWindowLoad(win: Window): Promise<void> {
    // 注册右键菜单, 显示加载弹窗
    PDF2zhUIFactory.registerRightClickMenuItem(win);
}

async function onPrefsEvent(type: string, data: { [key: string]: any }) {
    switch (type) {
        case "load":
            await registerPrefsScripts(data.window);
            break;
        default:
            return;
    }
}

async function onMainWindowUnload(win: Window): Promise<void> {
    PDF2zhReaderUI.removeToolbars(win);
    win.document.querySelector("#pdf2zh-yk-progress")?.remove();
    // The toolkit is shared by all windows; only remove this window's menu.
    win.document
        .querySelector(`#zotero-itemmenu-${addon.data.config.addonRef}`)
        ?.remove();
    addon.data.dialog?.window?.close();
}

function onShutdown(): void {
    addon.data.alive = false;
    closeResponsesBridges();
    Zotero.Reader.unregisterEventListener(
        "renderToolbar",
        readerToolbarHandler,
    );
    PDF2zhReaderUI.removeToolbars();
    for (const win of Zotero.getMainWindows()) {
        win.document.querySelector("#pdf2zh-yk-progress")?.remove();
    }
    ztoolkit.unregisterAll();
    addon.data.dialog?.window?.close();
    // @ts-ignore - Plugin instance is not typed
    delete Zotero[addon.data.config.addonInstance];
}

/**
 * This function is just an example of dispatcher for Notify events.
 * Any operations should be placed in a function to keep this funcion clear.
 */
async function onNotify(
    event: string,
    type: string,
    ids: Array<string | number>,
    extraData: { [key: string]: any },
) {
    return;
}

function onShortcuts(type: string) {
    switch (type) {
        default:
            break;
    }
}

function onDialogEvents(invocation: TranslationInvocation | TranslationOutput) {
    return PDF2zhHelperFactory.processWorker(invocation);
}

function openPreferences() {
    Zotero.Utilities.Internal.openPreferences(prefsPaneId);
}

export default {
    onStartup,
    onShutdown,
    onMainWindowLoad,
    onMainWindowUnload,
    onNotify,
    onPrefsEvent,
    onShortcuts,
    onDialogEvents,
    openPreferences,
};
