import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const markup = fs.readFileSync(
    new URL("../addon/content/preferences.xhtml", import.meta.url),
    "utf8",
);
const script = fs.readFileSync(
    new URL("../src/modules/preferenceScript.ts", import.meta.url),
    "utf8",
);
const code = ts.transpileModule(script + "\nexport { bindTypographyEditor };", {
    compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
    },
}).outputText;

test("role edits persist independently and resetting every role clears the override", () => {
    const prefs: Record<string, string> = {};
    const handlers = new Map<string, () => void>();
    const controls = Object.fromEntries(
        ["role", "scale", "family", "latin"].map((field) => {
            assert.ok(
                markup.includes(
                    `id="zotero-prefpane-__addonRef__-typography-${field}"`,
                ),
            );
            return [
                field,
                {
                    value: field === "role" ? "title" : "",
                    get valueAsNumber() {
                        return Number(this.value);
                    },
                    reportValidity() {
                        return (
                            this.valueAsNumber >= 75 &&
                            this.valueAsNumber <= 150
                        );
                    },
                    addEventListener(event: string, handler: () => void) {
                        assert.equal(event, "change");
                        handlers.set(field, handler);
                    },
                },
            ];
        }),
    );
    const document = {
        getElementById: (id: string) =>
            controls[id.replace("zotero-prefpane-test-typography-", "")],
    };
    const context = {
        exports: {} as { bindTypographyEditor(doc: typeof document): void },
        require: (id: string) =>
            id.endsWith("package.json")
                ? { config: { addonRef: "test" } }
                : {
                      getPref: (key: string) => prefs[key],
                      setPref: (key: string, value: string) => {
                          prefs[key] = value;
                      },
                  },
    };
    vm.runInNewContext(code, context);
    context.exports.bindTypographyEditor(document);
    const change = (field: string, value: string) => {
        controls[field].value = value;
        handlers.get(field)!();
    };
    assert.equal(controls.scale.value, "100");
    change("scale", "115");
    change("latin", "sans-serif");
    change("role", "caption");
    assert.equal(controls.scale.value, "100");
    change("family", "auto");
    change("scale", "999");
    assert.deepEqual(JSON.parse(prefs.typography), {
        title: { scale: 1.15, latin_family: "sans-serif" },
        caption: { family: "auto" },
    });
    change("role", "title");
    assert.equal(controls.scale.value, "115");
    assert.equal(controls.latin.value, "sans-serif");
    change("scale", "100");
    change("latin", "");
    change("role", "caption");
    change("family", "");
    assert.equal(prefs.typography, "{}");
});
