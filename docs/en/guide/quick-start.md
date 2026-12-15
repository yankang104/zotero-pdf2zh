# Zotero PDF2zh (YK) 4.2.10 on Windows x64

[Download the XPI](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.10/zotero-pdf-2-zh.xpi) · [Download server.zip](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.10/server.zip)

1. In [Zotero Desktop](https://www.zotero.org/download/), open **Tools → Plugins**. Click the gear, choose **Install Plugin From File** and select `zotero-pdf-2-zh.xpi` without extracting it.
2. Extract all of `server.zip` into a new writable folder. Double-click **`server/Start-Server-Windows.cmd`** and keep the window open. Wait for **翻译环境已就绪** (ready).
3. Right-click an original PDF attachment and choose **Zotero PDF2zh (YK) → Translate to Bilingual PDF**. Open the new attachment under the same item.

At first launch, the launcher downloads Python, dependencies, the engines, fonts and layout models. Later launches reuse them. Online providers receive document text and may charge for requests. If you use YK 4.2.4 through 4.2.6, install this XPI manually once and keep your old Server folder.

[Full instructions and other platforms](./installation.md) · [Configuration](./configuration.md) · [Troubleshooting](./faq/index.md)
