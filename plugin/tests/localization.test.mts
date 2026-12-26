import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

function read(path: string) {
    return fs.readFileSync(new URL(path, import.meta.url), "utf8");
}

function catalog(locale: string, file: string) {
    const source = read(`../addon/locale/${locale}/${file}.ftl`);
    const messages = new Map<string, string>();
    for (const [, key, body] of source.matchAll(
        /^([\w-]+)[ \t]*=([\s\S]*?)(?=^[\w-]+[ \t]*=|(?![\s\S]))/gm,
    )) {
        assert.ok(!messages.has(key), `Duplicate ${locale}/${file}: ${key}`);
        assert.ok(body.trim(), `Empty ${locale}/${file}: ${key}`);
        messages.set(key, body);
    }
    return messages;
}

const preferences = read("../addon/content/preferences.xhtml");

test("Fluent catalogs have matching keys, attributes and variables", () => {
    for (const file of ["addon", "preferences"]) {
        const en = catalog("en-US", file);
        const zh = catalog("zh-CN", file);
        assert.ok(en.size > 0);
        assert.deepEqual([...en.keys()].sort(), [...zh.keys()].sort());
        const signature = (body: string) =>
            [...new Set(body.match(/\$[\w-]+|\.[\w-]+(?=\s*=)/g))].sort();
        for (const [key, value] of en) {
            assert.deepEqual(signature(value), signature(zh.get(key)!), key);
        }
        if (file === "preferences") {
            for (const [, key] of preferences.matchAll(
                /data-l10n-id="([\w-]+)"/g,
            )) {
                assert.ok(en.has(key), `Missing preference ${key}`);
            }
        }
    }
});

test("all native XUL buttons and menu items have localized labels", () => {
    for (const locale of ["en-US", "zh-CN"]) {
        const messages = catalog(locale, "preferences");
        const ids = [
            ...preferences.matchAll(
                /<(?:button|menuitem)\b[^>]+data-l10n-id="([\w-]+)"/g,
            ),
        ].map(([, key]) => key);
        assert.ok(ids.includes("pref-glossary-file-clear"));
        ids.push("pref-llmapi-deactivate");
        for (const key of ids) {
            assert.match(messages.get(key) ?? "", /\.label\s*=\s*\S+/, key);
        }
    }
});

test("global font choices keep their saved values and localize the XUL label", () => {
    const menu = preferences
        .split('preference="extensions.zotero.__addonRef__.fontFamily"')[1]
        .split("</menulist>")[0];
    const items = [...menu.matchAll(/<menuitem\b[^>]+>/g)].map(
        ([item]) => item,
    );
    assert.deepEqual(
        items.map((item) => item.match(/value="([^"]+)"/)?.[1]),
        ["auto", "serif", "sans-serif", "script"],
    );
    for (const locale of ["en-US", "zh-CN"]) {
        const messages = catalog(locale, "preferences");
        for (const item of items) {
            const key = item.match(/data-l10n-id="([\w-]+)"/)?.[1];
            assert.ok(key, item);
            assert.match(messages.get(key) ?? "", /\.label\s*=\s*\S+/);
        }
    }
});

test("the monitor translates help links, notices and sound controls on language change", () => {
    const source = read("../../server/index.html");
    const code = source.slice(
        source.indexOf("const I18N ="),
        source.indexOf("function toggleLanguage()"),
    );
    const banner = source.split('id="helpNoticeBanner">')[1].split("</div>")[0];
    const elements = [...banner.matchAll(/data-i18n="([\w-]+)"/g)].map(
        ([, key]) => ({ getAttribute: () => key, textContent: "" }),
    );
    assert.ok(elements.length > 0);
    const sound = { title: "" };
    const ui = vm.runInNewContext(
        `${code}\n({I18N, set(lang) { currentLang = lang; applyLanguage(); }})`,
        {
            localStorage: { getItem: () => "zh" },
            document: {
                documentElement: {},
                getElementById: (id: string) =>
                    id === "soundBtn" ? sound : null,
                querySelectorAll: () => elements,
            },
            updateTasks() {},
            lastTasksList: [],
            displayHistory() {},
            getLocalHistory() {},
            loadServerConfig() {},
            doctorLoadedOnce: false,
        },
    );
    assert.deepEqual(
        Object.keys(ui.I18N.en).sort(),
        Object.keys(ui.I18N.zh).sort(),
    );
    for (const [, key] of source.matchAll(
        /(?:data-i18n="|\bt\(["'])([\w-]+)["']/g,
    )) {
        assert.ok(ui.I18N.en[key] && ui.I18N.zh[key], key);
    }
    ui.set("en");
    assert.match(sound.title, /sound/i);
    assert.match(elements.map((el) => el.textContent).join(" "), /GitHub/);
    assert.ok(
        elements.every(
            (el) => el.textContent && !/\p{Script=Han}/u.test(el.textContent),
        ),
    );
    ui.set("zh");
    assert.match(sound.title, /提示音/);
    assert.ok(elements.every((el) => /\p{Script=Han}/u.test(el.textContent)));
});
