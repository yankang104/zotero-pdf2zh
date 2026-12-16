# Zotero PDF2zh (YK) 4.2.11 on Windows x64

[Download the XPI](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.11/zotero-pdf-2-zh.xpi) · [Download server.zip](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.11/server.zip)

1. In [Zotero Desktop](https://www.zotero.org/download/), open **Tools → Plugins**. Click the gear, choose **Install Plugin From File** and select `zotero-pdf-2-zh.xpi` without extracting it.
2. Extract all of `server.zip` into a new writable folder. Double-click **`server/Start-Server-Windows.cmd`** and keep the window open. Wait for **翻译环境已就绪** (ready).
3. Right-click an original PDF attachment and choose **Zotero PDF2zh (YK) → Translate to Bilingual PDF**. Open the new attachment under the same item.

At first launch, the launcher downloads Python, dependencies, the engines, fonts and layout models. Later launches reuse them. Online providers receive document text and may charge for requests. If you use YK 4.2.4 through 4.2.6, install this XPI manually once and keep your old Server folder.

## First translation

Try a one-page English PDF with selectable text that you can share with your provider. The defaults are `pdf2zh_next`, `siliconflowfree` and Simplified Chinese. The provider sets availability and quotas. For translated text only, choose **Translate to Monolingual PDF**.

To use your own API, open **Settings → PDF2zh → Advanced → LLM API configuration**. Create or edit a profile, choose the protocol, enter the URL, model and key, then save and activate it. Choose the corresponding service in translation settings. Model tests, translations and fallback requests can all incur charges.

![Language and Server settings in YK](../../public/yk/settings.png)

*The preview shows the YK 4.2.6 interface with sample data. Native controls may look different.*

## Daily use and upgrades

Double-click the same launcher when you need the Server. You can create a shortcut to it. Keep the original launcher in place. To stop the Server, wait for active jobs to finish and press `Ctrl+C` in the original window.

For an upgrade, stop the old Server, install the new XPI and extract the matching ZIP to a fresh folder. Keep your old configuration and translations. Back up any manually edited `config/config.json` and `config/config.toml` before copying them into the new folder. Leave virtual environments in their original location. YK keeps its own plugin ID, preferences and update channel. Disable the upstream plugin if the two menus are confusing.

## Check a connection or download

| Symptom | What to check |
| --- | --- |
| Setup takes time | The launcher reads `requirements.txt` and `config/venv.json.example`. Let downloads finish. No document is submitted during setup. |
| Download stopped | Check connectivity to GitHub and package hosts, free space and folder permissions. Restart the launcher after fixing the problem. |
| Cannot connect or wrong version | The default is `http://127.0.0.1:8891`. If the port is busy, the launcher selects another and the plugin looks for a matching local YK Server. If needed, enter the address printed in the window under **Settings → PDF2zh → Server address** and click **Check Connection**. |
| Connected but still waiting | Open the address with `/health` appended in a browser. `nextPreparation` is `preparing` during setup, `ready` after success or `retry-on-demand` when translation will retry a failed setup. Omit `/health` in Zotero. |
| 401, 403 or 429 | Check your provider account, key, model access, quota and rate limits. |

## Other platforms and deployments

On macOS and Linux, install Rust, Cargo and native build tools to compile YK BabelDOC. Use `Start-Server-macOS.command` or `Start-Server-Linux.desktop`. You can also run `sh ./Start-Server.command` in the extracted `server` folder. The launcher prepares Python and the remaining dependencies.

For a trusted shared YK Server, install just the XPI and enter the address provided by your administrator. For Docker, build from the [matching source tag](https://github.com/yankang104/zotero-pdf2zh/tree/v4.2.11/docker2) and use the mapped host port.

Report versions, steps and the first redacted error in [YK Issues](https://github.com/yankang104/zotero-pdf2zh/issues). Keep keys, complete configuration files and private PDFs out of reports.

[Configuration](./configuration.md) · [Environment updates](./package-update.md) · [FAQ](./faq/index.md)
