/* eslint-disable no-undef */
pref("__prefsPrefix__.new_serverip", "http://127.0.0.1:8891");

pref("__prefsPrefix__.sourceLang", "en");
pref("__prefsPrefix__.targetLang", "zh-CN");
pref("__prefsPrefix__.sourceLangSelect", "en");
pref("__prefsPrefix__.targetLangSelect", "zh-CN");

pref("__prefsPrefix__.engine", "pdf2zh_next");
pref("__prefsPrefix__.engineSelect", "pdf2zh_next");

pref("__prefsPrefix__.service", "bing");
pref("__prefsPrefix__.serviceSelect", "bing");
pref("__prefsPrefix__.next_service", "siliconflowfree");
pref("__prefsPrefix__.next_serviceSelect", "siliconflowfree");
pref("__prefsPrefix__.accountPoolId", "");
pref("__prefsPrefix__.poolBatchSplit", false);
pref("__prefsPrefix__.llmFailover", false);
pref("__prefsPrefix__.llmFailoverConsent", false);

pref("__prefsPrefix__.skipLastPages", 0);
pref("__prefsPrefix__.threadNum", 4);
pref("__prefsPrefix__.qps", 10);
pref("__prefsPrefix__.poolSize", 0);
pref("__prefsPrefix__.rename", true);
pref("__prefsPrefix__.renameStyle", "shortTitle");
pref("__prefsPrefix__.renamePrefixLength", 20);
pref("__prefsPrefix__.renameTemplate", "{titlePrefix}-{year}-{service}-{type}");
pref("__prefsPrefix__.showProgress", true);

// pdf1x
pref("__prefsPrefix__.skipSubsetFonts", false);
pref("__prefsPrefix__.babeldoc", false);
pref("__prefsPrefix__.fontFile", "");

// pdf2x
pref("__prefsPrefix__.fontFamily", "auto");
pref("__prefsPrefix__.typography", "");
// Match BabelDOC's default: original page/content first. In LR mode this means original on the left.
pref("__prefsPrefix__.transFirst", false);
pref("__prefsPrefix__.ocr", false);
pref("__prefsPrefix__.autoOcr", true);
pref("__prefsPrefix__.noWatermark", true);
pref("__prefsPrefix__.saveGlossary", false);
pref("__prefsPrefix__.glossaryFile", "");
// 选择文件那一刻就把内容存进设置; 翻译时不再读磁盘, 原文件移动/删除均不影响。
pref("__prefsPrefix__.glossaryCsv", "");
pref("__prefsPrefix__.disableGlossary", false);
pref("__prefsPrefix__.skipClean", false);
pref("__prefsPrefix__.disableRichTextTranslate", false);
pref("__prefsPrefix__.enhanceCompatibility", false);
pref("__prefsPrefix__.translateTableText", false);
// Keep new features opt-in for existing installations.
pref("__prefsPrefix__.prettierTables", false);
pref("__prefsPrefix__.ignoreCache", false);
pref("__prefsPrefix__.onlyIncludeTranslatedPage", false);

// Wenyi plugin defaults; keep the CLI's own preset unchanged.
pref("__prefsPrefix__.wenyi.prompt_genre", "academic");
pref("__prefsPrefix__.wenyi.book_understanding", "false");
pref("__prefsPrefix__.wenyi.translation_mode", "standard");
pref("__prefsPrefix__.wenyi.polish", "false");
pref("__prefsPrefix__.wenyi.review", "false");
pref("__prefsPrefix__.wenyi.annotation_alignment", "false");
pref("__prefsPrefix__.wenyi.bilingual_order", "target_first");

// Open the selected translation after import.
pref("__prefsPrefix__.mono-open", false);
pref("__prefsPrefix__.dual-open", false);

// llmapi
pref("__prefsPrefix__.dialog-service", "openaliked");
pref("__prefsPrefix__.dialog-serviceSelect", "openaliked");

pref("__prefsPrefix__.mathCompatibility", false);
