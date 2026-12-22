# 安装和升级 Zotero PDF2zh (YK) 4.2.19

[下载插件 XPI](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.19/zotero-pdf-2-zh.xpi) · [下载服务端 server.zip](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.19/server.zip)

第一次在 Windows x64 上使用，请下载这两个文件。已经装过的用户可以直接看[升级步骤](#从旧版升级)。使用其他系统请看[其他平台和部署方式](#其他平台和部署方式)。

## Windows x64 首次安装

### 1. 把右键菜单装进 Zotero

在 [Zotero 桌面版](https://www.zotero.org/download/) 打开 **工具 → 插件**，点齿轮，选 **从文件安装插件**。选中 `zotero-pdf-2-zh.xpi`，按提示完成安装。保留 XPI 原样，无需解压。安装后，插件列表中应能看到已启用的 **Zotero PDF2zh (YK)**。

### 2. 启动处理 PDF 的本机服务

把 `server.zip` **完整解压**到以后会保留、可以写入的文件夹。进入解压出来的 `server` 文件夹，双击 **`Start-Server-Windows.cmd`**。可以为它创建桌面快捷方式，原文件留在原目录。

第一次启动需要联网。启动器会下载 Python、配套引擎、依赖、字体和版面模型。看到下载进度或切换下载源的提示时，请让它继续。等窗口显示 **翻译环境已就绪**，再回 Zotero。**翻译期间保持这个窗口打开。**

### 3. 确认要翻成哪种语言

打开 **设置 → PDF2zh**。第一次把英文论文翻成中文，可以直接用图中的默认设置。想翻成其他语言，改「翻译方向」里的源语言和目标语言。

![4.2.13 全新安装的设置页，默认英语到简体中文，下方有检查连接和打开网页监控](../../public/yk/settings.png)

- **先试一次**　保留 **PDF2zh 2.x**（`pdf2zh_next`）和 **SiliconFlow Free**（`siliconflowfree`），无需填写自己的密钥。可用性和额度由服务商决定。
- **已有模型账号**　按[使用自己的 API](./configuration.md)填写服务商提供的地址、模型和密钥，再回来选中该服务。
- **确认服务已启动**　在「服务连接」点 **检查连接**，核对返回的地址和版本。这一步不会测试模型能否翻译。

### 4. 翻一份短 PDF

选一份能选中文字、可以发给所选服务商的短英文 PDF。在线服务会收到待译内容，模型测试和翻译都可能计费。

1. 展开 Zotero 文献条目，先双击原文，确认 PDF 能打开。
2. 回到条目列表，右键这份 **原文 PDF**，选 **Zotero PDF2zh (YK) → 翻译为双语对照 PDF**。
3. 等右下角显示 **已导入**，双击同一条目下新增的附件。看到原文和译文左右并排，就完成了第一次翻译。

[只读译文、批量翻译和查看进度](./translation-options.md) · [统一专业术语](./configuration.md#自定义术语表)

## 下次怎么用？

双击原目录的启动文件即可，已经准备好的环境会继续使用。同一版本的服务已在运行时，启动器会复用它。在线翻译仍需联网。所有任务完成并导入后，可在原启动窗口按 `Ctrl+C` 停止服务。已导入的 PDF 以后直接在 Zotero 阅读。

## 从旧版升级

1. **等旧任务结束。** 确认译文已经导入，再退出旧服务。保留原目录、配置、译文和历史记录。
2. **同时更新两部分。** 安装本页的 XPI，把同版 `server.zip` 解压到新目录。插件自动更新后仍需单独更新服务端。YK 4.2.4 至 4.2.6 用户请手动安装一次新版 XPI。从上游版切换时，可先停用之前的插件，避免选错菜单。
3. **只迁移自己改过的配置。** Zotero 会保留 YK 插件偏好。手动编辑过 `config/config.json` 或 `config/config.toml` 时，先备份，再按需复制。让新启动器准备自己的运行环境，旧虚拟环境留在原处。
4. **用新目录启动并检查连接。** 如有桌面快捷方式，请更新其目标。若要回退，先退出新版服务，安装旧版 XPI，再启动旧目录中的配套服务。

**用过 4.2.12 的账号池？** 4.2.13 更换了本机授权方式。把原 `config/account_pools.json` 复制到新服务的 `config` 中，核对账号、额度和资料库编号。在同一系统用户下启动插件和服务，按提示提供密钥，填写启动窗口显示的地址，再点 **读取账号池**、核对所选池并 **检查连接**。详见[账号池指南](https://github.com/yankang104/zotero-pdf2zh/blob/main/server/doc/account-pools.md)。

## 哪一步没成功？

| 现象 | 先做什么 |
| --- | --- |
| 下载中断，窗口退出 | 检查磁盘空间、目录写入权限和网络，恢复后再双击启动文件。完整资源会复用。[排查下载问题](./faq/network.md) |
| 检查连接失败或版本不对 | 将窗口显示的地址填入「服务器地址」。默认是 `http://127.0.0.1:8891`，端口被占用时可能变化。普通模式会尝试查找匹配的本机服务，账号池模式须手动填写实际地址。 |
| 连接成功，仍在准备环境 | 在浏览器中打开服务地址，查看「环境自检与排障」。也可在地址后加 `/health` 查看 `nextPreparation`。`preparing` 表示正在准备，`ready` 表示就绪，`retry-on-demand` 表示翻译时会重试。插件地址里不要加 `/health`。 |
| 已就绪，试译却失败 | 看[模型与额度](./faq/translation-service.md)或[原文和附件问题](./faq/plugin-features.md)。 |

## 其他平台和部署方式

macOS 运行 `Start-Server-macOS.command`，Linux 运行 `Start-Server-Linux.desktop`。也可在解压后的 `server` 目录执行 `sh ./Start-Server.command`。这两个平台需要 Rust、Cargo 和系统编译工具来构建 YK 版 BabelDOC。启动器会准备 Python 和其余依赖。

团队已有可信的 YK 服务时，安装 XPI 后在「服务连接」填管理员提供的地址。远程服务会收到原文 PDF 和本次翻译需要的配置，请确认有权使用。账号池仅支持本机。容器用户见 [Docker 部署](./docker.md)。

[按阶段排查](./faq/by-stage.md) · [环境维护](./package-update.md) · [让助手协助安装](./agent-install.md) · [反馈问题](./faq/asking-questions.md)
