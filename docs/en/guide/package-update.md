# Translation environment and updates

## Windows x64 desktop installation

Follow the [installation guide](./installation.md). Install the XPI, extract all of `server.zip` and double-click `server/Start-Server-Windows.cmd`. Stay online until you see **翻译环境已就绪** (ready). Use the same launcher next time. The commands below are for maintainers of custom environments.

The launcher prepares Python 3.12 and Server dependencies from `requirements.txt`, then uses `config/venv.json.example` to install YK Next `2.10.2+yk.17`, BabelDOC `0.8.2+yk.15` and PyMuPDF `1.28.2`. Both engine wheels are downloaded from their YK GitHub releases and checked against SHA-256 hashes. The BabelDOC wheel uses the CPython 3.11+ compatible `abi3` interface. Fonts and layout models are cached in the user profile. If a download is interrupted, restore connectivity and restart from the same folder. Legacy `pdf2zh` and Wenyi use separate environments on demand.

The desktop launcher selects uv. When running the Server manually, `--env_tool=auto` can reuse an existing uv or Conda environment. macOS and Linux require Rust, Cargo and native build tools for BabelDOC.

## Existing users

Desktop launchers skip update prompts. If you run `server.py` manually with interactive updates enabled, a mismatch in the existing `pdf2zh_next` environment triggers one prompt per Server version and dependency baseline.

```text
Existing Python translation environment detected
Current pdf2zh_next: ...

[Y] Check and update (recommended)
[N] Keep current environment

Choose [Y/n]:
```

Pressing Enter selects `Y`. The update installs into the current environment and may downgrade newer packages to the baseline. The version check skips the prompt only when all three key packages match. Non-interactive startup and the standalone Windows executable do not show this prompt.

If the user selects `N`, the same Server version and dependency baseline do not repeatedly ask. Retry later with:

```shell
python update_packages.py
```

## One-command manual update

From the `server` directory:

```shell
python update_packages.py
```

It keeps an existing uv or conda environment; a fresh install prefers uv. The configuration shipped with the Server specifies the BabelDOC version, so users do not need to choose it separately.

This command maintains the translation environment. Crop-compare uses PyMuPDF from the Python environment running the Server. Update that environment with `python -m pip install -r requirements.txt`, or start with `uv run --python 3.12 --with-requirements requirements.txt server.py`. The separate legacy `pdf2zh==1.9.11` environment retains its `PyMuPDF<1.25.3` constraint.

The flow is:

```text
find or create the canonical environment
    ↓
network + dependency checks
    ↓
install in the current environment
    ↓
validate CLI / critical native dependencies
```

The same command also repairs an existing damaged environment. Global Python paths are isolated first; a failed critical import triggers one complete reinstall. Healthy environments are not reinstalled.

### Custom index or timeout

```shell
python update_packages.py \
  --index-url "https://pypi.org/simple"

python update_packages.py --network-timeout 8
```

To force one environment manager explicitly:

```shell
python update_packages.py --env-tool uv
python update_packages.py --env-tool conda
```

## Dedicated Wenyi environment

Finish tasks and stop the Server, then install or repair the separate
`zotero-wenyi-venv` environment from the `server` directory:

```shell
python update_packages.py --engine wenyi
python manage_packages.py status --engine wenyi
```

Omitting `--engine` still updates only `pdf2zh_next`; `--engine all` now includes
Wenyi.

First use and explicit Wenyi updates install the latest stable `wenyi-cli`,
`wenyi-core` and `wenyi-babeldoc-bridge` available for the environment's Python
and dependency requirements from PyPI or the selected mirror. Both the resolver
preflight and installation use `--upgrade`, including when repairing an environment.
No GitHub version lookup or plugin PR is needed for each new package release.

Normal use reuses an installed environment when its declared packages are present,
without checking for or installing updates. The package manager resolves dependencies;
the Server does not add Wenyi runtime imports, entry-point probes or PDF2zh-specific
checks such as `bitstring`. Startup failures are reported by the CLI/bridge when used.
Existing managed configuration pins are removed during Server configuration migration,
while user-added packages are preserved. Manually configured external CLI/bridge
installations are not changed automatically.

Mirrors can lag behind PyPI. To prefer the official index:

```shell
python update_packages.py --engine wenyi --index-url https://pypi.org/simple
```

Restart after maintenance. See [Wenyi setup](./wenyi.md).

## Advanced diagnostics

### Check package-download connectivity

```shell
python manage_packages.py network
```

This is read-only. It probes official PyPI, USTC, TUNA, and Aliyun and reads a small prefix of a real distribution artifact rather than only testing a mirror homepage.

### Inspect installed versions

```shell
python manage_packages.py status
```

### Diagnose the translation environment (read-only)

Run `python manage_packages.py status` to check versions. Use the following command only if `python manage_packages.py --help` lists `doctor`.

```shell
python manage_packages.py doctor
```

This command does not install packages, change the environment, or call a model API.
It reports the Server version, discovered uv/conda Python interpreters (both
when auto mode finds two environments), installed
dependency versions (including bitstring), and whether `bitstring.BitStream`
can be imported and constructed. Check the Server version before running
`python update_packages.py` to repair an incompatible environment. Review
local file paths before sharing diagnostic output.

### Update

```shell
python manage_packages.py update
```

Same as `python update_packages.py`: install into the current environment.

## What “latest” means

The updater never uses `--no-deps` to bypass upstream dependency constraints.

“Update” therefore means:

> **install the fixed test combination supplied by the current Zotero PDF2zh release while respecting upstream dependency constraints.**


## DeepSeek V4 thinking controls

Explicit DeepSeek V4 controls require the actual `pdf2zh_next` runtime to support the settings that map to:

```text
--deepseek-thinking-mode
--deepseek-reasoning-effort
```

New environments use `pdf2zh_next==2.10.2+yk.17`; the minimum version check for DeepSeek thinking controls remains 2.9.0. Capability detection reads the installed distribution's settings/CLI source statically instead of starting the heavyweight `pdf2zh_next --help` path.

Existing users who decline the environment update can continue using other capabilities supported by their old environment. New DeepSeek V4 configurations default to thinking disabled; saved choices are preserved. Both enabling and disabling thinking require a capable runtime (`pdf2zh_next >= 2.9.0`). Unsupported runtimes stop before an API call and show an update message, because omitting the control parameters uses the provider's default of enabled thinking.

## Configuration migration

Back up `config.json` and `config.toml` before upgrading. The Server preserves existing values and custom fields, adds missing defaults and refreshes project-managed package constraints in `venv.json` while keeping user-added packages. If an old configuration cannot be parsed, look for its `.invalid.bak` backup. [Migrate your account pools separately](./installation.md#daily-use-and-upgrades).

## Special PDF parser failures

Some malformed PDFs can still trigger BabelDOC/PyMuPDF parser errors such as:

```text
cannot parse object
Expected dict-like object, got NoneType
```

Zotero PDF2zh does not automatically rewrite, repack, or rasterize every user PDF. For isolated failures, re-download the original PDF first and only repair the affected file if necessary.


## Server updates

Desktop launchers use `--update-mode=off`, so they skip source updates and online notices at startup. To upgrade, finish active jobs and stop the old Server. Install the XPI and extract the ZIP from the [same YK release](https://github.com/yankang104/zotero-pdf2zh/releases/latest) into a new folder. Keep previous settings and translations. Users of YK 4.2.4 through 4.2.6 need to install the XPI manually once. Docker users should rebuild from the [matching source tag](https://github.com/yankang104/zotero-pdf2zh/tree/v4.2.21/docker2).

## Project notices

When started manually with update checks enabled, the Server fetches `server/notice.json` from `main` and filters notices by version. It falls back to the local file if the network is unavailable.

## Server Command-line Arguments

These defaults apply when running `server.py` directly. The [desktop launcher](./installation.md) sets `--env_tool=uv --prepare-next --update-mode=off --reuse-running`.

| Parameter | Default | Description |
|---|---|---|
| `--host` | `127.0.0.1` | Bind address |
| `--port` | `8891` preferred | An automatically selected port can change if busy |
| `--enable_venv` | `True` | Managed translation environments |
| `--env_tool` | `auto` | Reuse the existing environment or prefer uv for a fresh installation |
| `--prepare-next` | Off | Desktop launchers enable this to prepare Next, fonts and layout models on startup |
| `--check_update` | `True` | Check Server updates on startup |
| `--update_source` | `github-only` | Check YK GitHub Releases for Server updates |
| `--update-mode` | `prompt` | Choose `notify` for notices only or `off` to skip checks |
| `--enable_mirror` | `True` | Optimize package download sources |
| `--enable_winexe` | `False` | Windows standalone exe mode |
| `--skip_install` | `False` | Disable automatic environment creation/repair |

With dependencies installed, run `python server.py` from the `server` folder. Choose `--env_tool=uv` or `--env_tool=conda` to specify a manager. The default address limits access to this machine. Restrict network access if deploying remotely. Account pools require a local Server.
