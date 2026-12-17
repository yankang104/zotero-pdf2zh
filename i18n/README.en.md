# Zotero PDF2zh (YK) 4.2.12

Translate an original PDF in Zotero and keep the bilingual or translated copy under the same item.

[简体中文](../README.md) · [English](README.en.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Français](README.fr.md) · [Italiano](README.it.md)

## Install on Windows x64

[Zotero XPI](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.12/zotero-pdf-2-zh.xpi) · [Server ZIP](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.12/server.zip) · [v4.2.12](https://github.com/yankang104/zotero-pdf2zh/releases/tag/v4.2.12)

1. In [Zotero Desktop](https://www.zotero.org/download/), open **Tools → Plugins**. Click the gear, choose **Install Plugin From File** and select `zotero-pdf-2-zh.xpi` without extracting it.
2. Extract all of `server.zip` into a new writable folder. Double-click **`server/Start-Server-Windows.cmd`** and keep the window open. Wait for **翻译环境已就绪** (ready).
3. Right-click an original PDF attachment and choose **Zotero PDF2zh (YK) → Translate to Bilingual PDF**. Open the new attachment under the same item.

At first launch, the launcher downloads Python, dependencies, the engines, fonts and layout models. Later launches reuse them. Online providers receive document text and may charge for requests. If you use YK 4.2.4 through 4.2.6, install this XPI manually once and keep your old Server folder.

![Settings preview rendered from the YK interface files with sample data.](../docs/public/yk/settings.png)

*Settings preview rendered from the YK interface files with sample data.*

[Windows / macOS / Linux](../docs/en/guide/installation.md) · [API & Server](../docs/en/guide/configuration.md) · [GitHub Issues](https://github.com/yankang104/zotero-pdf2zh/issues)

[YK · yankang104](https://github.com/yankang104/zotero-pdf2zh) · [Upstream · guaguastandup](https://github.com/guaguastandup/zotero-pdf2zh) · [AGPLv3](../LICENSE)
