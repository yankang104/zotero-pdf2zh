# Install Zotero PDF2zh (YK) 4.2.6

> **Updating from YK 4.2.4 requires a one-time manual XPI install.** Its update address is unavailable. Starting with 4.2.5, Zotero reads the plugin manifest from the latest YK release. Update the Server separately in a fresh directory and keep your old environment for rollback.

Install [Zotero Desktop](https://www.zotero.org/download/). In the [YK release list](https://github.com/yankang104/zotero-pdf2zh/releases), open **Assets** for `v4.2.6`. Download `zotero-pdf-2-zh.xpi` and `server.zip` from the same release. Leave the XPI intact. Extract the entire ZIP to a new writable folder and keep `server/wheels` in place. The source archives are for developers.

If you already have access to a trusted YK Server, check its version and address with the administrator and skip to step 2.

## 1. Start the Server

Install [uv](https://docs.astral.sh/uv/getting-started/installation/). On Windows with WinGet you can run `winget install --id astral-sh.uv -e`. Open a new terminal and run these commands. The final one should print the path to Python.

```sh
uv --version
uv python install 3.12
uv python find 3.12
```

- **Windows x64** — Double-click `Start-Server-Windows.cmd` in the folder containing `server.py`. The bundle includes the two engine wheels for CPython 3.12 on Windows x64.
- **macOS and Linux** — Install Rust, Cargo and native build tools to compile BabelDOC. Run `sh ./Start-Server.command` from the extracted `server` directory.
- **Existing Conda setup** — Alternatively, activate a dedicated Python 3.12 environment and run `python -m pip install -r requirements.txt` followed by `python server.py --env_tool=conda` in `server`.
- **Docker** — Use `docker.zip` and build locally following the included README. Check the host port, which defaults to `8890` in the Compose files.

Keep the terminal open. Visit [the local health endpoint](http://127.0.0.1:8891/health) and look for `status` equal to `ok` and `version` equal to `4.2.6`. If the terminal shows another port, use that port in the browser and in Zotero.

## 2. Connect Zotero

Open **Tools → Plugins**, click the gear, choose **Install Plugin From File**, and select the XPI. Restart if prompted. Verify that **Zotero PDF2zh (YK)** is enabled. YK has a separate plugin ID and update channel, so switching from the upstream plugin requires a manual install.

Open **Settings → PDF2zh**. Set **Server address** to `http://127.0.0.1:8891` without `/health`, then click **Check Connection**. This checks the Server. A sample translation checks your model access and engine installation.

![YK language and Server settings](../../public/yk/settings.png)

These previews use the 4.2.6 interface files with sample data. Native Zotero controls may look different on your system.

## 3. Translate one page

Start with a one-page English PDF containing selectable text that you can share with the provider. The defaults are `pdf2zh_next`, `siliconflowfree`, and Simplified Chinese. Provider availability and quotas may vary.

To use your own API, open **Advanced → LLM API configuration**, create or edit a profile, enter the provider URL, model and key, then save and activate it. Select the same service in the translation settings. Online providers receive document text. Model tests, translations and fallback requests may incur charges.

Expand a Zotero item, right-click the downloaded original PDF and choose **Zotero PDF2zh (YK) → Translate to Bilingual PDF**. The first job may download dependencies, fonts and layout models. Open the new attachment under the original item and check the translated text. For translated text only, use **Translate to Monolingual PDF**.

## Updates and troubleshooting

Start the Server each time you need it. For an upgrade, finish active jobs, stop the old Server and extract the new release into a fresh folder. Keep the old folder and settings until the new XPI and Server pass the one-page test. Update shortcuts to point to the new folder.

The 4.2.6 launcher reuses an existing Server only when its version matches. If an older process occupies the default port, use the new address shown in the terminal for both the health check and Zotero. If you set a fixed port, make sure it is free.

For missing tools, repeat step 1 in a new terminal. If the connection works but translation fails, check the first error for download failures, permissions or provider limits. Include versions and a redacted error in [YK Issues](https://github.com/yankang104/zotero-pdf2zh/issues). Keep API keys, configuration files and private PDFs out of reports.

[Configuration](./configuration.md) · [Environment updates](./package-update.md) · [FAQ](./faq/index.md)
