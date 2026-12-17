# 安装 Zotero PDF2zh (YK) 4.2.13

[下载插件 XPI](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.13/zotero-pdf-2-zh.xpi) · [下载 server.zip](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.13/server.zip)

## Windows x64 首次安装

1. **装插件**　在 [Zotero 桌面版](https://www.zotero.org/download/) 打开 **工具 → 插件**，点齿轮，选择 **从文件安装插件**，选中 `zotero-pdf-2-zh.xpi`。XPI 不用解压。
2. **启动服务**　完整解压 `server.zip`，进入 `server` 文件夹，双击 **`Start-Server-Windows.cmd`**。首次启动请保持联网，等窗口显示 **翻译环境已就绪**。翻译期间保持窗口打开。
3. **翻译 PDF**　在 Zotero 展开文献条目，右键原文 PDF 附件，选择 **Zotero PDF2zh (YK) → 翻译为双语对照 PDF**。完成后，译文会出现在原条目下。

首次启动会自动下载所需的 Python、依赖、翻译引擎、字体和版面模型。以后只要双击同一个启动文件，已准备好的环境会继续使用。使用在线翻译服务仍需联网。可以为启动文件创建桌面快捷方式，请把原文件留在解压目录。

## 第一次试译

建议选择一页能选中文字、允许发送给在线服务的英文 PDF。默认使用 `pdf2zh_next` 和 `siliconflowfree`，无需自行填写密钥，服务是否可用及限额由提供方决定。只想读译文时，选择 **翻译为单语 PDF**。

要使用自己的模型，打开 **设置 → PDF2zh → 进阶设置 → LLM API 配置管理**，新建或双击编辑配置。选择协议，填写地址、模型和密钥，保存并激活，回到「翻译方向」选中对应服务。在线服务会收到待译内容。模型测试、翻译和备用服务都可能计费。

![YK 文献翻译设置与本机服务地址](../../public/yk/settings.png)

*设置预览使用 YK 4.2.6 界面和示例数据。不同系统的原生控件可能略有差异。*

## 日常使用和升级

- **再次使用**　双击原目录的启动文件。启动器会复用已运行的同版本服务。等所有任务结束后，可在原窗口按 `Ctrl+C` 停止服务。
- **升级**　先等任务结束，退出旧服务。把同一版本的 XPI 安装到 Zotero，将 ZIP 解压到新目录。YK 4.2.4 至 4.2.6 需要手动安装一次新版 XPI。插件会沿用原有 YK 偏好，服务端单独更新。
- **保留数据**　保留旧目录、配置和译文。手动配置过服务端时，可先备份 `config/config.json` 和 `config/config.toml`，再按需复制到新目录。请勿移动旧虚拟环境或公开含密钥的配置。
- **切换版本**　从上游版切换时，可先停用旧插件，避免选错菜单。需要回退时，停止新服务，启动旧目录并安装与之配套的 XPI。

## 连接和下载问题

| 现象 | 处理方法 |
| --- | --- |
| 下载耗时较长 | 首次启动会根据 `requirements.txt` 和 `config/venv.json.example` 准备环境。只要下载仍在继续，就让窗口保持打开。准备过程不会提交论文或调用翻译服务。 |
| 下载中断 | 确认压缩包已完整解压到可写目录，检查磁盘空间和网络。确认可以访问 GitHub 和软件包下载站点，再双击重试。见[网络问题](./faq/network.md)。 |
| 连接失败或版本不对 | 默认地址是 `http://127.0.0.1:8891`。若端口已被占用，服务会另选端口。插件会尝试找到同版本的 YK 服务。若仍未连接，请在 **设置 → PDF2zh → 服务连接** 填写窗口显示的完整地址，点击 **检查连接**。 |
| 服务能连接但还没法翻译 | 浏览器打开窗口显示的地址可以查看任务。在地址后加 `/health` 可检查状态。`nextPreparation` 为 `preparing` 表示还在准备，`ready` 表示准备完成，`retry-on-demand` 表示首次准备失败，翻译时会重试。插件地址中不要加 `/health`。 |
| 收到 401、403 或 429 | 检查当前模型的权限、密钥、剩余额度和请求频率。 |
| 看不到翻译菜单 | 检查 YK 插件是否启用，展开文献条目，右键已下载到本机的原文 PDF 附件。 |

## 其他平台和部署方式

macOS 使用 `Start-Server-macOS.command`，Linux 使用 `Start-Server-Linux.desktop`。若桌面无法直接运行，可在 `server` 目录执行 `sh ./Start-Server.command`。这两个平台需要 Rust、Cargo 和系统编译工具来构建 YK 版 BabelDOC。安装器会自动准备 Python 和其余依赖。

若团队已有可信的 YK Server，只需安装 XPI，在「服务连接」填写管理员提供的地址。容器用户见 [Docker 部署](./docker.md)。

仍有问题时，请在 [YK Issues](https://github.com/yankang104/zotero-pdf2zh/issues) 提供系统、Zotero、插件和服务版本，以及复现步骤和脱敏后的首条错误。请勿附密钥、完整配置或私人文献。

[配置说明](./configuration.md) · [引擎环境维护](./package-update.md) · [让 Agent 协助安装](./agent-install.md)
