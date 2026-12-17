# Translate a complete document with Wenyi

Use this experimental engine for a complete PDF with selectable text. Choose an academic or literary style and add a review pass if needed. Wenyi does not support scanned pages, skipped pages or cropped output. Switching back restores your PDF2zh settings.

## Start your first document

1. Start the [matching YK Server](./installation.md). In **Settings → PDF2zh → Translation**, choose **Wenyi**. You can check the Server’s `/health` page for `wenyi` under `engines`.
2. In **Advanced → LLM API configuration**, add and activate **DeepSeek** with your key. Wenyi uses `deepseek-flash` and the thinking settings. It ignores the profile’s model name, custom URL and other extra parameters. Supply the key in the profile even if you set one on the Server.
3. Choose **Academic** or **Literary** under **Wenyi Workflow Configuration**. Leave the optional stages off for a first translation. Enable pre-reading, polishing or review when you are ready to spend more time and tokens. **Three-draft precision** combines three drafts and enables polishing. Turning it off restores the previous polishing choice.
4. Right-click the original PDF and choose **Translate to Monolingual PDF** or **Translate to Bilingual PDF**. First use prepares the dedicated Python environment and downloads resources. Keep the Server running. The new attachment appears under the paper.

Under **Translation Results**, choose which file to open automatically. Wenyi puts the translation on the left by default. Select **Original first** to swap sides on versions that support bilingual order. **Align annotation/link anchors** adjusts link and annotation placement separately.

Use a trusted Server. The key goes to the task’s CLI process. The bridge handles the document, and model requests may incur charges. See [environment updates](./package-update.md#dedicated-wenyi-environment) for maintenance.

## Manual setup

For manual management, use `--wenyi-python /path/to/environment/python` to select
the Python containing `wenyi-cli` and `wenyi-core`, and `--wenyi-bridge-url` for an
external bridge. Setting only the latter keeps the managed CLI. With
`--enable_venv=False`, the Server's Python is used unless `--wenyi-python` is set,
and the external bridge defaults to `http://127.0.0.1:8765`.
`--wenyi-timeout` defaults to 10800 seconds, excluding environment setup.
The selected Wenyi installation must provide Core's runtime bridge connection API
(`wenyi_core.pdf_bridge.connection`); an incompatible installation fails with an
update/interpreter-selection message instead of falling back to another CLI or port.

## Checkpoints and repeated submissions

Keep the Server running until completion. After an interruption, submit the same
PDF again with the same source/target languages and data root to continue from
Core's checkpoints. Each submission has a new task ID, progress/result receipts,
configuration, logs and outputs; it does not reopen an old task in the task list.
Progress percentages describe the current stage. There is no separate resume/cancel UI.

The plugin identifies PDFs by SHA256 and passes an unchanged copy named internally
`source.pdf` to Core. Renaming a PDF does not lose its checkpoints; different bytes,
even under the same filename, never share translation state. Explicit source
languages and automatic detection have separate state; `zh-CN` and `zh` normalize
to the same target, while different target languages use Core's separate target
directories and run locks. Only complete PDFs are supported: skipped pages, OCR
and page-selection requests are rejected before execution. Workflow/model changes
do not force already completed translations to be regenerated.

The Server starts the managed bridge on a new private port as needed. Its launcher
resolves extraction and export requests to the current address without changing
the saved source hash, session ID, paragraph IDs, pages or frozen layout snapshot.
The saved `zotero-wenyi://bridge` address is a non-network identity, not a service
URL; do not invoke generated task configs directly with a standalone CLI. Without
the launcher/resolver, this address cannot be used for HTTP. Standalone Wenyi CLI
behavior is unchanged. External bridges must keep their own persistent
`WENYI_BABELDOC_STATE_DIR` across restarts. A missing or incompatible session fails
explicitly; the plugin never silently re-extracts it to replace an old paragraph mapping.

## Data root and disposable caches

Wenyi data belongs to this plugin alone, not the Server installation directory or
Wenyi Desktop/CLI/Web projects. Set `--wenyi-data-dir` or `ZOTERO_WENYI_DATA_DIR`;
the flag takes precedence. Defaults are:

- Linux: `$XDG_DATA_HOME/zotero-pdf2zh/wenyi`, or `~/.local/share/zotero-pdf2zh/wenyi`.
- macOS: `~/Library/Application Support/zotero-pdf2zh/wenyi`.
- Windows: `%LOCALAPPDATA%\zotero-pdf2zh\wenyi`, or the profile's `AppData\Local` equivalent.

| Within the data root | Purpose and retention |
|---|---|
| `translations/` | Persistent Core checkpoints, source artifacts, terminology and locks. Retain for continued translation. |
| `bridge/sessions/` | Persistent managed-bridge source PDFs and frozen layout/session snapshots. Required for resumed export; **not a disposable cache**. Back up together with `translations/`. |
| `tasks/<task-id>/` | Uploaded PDF, internal input copy, task config, receipts, logs and output PDFs. Completed attempts may be removed manually after all using tasks stop; a new submission supplies a fresh input copy. |
| `runtime/` | Managed-bridge diagnostic log. Not translation state. |
| `cache/` | Default location for downloadable fonts, models and tokenizer resources. May be cleared while stopped; missing resources are downloaded again. |

Override the cache with `--wenyi-cache-dir` or `ZOTERO_WENYI_CACHE_DIR` (flag first).
It must not overlap checkpoints, tasks, sessions or runtime directories, or contain
the data root. Cache settings affect only the Wenyi CLI/managed bridge child
processes, not PDF2zh or Server-global cache settings. An external bridge manages
its own asset cache. The dedicated Python environment remains installation-managed
(`server/zotero-wenyi-venv/`); published attachment copies remain in the Server's
existing `server/translated/` download directory.

No automatic cleanup, migration or discovery of old `server/wenyi-tasks/`,
`server/wenyi-runtime/` or Desktop/CLI/Web data occurs. Changing data roots selects
independent state; keep the same root for continuity. Do not point the cache at a
directory containing unrelated data. Only the owner should manually remove data,
with the Server/bridge stopped and a backup if continued translation/export is needed.
These directories contain private documents and logs; do not upload them wholesale.
Do not overwrite this adaptation with an upstream Server package that does not yet support Wenyi.
