# 安装 Zotero PDF2zh (YK) 4.2.6

> **从 YK 4.2.4 升级时请手动安装一次新版 XPI。** 旧版更新地址已失效。4.2.5 开始，Zotero 会从 YK 最新正式版读取插件更新清单。Server 仍需单独更新。请保留旧目录，避免复用旧版 Next 的虚拟环境。

如果你只在自己的电脑上用 Zotero，按下面四步操作。团队已有可信的 YK Server 时，向管理员确认版本和地址，直接从第 3 步开始。

## 1. 下载两个文件

先安装 [Zotero 桌面版](https://www.zotero.org/download/)。打开 [YK 发布页](https://github.com/yankang104/zotero-pdf2zh/releases)，找到 `v4.2.6`，展开 **Assets**。请从同一版本下载两个文件。

| 文件 | 怎么用 |
| --- | --- |
| `zotero-pdf-2-zh.xpi` | 保留扩展名，稍后在 Zotero 中打开。 |
| `server.zip` | 完整解压到当前账号可写、能长期保留的位置。进入同时含有 `server.py`、`requirements.txt` 和启动脚本的 `server` 文件夹。 |

Windows x64 安装包已带两份 Python 引擎安装文件。保留 `wheels` 目录，首次联网仍需下载其他依赖和资源。使用容器时请下载 `docker.zip`，按 [Docker 部署说明](./docker.md) 构建，并使用映射到宿主机的端口。

如需校验文件，在下载目录打开 PowerShell，运行 `Get-FileHash .\server.zip, .\zotero-pdf-2-zh.xpi -Algorithm SHA256`，与同一发布的 `SHA256SUMS.txt` 逐项比较。若有差异，请重新下载。

## 2. 启动本机服务

### Windows x64

安装 [uv](https://docs.astral.sh/uv/getting-started/installation/)。已安装 WinGet 的电脑也可以在 PowerShell 运行 `winget install --id astral-sh.uv -e`。安装后关闭并重新打开 PowerShell，依次运行以下命令。

```powershell
uv --version
uv python install 3.12
uv python find 3.12
```

最后一行应显示 Python 路径。双击 `server/Start-Server-Windows.cmd`，等终端显示监听地址。启动器会准备 Server 依赖，需要事先装好 uv 和 Python 3.12。若想从桌面启动，请为脚本创建快捷方式，保留脚本原位置。

### macOS 和 Linux

这两个平台需要从 YK 源码编译 BabelDOC。请先准备 Rust、Cargo 和系统编译工具，安装 [uv](https://docs.astral.sh/uv/getting-started/installation/)。在解压后的 `server` 目录打开终端并运行以下命令。

```sh
uv python install 3.12
uv python find 3.12
sh ./Start-Server.command
```

### 已有 Conda 环境

如果已有独立的 Python 3.12 Conda 环境，也可以激活该环境，在 `server` 目录运行以下两行。选择这种方式可跳过 uv 启动脚本。

```sh
python -m pip install -r requirements.txt
python server.py --env_tool=conda
```

### 确认服务已就绪

翻译期间保持终端开启。在浏览器打开 [http://127.0.0.1:8891/health](http://127.0.0.1:8891/health)，应看到 `status` 为 `ok`、`version` 为 `4.2.6`。如果终端显示其他端口，浏览器和插件都要使用该端口。直接访问不带 `/health` 的地址可以查看任务进度。

## 3. 在 Zotero 中安装插件

1. 进入 **工具 → 插件**，点击齿轮，选择 **从文件安装插件**。选中 `zotero-pdf-2-zh.xpi`，确认安装，按提示重启。
2. 核对插件列表中已启用 **Zotero PDF2zh (YK)**。从上游版切换时，可先停用旧插件，避免点错菜单。YK 使用独立的插件 ID 和更新通道。
3. 进入 **设置 → PDF2zh → 服务连接**，在「服务器地址」填 `http://127.0.0.1:8891`，点击 **检查连接**。这里只填服务根地址。连接成功说明 Zotero 能访问 Server，模型权限和资源下载还需要一次试译来验证。

![YK 文献翻译设置与本机服务地址](../../public/yk/settings.png)

界面图由 4.2.6 的页面文件配合示例数据渲染。不同系统的原生控件可能略有差异。

## 4. 试译一页

初次使用可保留 `pdf2zh_next` 和 `siliconflowfree`，从英语译到简体中文。该服务无需自行填写密钥，服务可用性和限额由提供方决定。

使用自己的服务时，在 **进阶设置 → LLM API 配置管理** 中新建或双击编辑配置。按提供方说明选择协议，填写 API 地址、模型和密钥，保存并激活。回到「翻译方向」选择对应服务。「测试模型」会发出实际请求，可能计费。

选一份只有一页、能选中文字且允许外发的英文 PDF。展开 Zotero 条目，右键已下载的原文附件，选择 **Zotero PDF2zh (YK) → 翻译为双语对照 PDF**。只想读译文时选择 **翻译为单语 PDF**。首次任务可能先安装引擎依赖并下载模型和字体。等任务完成，打开原条目下新增的附件，检查译文语言、公式和分页。

在线服务会收到待译内容。若打开「翻译失败时自动切换服务」，备用服务也可能收到内容并产生费用。请只连接可信的 Server。

## 日常使用和升级

- **日常使用**　启动 Server 后即可在 Zotero 中翻译。任务完成后可在终端按 `Ctrl+C` 停止服务。
- **更新 YK**　等待任务结束，退出旧服务，将新 ZIP 解压到新目录，安装同版本 XPI。需要保留手动配置时先备份 `config/config.json` 和 `config/config.toml`，再按需复制到新目录。保留旧环境和输出，不要搬动虚拟环境。更新桌面快捷方式后，重新核对 `/health` 并试译一页。
- **回退**　停止新服务，启动保留的旧目录并重新安装对应版本 XPI。配置可能含密钥，请勿随包分发。

## 出错时先看哪里

| 现象 | 处理方法 |
| --- | --- |
| 提示找不到 uv 或 Python | 重新打开终端，重复第 2 步的版本和路径检查。若 `server.py` 缺失，请完整解压。 |
| 能打开状态页，但版本偏旧 | 4.2.6 的启动器只复用同版本服务。旧版占用默认端口时，新版会另选端口。按终端显示的地址检查 `/health`，并同步修改 Zotero 设置。手动指定端口时，请先确保端口空闲。 |
| 首次翻译停在准备阶段 | 看终端是否仍在下载资源。若下载已失败，检查网络、代理和目录权限，见[网络问题](./faq/network.md)。 |
| 收到 401、403 或 429 | 核对激活的密钥、模型权限与剩余额度。遇到频率限制时先降低请求频率。 |
| 看不到翻译入口 | 检查插件是否启用，右键已下载的原始 PDF 附件，避开父条目和已有译文。 |

仍有问题时，请在 [YK Issues](https://github.com/yankang104/zotero-pdf2zh/issues) 提供系统、Zotero、插件和 Server 版本，以及复现步骤和脱敏后的首条报错。请勿附密钥、完整配置或私人文献。

[配置说明](./configuration.md) · [引擎环境维护](./package-update.md) · [让 Agent 协助安装](./agent-install.md)
