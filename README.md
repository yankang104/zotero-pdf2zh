# Zotero PDF2zh (YK)

在 Zotero 里右键原文 PDF，生成**左右双语对照**或**单语译文**。新 PDF 保存在原文献条目下，原文和译文可以分别打开。由 [yankang104](https://github.com/yankang104) 独立维护。

**YK 4.2.6**　[下载插件 XPI](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.6/zotero-pdf-2-zh.xpi) · [下载本机服务 ZIP](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.6/server.zip) · [安装与升级](docs/zh/guide/installation.md) · [English](i18n/README.en.md) · [反馈问题](https://github.com/yankang104/zotero-pdf2zh/issues)

> **升级到 4.2.6**　YK 4.2.4 的更新地址已失效，需要手动安装一次新版 XPI。4.2.5 用户可在 Zotero 中检查插件更新。两种情况都要单独更新 Server，建议解压到新目录并保留旧配置。

![Zotero 文献条目下的英文原文、双语对照和单语译文，以及 PDF2zh 的导入完成提示](docs/public/yk/library.png)

*Zotero 10.0.10 测试资料库实拍。`Original` 是原文，`YK Demo-dual` 是双语对照，`YK Demo-mono` 是单语译文。示例使用本地模拟模型。*

## Windows x64 首次安装

1. 安装 [Zotero 桌面版](https://www.zotero.org/download/) 和 [uv](https://docs.astral.sh/uv/getting-started/installation/)。重新打开 PowerShell，运行 `uv python install 3.12`，再用 `uv python find 3.12` 确认能找到解释器。
2. 把 `server.zip` 完整解压到有写入权限的新文件夹。打开其中的 `server`，双击 **`Start-Server-Windows.cmd`**，翻译期间保持终端开启。首次准备依赖需要联网。
3. 在浏览器打开 [本机服务状态](http://127.0.0.1:8891/health)。看到 `status` 为 `ok`、`version` 为 `4.2.6` 即可继续。若终端显示其他端口，以终端为准。
4. 打开 Zotero 的 **工具 → 插件**，点齿轮，选择 **从文件安装插件**，选中未解压的 `.xpi`。按提示重启后，进入 **设置 → PDF2zh**，填写终端显示的地址，默认是 `http://127.0.0.1:8891`，点击 **检查连接**。地址末尾不要加 `/health`。
5. 先用一页能选中文字、没有敏感信息的英文 PDF。展开文献条目，右键原文附件，选择 **Zotero PDF2zh (YK) → 翻译为双语对照 PDF**。首次试译还会下载引擎依赖、字体和版面模型。完成后打开新增的附件，核对原文和译文。

下次使用只需启动 Server，再从 Zotero 右键翻译。可以为启动脚本创建快捷方式，脚本本身留在 `server` 文件夹中。启动器只复用同版本服务。若旧版占用默认端口，新版会另选空闲端口，请把终端中的新地址填入 Zotero。

## 选择模型与查看进度

![YK 文献翻译设置，选择源语言、目标语言、翻译引擎和本机服务](docs/public/yk/settings.png)

*本节的设置、模型编辑器和监控预览由 YK 4.2.6 的页面文件配合示例数据渲染。Zotero 原生控件的外观可能因系统而异。*

**换用自己的模型**　默认引擎为 `pdf2zh_next`，默认服务为 `siliconflowfree`，可用性取决于服务商。使用自己的 API 时，进入 **进阶设置 → LLM API 配置管理**，双击编辑配置，填入地址、模型和密钥，保存并激活，再在「翻译方向」中选中对应服务。

**数据与费用**　使用在线服务时，待译内容会发给所选服务商。启用自动切换后，备用服务也可能收到内容并计费。请先确认文档允许外发。

进入 **服务连接 → 打开网页监控**，可以查看当前进度、排队顺序和运行日志，也可以取消任务。下图使用示例服务与任务，接口地址和模型名称请按实际服务填写。

| 模型配置编辑器 | Server 任务监控 |
| --- | --- |
| [![选择 API 协议、模型和请求上限](docs/public/yk/model.png)](docs/public/yk/model.png) | [![查看正在翻译和等待中的任务](docs/public/yk/monitor.png)](docs/public/yk/monitor.png) |

## 双语效果

左侧是英文原文，右侧是排版后的中文。示例由 YK 的 Next 和 BabelDOC 实际生成，译文来自本地模拟接口，用于展示版式。

![双语 PDF 示例，海洋的颜色](docs/public/yk/bilingual.png)

## 常见问题

| 遇到的情况 | 先做这一步 |
| --- | --- |
| 提示找不到 uv 或 Python | 在新终端运行 `uv --version` 和 `uv python find 3.12`。启动脚本要求两者已安装。 |
| 检查连接失败或版本不对 | 核对终端地址与 `/health`。旧服务仍在运行时，等任务完成再退出旧窗口，启动新版。 |
| 连接成功但翻译失败 | 看终端第一条错误。下载失败请查网络和磁盘空间，模型报错请查已激活的配置、权限和额度。 |
| 从其他版本切换 | YK 有独立的插件 ID 和更新通道。首次切换需手动安装 YK 的 XPI 和 Server。升级前保留旧目录及配置。 |

[macOS、Linux 和升级步骤](docs/zh/guide/installation.md) · [Docker 部署](docs/zh/guide/docker.md) · [设置字段](docs/zh/guide/settings-reference.md) · [故障排查](docs/zh/guide/faq/index.md) · [4.2.6 更新说明](docs/releases/v4.2.6.md)

[English](i18n/README.en.md) · [日本語](i18n/README.ja.md) · [한국어](i18n/README.ko.md) · [Français](i18n/README.fr.md) · [Italiano](i18n/README.it.md)

## 维护与来源

[yankang104](https://github.com/yankang104) 维护 YK 版的插件、Server 和配套引擎 [PDFMathTranslate-next](https://github.com/yankang104/PDFMathTranslate-next) 与 [BabelDOC](https://github.com/yankang104/BabelDOC)。YK 版支持自定义模型接口、服务切换、翻译进度查看和双语附件管理。开发与打包见[维护指南](docs/fork-development.md)。

YK 与上游采用独立的版本号和发布节奏。此处的 4.2.6 是 YK 维护分支的版本，未合并上游 4.3.0 的全部变更。

本项目基于 [guaguastandup 的 Zotero PDF2zh](https://github.com/guaguastandup/zotero-pdf2zh)，沿用 [GNU AGPLv3](LICENSE)。感谢[上游贡献者](https://github.com/guaguastandup/zotero-pdf2zh/graphs/contributors)、[PDFMathTranslate](https://github.com/Byaidu/PDFMathTranslate)、[PDFMathTranslate-next](https://github.com/PDFMathTranslate-next/PDFMathTranslate-next)、[BabelDOC](https://github.com/funstory-ai/BabelDOC) 和 [Zotero Plugin Template](https://github.com/windingwind/zotero-plugin-template) 的开发者。
