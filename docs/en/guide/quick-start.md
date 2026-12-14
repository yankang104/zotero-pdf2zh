# Quick start with Zotero PDF2zh (YK)

1. Download `zotero-pdf-2-zh.xpi` and `server.zip` from the same [YK release](https://github.com/yankang104/zotero-pdf2zh/releases).
2. Install [uv](https://docs.astral.sh/uv/getting-started/installation/) and run `uv python install 3.12` in a new terminal. Extract the ZIP. On Windows x64, double-click `server/Start-Server-Windows.cmd`. Keep the window open. For macOS, Linux or Docker, see the [installation guide](./installation.md).
3. In Zotero, use **Tools → Plugins → Install Plugin From File** to open the XPI. Set **Settings → PDF2zh → Server address** to `http://127.0.0.1:8891` or the address shown in the terminal. Click **Check Connection**.
4. Right-click a one-page original PDF and choose **Zotero PDF2zh (YK) → Translate to Bilingual PDF**. Online providers receive the text, so use a non-sensitive sample. The first job may download dependencies, fonts and models. Open the new attachment under the same item.

[Full instructions](./installation.md) · [Configuration](./configuration.md) · [Troubleshooting](./faq/index.md)
