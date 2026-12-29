# Zotero PDF2zh (YK) 4.2.28

Right-click a paper in Zotero to read the translation alongside the original or on its own. Each version appears as a new PDF under the same library item. Your original stays in place.

[Download the XPI](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.28/zotero-pdf-2-zh.xpi) · [Download server.zip](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.28/server.zip) · [Installation and upgrades](../docs/en/guide/installation.md) · [简体中文](../README.md)

![A sample page with the English original on the left and a Chinese translation on the right](../docs/public/yk/bilingual.png)

Version 4.2.26 preserves clipped fraction bars, improves recognition and copying of equals signs, and keeps subscripts with their variables across line breaks. After upgrading the Server, translate affected pages again from the original PDF. OpenAI, OpenAI-Liked and custom profiles let you switch between Chat Completions and Responses. Upgrade the plugin and Server together. Existing Chat profiles keep their current protocol.

## Translate your first paper on Windows x64

1. In [Zotero Desktop](https://www.zotero.org/download/), open **Tools → Plugins**. Click the gear, choose **Install Plugin From File** and select `zotero-pdf-2-zh.xpi`. Leave the XPI intact.
2. Extract all of `server.zip` into a writable folder. Double-click **`server/Start-Server-Windows.cmd`**. The first launch downloads Python, the engines, fonts and layout models. Wait for **翻译环境已就绪** (ready) and keep the window open.
3. Open **Settings → PDF2zh** and choose your languages. A fresh install translates English to Simplified Chinese using PDF2zh 2.x and SiliconFlow Free. You can try it without supplying a key. Availability and quotas depend on the provider.
4. Choose a short PDF with selectable text that you can share with the service. Right-click the original attachment and choose **Zotero PDF2zh (YK) → Translate to Bilingual PDF**. Open the new attachment under the paper. For a separate translated copy, run **Translate to Monolingual PDF** from the original.

Online providers receive document text and may charge for requests. The sample above uses a local test model to show the layout. Next time, start the same launcher and use the right-click menu again.

## What would you like to do next?

| Goal | Where to start |
| --- | --- |
| Use your own model or add a backup | [Create a profile, activate it and select the service](../docs/en/guide/configuration.md). |
| Translate a batch, cancel a job or find a missing attachment | [Select original PDFs and follow them in Web Monitor](../docs/en/guide/translation-options.md). |
| Enlarge the body text, swap sides or skip the references | [Adjust the reading layout](../docs/en/guide/translation-options.md#adjust-the-layout). |
| Keep technical vocabulary consistent | [Import a glossary](../docs/en/guide/configuration.md#custom-glossary). |
| Share one paper across accounts | [Configure a local account pool](../server/doc/account-pools.md#english-quick-start). Leave pool IDs empty for ordinary translation. |

[macOS, Linux and upgrades](../docs/en/guide/installation.md) · [Troubleshooting](../docs/en/guide/faq/index.md) · [Report a problem](https://github.com/yankang104/zotero-pdf2zh/issues) · [Release notes](../docs/releases/v4.2.28.md)

Maintained by [yankang104](https://github.com/yankang104) and based on [guaguastandup’s Zotero PDF2zh](https://github.com/guaguastandup/zotero-pdf2zh). [AGPLv3](../LICENSE)

[简体中文](../README.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Français](README.fr.md) · [Italiano](README.it.md)
