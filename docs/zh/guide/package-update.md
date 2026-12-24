# 翻译环境安装与更新

## Windows x64 日常使用

按[安装指南](./installation.md)安装 XPI，解压 `server.zip`，双击 `server/Start-Server-Windows.cmd`。首次启动时保持联网，等窗口显示「翻译环境已就绪」。之后双击同一文件即可。下方命令只供维护自建环境时使用。

启动器根据 `requirements.txt` 准备 Python 3.12 和 Server 依赖，再按 `config/venv.json.example` 安装 YK Next `2.10.2+yk.16`、BabelDOC `0.8.2+yk.14` 和 PyMuPDF `1.28.2`。两个 YK 引擎从对应的 GitHub 发布下载并核对 SHA-256。BabelDOC 使用 CPython 3.11 以上兼容的 `abi3` wheel。字体和版面模型保存在用户缓存中。中途断网时，恢复网络后在原目录重启即可。旧版 `pdf2zh` 和文译按需使用各自的环境。

桌面启动器指定 `uv`。手动运行 Server 时，`--env_tool=auto` 可沿用已有 uv 或 Conda 环境。macOS 和 Linux 需要先准备 Rust、Cargo 和系统编译工具来构建 BabelDOC。

## 已有用户更新

双击桌面启动器时会跳过更新询问。手动运行 `server.py` 并启用交互式更新时，若检测到已有 `pdf2zh_next` 环境与基线不匹配，每个 Server 版本与依赖基线组合只提示一次。

```text
🔄 检测到已有 Python 翻译环境
当前 pdf2zh_next: ...

[Y] 检查并更新（推荐）
[N] 暂不更新

选择 [Y/n]:
```

直接回车等同于选择 `Y`。更新会在当前环境中直接安装依赖，已有更高版本也可能调整回基线。只有 `pdf2zh_next`、BabelDOC、PyMuPDF 三项均匹配时才因版本匹配跳过提示。非交互式启动和 Windows 独立 exe 不显示此提示。

如果选择 `N`，同一 Server 版本与依赖基线组合不会反复询问；之后仍可随时手工更新：

```shell
python update_packages.py
```

## 手动维护已有环境

如需修复自建环境，请使用该环境的 Python，在 `server` 目录执行以下命令。

```shell
python update_packages.py
```

它会自动沿用已有 uv/conda 环境；没有已有环境时优先使用 uv。BabelDOC 版本由随 Server 提供的配置统一指定，无需用户单独选择。

这个命令只维护翻译环境。Server 的 crop-compare 使用启动 Server 的 Python 环境中的 PyMuPDF；请在该环境中运行 `python -m pip install -r requirements.txt`，或使用 `uv run --python 3.12 --with-requirements requirements.txt server.py` 启动。旧引擎 `pdf2zh==1.9.11` 的独立环境保留 `PyMuPDF<1.25.3` 约束。

流程：

```text
找到或创建正式环境
    ↓
网络与依赖检查
    ↓
在当前环境安装
    ↓
验证 CLI / 关键二进制依赖
```

维护工具会先隔离全局 Python 路径。检测到关键依赖不可导入时，会自动执行一次完整重装。健康环境不会因此重复安装。

### 自定义镜像或超时

```shell
python update_packages.py \
  --index-url "https://pypi.tuna.tsinghua.edu.cn/simple"

python update_packages.py --network-timeout 8
```

如果要强制指定环境管理工具：

```shell
python update_packages.py --env-tool uv
python update_packages.py --env-tool conda
```

## Wenyi 独立环境

完成任务并关闭 Server 后，在 `server` 目录安装或修复独立的 `zotero-wenyi-venv`：

```shell
python update_packages.py --engine wenyi
python manage_packages.py status --engine wenyi
```

不带 `--engine` 的更新仍只针对 `pdf2zh_next`；`--engine all` 现在包含 Wenyi。

首次使用和显式更新 Wenyi 时，会从 PyPI 或所选镜像安装当前 Python 和依赖约束允许的
最新稳定版 `wenyi-cli`、`wenyi-core` 和 `wenyi-babeldoc-bridge`。
依赖预检和实际安装都会启用 `--upgrade`，修复环境时也一样。
不再需要通过 GitHub 查询版本，也不必为每次发包向插件仓库提交版本同步 PR。

正常使用只核对声明的安装包是否存在，满足后直接复用，不检查或安装更新。
依赖解析交给包管理器；Server 不额外导入 Wenyi 运行时、探测入口，也不套用
`bitstring` 等 PDF2zh 专用检查。启动失败由实际运行的 CLI/bridge 报告。
Server 配置迁移会移除旧的托管 Wenyi 包版本锁定，并保留用户额外添加的包；
手动配置的外部 CLI/bridge 不会被自动修改。

镜像同步可能滞后；要优先使用官方源：

```shell
python update_packages.py --engine wenyi --index-url https://pypi.org/simple
```

维护后重启 Server。首次使用见 [文译使用指南](./wenyi.md)。

## 高级诊断

### 检查下载网络

```shell
python manage_packages.py network
```

该操作只检测网络，不修改环境。测试源包括：

- PyPI
- USTC
- TUNA
- 阿里云

检测不仅访问索引，还会读取一个真实 distribution 文件的小片段。

### 查看当前版本

```shell
python manage_packages.py status
```

### 一键检查翻译环境（只读）

先运行 `python manage_packages.py status` 查看版本；仅在 `python manage_packages.py --help` 列出 `doctor` 时运行下方命令。

```shell
python manage_packages.py doctor
```

该命令不会下载、安装或修改任何依赖，也不会访问模型 API。它会显示当前 Server 版本、找到的 uv/conda Python 环境路径（auto 模式下可能列出两个环境）、翻译依赖版本（包括 bitstring），并检查 `bitstring.BitStream` 是否能够在该环境中导入与构造。诊断失败时请先核对 Server 是否已更新，再执行 `python update_packages.py` 修复。分享日志前请自行检查本机路径中是否有个人信息。

### 更新

```shell
python manage_packages.py update
```

与 `python update_packages.py` 相同，都是在当前环境中直接安装。

## “最新版”的含义

更新工具不会使用 `--no-deps` 绕过上游依赖约束。

因此这里的“更新”准确含义是：

> **安装当前 Zotero PDF2zh 提供的固定测试组合，并遵循上游依赖约束。**


## DeepSeek V4 Thinking

DeepSeek V4 显式 Thinking 控制要求实际执行的 `pdf2zh_next` 支持：

```text
--deepseek-thinking-mode
--deepseek-reasoning-effort
```

新安装使用 `pdf2zh_next==2.10.2+yk.16`，DeepSeek 思考控制的最低版本判断仍为 2.9.0。安装后还会通过已安装 distribution 的静态 metadata/source 检查 runtime capability；不会为了检查能力启动 `pdf2zh_next --help`。

如果已有用户拒绝更新，仍然可以继续使用旧环境支持的其他功能。DeepSeek V4 新配置默认关闭思考，已保存的开关会被保留。开启与关闭都需要支持思考控制的运行时（`pdf2zh_next >= 2.9.0`）；不支持时会在 API 调用前提示更新，因为省略控制参数会采用服务端默认的开启行为。

## 配置文件升级

升级前先备份 `config.json` 和 `config.toml`。服务端会保留已有值和自定义字段，补齐缺失的默认项，更新 `venv.json` 中项目托管的包约束，并保留用户添加的包。已有配置无法解析时请检查 `.invalid.bak` 备份。账号池配置需[单独迁移](./installation.md#从旧版升级)。

## 特殊 PDF 解析问题

部分结构异常的 PDF 仍可能在某些 BabelDOC/PyMuPDF 组合中出现：

```text
cannot parse object
Expected dict-like object, got NoneType
```

本版本不会默认重写、重打包或栅格化所有用户 PDF。出现个别异常 PDF 时，建议优先重新下载原文件，必要时只对该文件单独处理。


## Server 更新

桌面启动器使用 `--update-mode=off`，启动时跳过源码更新和在线公告。升级请先等翻译完成，再关闭旧服务，从[同一份正式发布](https://github.com/yankang104/zotero-pdf2zh/releases/latest)获取 XPI 和 ZIP。安装插件并将 ZIP 解压到新目录，保留旧配置和译文。YK 4.2.4 至 4.2.6 用户请手动安装一次新版 XPI。Docker 用户按[对应标签的源码](./docker.md)重新构建。

## 项目通知

手动启动并启用更新检查时，Server 会尝试获取仓库 `main` 上的 `server/notice.json`，按版本筛选公告。获取失败时会尝试读取本地文件。

## 自建服务的启动参数

下表是直接运行 `server.py` 时的默认值。日常使用请双击[启动文件](./installation.md)，它会自动指定 `--env_tool=uv --prepare-next --update-mode=off --reuse-running`。

| 参数 | 默认值 | 说明 |
|---|---|---|
| `--host` | `127.0.0.1` | 监听地址 |
| `--port` | 优先 `8891` | 未指定时可自动换端口。显式指定时请确保端口空闲 |
| `--enable_venv` | `True` | 托管翻译环境 |
| `--env_tool` | `auto` | 沿用已有 uv/conda；新环境优先 uv |
| `--prepare-next` | 关闭 | 桌面启动器自动开启，启动时准备 Next、字体和版面模型 |
| `--check_update` | `True` | 启动时检查 Server 更新 |
| `--update_source` | `github-only` | 默认只在本项目的 GitHub 检查更新 |
| `--update-mode` | `prompt` | 检查时询问。`notify` 仅通知，`off` 不检查 |
| `--enable_mirror` | `True` | 自动优化 Python 包下载源 |
| `--enable_winexe` | `False` | Windows standalone exe 模式 |
| `--skip_install` | `False` | 禁止自动创建/修复翻译环境 |

已有依赖时可在 `server` 目录运行 `python server.py`。要指定环境工具，可使用 `python server.py --env_tool=uv` 或 `python server.py --env_tool=conda`。默认只监听本机。远程部署需要限制访问范围，避免向不受信任的网络公开文档和凭据。账号池仅支持本机。
