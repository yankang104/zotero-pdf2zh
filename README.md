# Zotero PDF2zh (YK)

在 Zotero 里右键原文 PDF，生成**左右双语对照**或**单语译文**。新 PDF 保存在原文献条目下，原文和译文可以分别打开。由 [yankang104](https://github.com/yankang104) 独立维护。

**YK 4.2.12**　[下载插件 XPI](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.12/zotero-pdf-2-zh.xpi) · [下载 server.zip](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.12/server.zip) · [安装与升级](docs/zh/guide/installation.md) · [English](i18n/README.en.md) · [反馈问题](https://github.com/yankang104/zotero-pdf2zh/issues)

**4.2.12 单篇多池并行**　可在 Next 中指定多个账号池共同翻译一篇论文，所有账号共用一个本机端口。译文按段落标识归位，任务页可查看各池进度。默认关闭，需同步更新服务端。[配置账号池](server/doc/account-pools.md) · [更新说明](docs/releases/v4.2.12.md)

## Windows x64 快速开始

1. **装插件**　在 [Zotero 桌面版](https://www.zotero.org/download/) 打开 **工具 → 插件**，点齿轮，选择 **从文件安装插件**，选中 `zotero-pdf-2-zh.xpi`。XPI 不用解压。
2. **启动服务**　完整解压 `server.zip`，进入 `server` 文件夹，双击 **`Start-Server-Windows.cmd`**。首次启动请保持联网，等窗口显示 **翻译环境已就绪**。翻译期间保持窗口打开。
3. **翻译 PDF**　在 Zotero 展开文献条目，右键原文 PDF 附件，选择 **Zotero PDF2zh (YK) → 翻译为双语对照 PDF**。完成后，译文会出现在原条目下。

首次启动会自动下载所需的 Python、依赖、翻译引擎、字体和版面模型。以后只要双击同一个启动文件，已准备好的环境会继续使用。使用在线翻译服务仍需联网。

从 YK 4.2.4 至 4.2.6 升级，请在 Zotero 中手动安装一次新版 XPI。新版服务请解压到新目录，保留原有配置和译文。

![Zotero 文献条目下的英文原文、双语对照和单语译文，以及 PDF2zh 的导入完成提示](docs/public/yk/library.png)

*Zotero 10.0.10 测试资料库实拍。`Original` 是原文，`YK Demo-dual` 是双语对照，`YK Demo-mono` 是单语译文。示例使用本地模拟模型。*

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
| 下载中断或启动失败 | 确认已完整解压到可写目录，检查网络和剩余空间，再双击启动文件重试。 |
| 检查连接失败或版本不对 | 打开「设置 → PDF2zh → 服务连接」，填写窗口显示的地址并点「检查连接」。 |
| 连接成功但翻译失败 | 看终端第一条错误。下载失败请查网络和磁盘空间，模型报错请查已激活的配置、权限和额度。 |
| 从其他版本切换 | YK 有独立的插件 ID 和更新通道。首次切换需手动安装 YK 的 XPI 和 Server。升级前保留旧目录及配置。 |

[macOS、Linux 和升级步骤](docs/zh/guide/installation.md) · [Docker 部署](docs/zh/guide/docker.md) · [设置字段](docs/zh/guide/settings-reference.md) · [故障排查](docs/zh/guide/faq/index.md) · [4.2.12 更新说明](docs/releases/v4.2.12.md)

[English](i18n/README.en.md) · [日本語](i18n/README.ja.md) · [한국어](i18n/README.ko.md) · [Français](i18n/README.fr.md) · [Italiano](i18n/README.it.md)

## 维护与来源

[yankang104](https://github.com/yankang104) 维护 YK 版的插件、Server 和配套引擎 [PDFMathTranslate-next](https://github.com/yankang104/PDFMathTranslate-next) 与 [BabelDOC](https://github.com/yankang104/BabelDOC)。YK 版支持自定义模型接口、服务切换、翻译进度查看和双语附件管理。开发与打包见[维护指南](docs/fork-development.md)。

YK 与上游采用独立的版本号和发布节奏。4.2.12 沿用 YK 的插件标识，更新了配套翻译引擎。启动流程参考了上游 4.3.0。

本项目基于 [guaguastandup 的 Zotero PDF2zh](https://github.com/guaguastandup/zotero-pdf2zh)，沿用 [GNU AGPLv3](LICENSE)。感谢[上游贡献者](https://github.com/guaguastandup/zotero-pdf2zh/graphs/contributors)、[PDFMathTranslate](https://github.com/Byaidu/PDFMathTranslate)、[PDFMathTranslate-next](https://github.com/PDFMathTranslate-next/PDFMathTranslate-next)、[BabelDOC](https://github.com/funstory-ai/BabelDOC) 和 [Zotero Plugin Template](https://github.com/windingwind/zotero-plugin-template) 的开发者。
