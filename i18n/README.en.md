# Zotero PDF2zh (YK) 4.2.6

Translate an original PDF in Zotero and keep the bilingual or translated copy under the same item.

[简体中文](../README.md) · [English](README.en.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Français](README.fr.md) · [Italiano](README.it.md)

## Install on Windows x64

[Zotero XPI](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.6/zotero-pdf-2-zh.xpi) · [Server ZIP](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.6/server.zip) · [v4.2.6](https://github.com/yankang104/zotero-pdf2zh/releases/tag/v4.2.6)

1. Install [Zotero](https://www.zotero.org/download/) and [uv](https://docs.astral.sh/uv/getting-started/installation/). Open a new PowerShell window and run `uv python install 3.12`.
2. Extract the entire ZIP into a fresh, writable folder. Run `server/Start-Server-Windows.cmd` and keep it open. The first run needs internet access.
3. In Zotero, choose **Tools → Plugins → Install Plugin From File** from the gear menu. Select the XPI. If you use YK 4.2.4, install this XPI manually once to restore plugin updates.
4. In PDF2zh settings, enter `http://127.0.0.1:8891` and check the connection. Right-click a one-page PDF and select bilingual translation. Online providers receive text and may charge for requests.

![Settings preview rendered from the YK interface files with sample data.](../docs/public/yk/settings.png)

*Settings preview rendered from the YK interface files with sample data.*

[Windows / macOS / Linux](../docs/en/guide/installation.md) · [API & Server](../docs/en/guide/configuration.md) · [GitHub Issues](https://github.com/yankang104/zotero-pdf2zh/issues)

[YK · yankang104](https://github.com/yankang104/zotero-pdf2zh) · [Upstream · guaguastandup](https://github.com/guaguastandup/zotero-pdf2zh) · [AGPLv3](../LICENSE)
