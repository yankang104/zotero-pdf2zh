# Zotero PDF2zh (YK) 4.2.16 on Windows x64

[Download the XPI](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.16/zotero-pdf-2-zh.xpi) · [Download server.zip](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.16/server.zip)

1. In [Zotero Desktop](https://www.zotero.org/download/), open **Tools → Plugins**. Click the gear, choose **Install Plugin From File** and select `zotero-pdf-2-zh.xpi` without extracting it.
2. Extract all of `server.zip` into a new writable folder. Double-click **`server/Start-Server-Windows.cmd`** and keep the window open. Wait for **翻译环境已就绪** (ready).
3. Open **Settings → PDF2zh → Translation**. Choose the source and target languages. A fresh installation translates English to Simplified Chinese with **PDF2zh 2.x** and **SiliconFlow Free**. You can try it without supplying a key. Availability and quotas depend on the provider.
4. Under **Connection**, check the address from the launch window and click **Check Connection**. This checks the YK Server. To use your own model, [add and activate its profile](./configuration.md), then select its name under **Translation Service**.

![Language, connection and request settings on a fresh 4.2.13 installation](../../public/yk/settings-en.png)

## First translation

Choose a short English PDF with selectable text that you can share with the provider. Online providers receive document text. Model tests, translations and retries may incur charges.

1. Expand a paper in Zotero. Open the original attachment once to make sure the PDF is available locally.
2. Right-click that attachment and choose **Zotero PDF2zh (YK) → Translate to Bilingual PDF**.
3. Wait for Zotero to import the result. Open the new attachment under the same paper. The original and translation appear side by side. For a separate translated copy, right-click the original again and choose **Translate to Monolingual PDF**.

[Translate a batch, change the layout or follow a job](./translation-options.md) · [Use a glossary](./configuration.md#custom-glossary)

## Daily use and upgrades

The first launch downloads Python, dependencies, engines, fonts and layout models. Double-click the same launcher to reuse them. You can create a shortcut to it. Keep the original launcher in place. To stop the Server, wait for active jobs to finish and press `Ctrl+C` in the original window.

For an upgrade, stop the old Server, install the new XPI and extract the matching ZIP to a fresh folder. Keep your old configuration and translations. Back up any manually edited `config/config.json` and `config/config.toml` before copying them into the new folder. Leave virtual environments in their original location. If you use YK 4.2.4 through 4.2.6, install the new XPI manually once. Your YK preferences are preserved. Disable the upstream plugin if the two menus are confusing.

**Upgrading a 4.2.12 account pool?** Install both parts of 4.2.16 together. The local authorization method has changed. Copy `config/account_pools.json` to the new Server’s `config` folder. Start both parts as the same system user. Enter the exact address printed by the launcher, click **Load pools**, verify your selection and check the connection. [Account pool setup](https://github.com/yankang104/zotero-pdf2zh/blob/main/server/doc/account-pools.md#english-quick-start)

## Check a connection or download

| Symptom | What to check |
| --- | --- |
| Setup takes time | The launcher reads `requirements.txt` and `config/venv.json.example`. Let downloads finish. No document is submitted during setup. |
| Download stopped | Check connectivity to GitHub and package hosts, free space and folder permissions. Restart the launcher after fixing the problem. |
| Cannot connect or wrong version | The default is `http://127.0.0.1:8891`. The launcher may choose another port. Enter the printed address under **Settings → PDF2zh → Connection → Server address** and click **Check Connection**. Pool mode requires the exact port. |
| Connected but still waiting | Open the address with `/health` appended in a browser. `nextPreparation` is `preparing` during setup, `ready` after success or `retry-on-demand` when translation will retry a failed setup. Omit `/health` in Zotero. |
| 401, 403 or 429 | Check your provider account, key, model access, quota and rate limits. |

## Other platforms and deployments

On macOS and Linux, install Rust, Cargo and native build tools to compile YK BabelDOC. Use `Start-Server-macOS.command` or `Start-Server-Linux.desktop`. You can also run `sh ./Start-Server.command` in the extracted `server` folder. The launcher prepares Python and the remaining dependencies.

For a trusted shared YK Server, install just the XPI and enter the address provided by your administrator. The shared Server receives the PDF and task settings. Account pools require a local Server. For Docker, build from the [matching source tag](https://github.com/yankang104/zotero-pdf2zh/tree/v4.2.16/docker2) and use the mapped host port.

Report versions, steps and the first redacted error in [YK Issues](https://github.com/yankang104/zotero-pdf2zh/issues). Keep keys, complete configuration files and private PDFs out of reports.

[Configuration](./configuration.md) · [Environment updates](./package-update.md) · [FAQ](./faq/index.md)
