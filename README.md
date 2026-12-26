# Zotero PDF2zh (YK)

> **贡献者请先看[统一修复清单](HANDOFF.md)。** 三个仓库统一使用 `handoff/translation-20261226`。本分支仅用于修复与复测，下文的候选版本尚未发布。

在 Zotero 里右键一篇论文，就能把译文存到原文旁边。想逐段核对，选**双语对照**，左边读原文，右边看译文。想在平板上只读中文，选**单语 PDF**。原文会保留。

**4.2.24**　[下载插件 XPI](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.24/zotero-pdf-2-zh.xpi) · [下载 server.zip](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.24/server.zip) · [安装与升级](docs/zh/guide/installation.md) · [日常使用与排版](docs/zh/guide/translation-options.md) · [常见问题](docs/zh/guide/faq/index.md) · [English](i18n/README.en.md)

![同一页左边是英文原文，右边是中文译文](docs/public/yk/bilingual.png)

4.2.24 仅使用 Next 翻译引擎。OpenAI、OpenAI-Liked 和自定义服务支持在 Chat Completions 与 Responses 之间切换。请同时升级插件和服务端，原有 Chat 配置可继续使用。

## 翻译第一篇论文

Windows x64 用户下载上面两个文件就够了。插件负责把译文放回 Zotero，服务端负责处理 PDF。首次运行会自动准备 Python、翻译引擎、字体和版面模型。

1. **装插件。** 在 [Zotero 桌面版](https://www.zotero.org/download/) 打开 **工具 → 插件**，点齿轮，选 **从文件安装插件**，选中 `zotero-pdf-2-zh.xpi`。XPI 不用解压。
2. **启动服务。** 完整解压 `server.zip`，进入 `server` 文件夹，双击 **`Start-Server-Windows.cmd`**。首次启动请联网，等窗口显示 **翻译环境已就绪**。翻译期间保持窗口打开。
3. **选一份原文。** 先用一份能选中文字、允许发给在线服务的短英文 PDF。展开文献条目，右键原文附件，选 **Zotero PDF2zh (YK) → 翻译为双语对照 PDF**。
4. **打开译文。** 等 Zotero 右下角显示 **已导入**，展开原条目，双击新附件。还想要纯译文，就再右键同一份原文，选 **翻译为单语 PDF**。

**没有 API 密钥也能试。** 全新安装默认从英语翻成简体中文，使用 PDF2zh 2.x 和 SiliconFlow Free。可用性和额度取决于服务商。在线服务会收到待译内容，也可能收费。涉及未公开论文时，请先确认是否允许外发。

**下次使用**只需再双击同一个启动文件，然后右键原文。已有账号的用户可以直接[换用自己的模型](docs/zh/guide/configuration.md)。[macOS、Linux 与旧版升级](docs/zh/guide/installation.md)另有说明。

![Zotero 中同一条目下的 Original、YK Demo-dual、YK Demo-mono 和导入完成提示](docs/public/yk/library.png)

图中 `Original` 是原文，`dual` 和 `mono` 是分别生成的两份附件。示例使用本地模拟模型，展示版式和附件位置。

## 我想做什么？

在 Zotero 的 **设置 → PDF2zh** 里调整语言、服务和排版。下面的链接按使用场景整理。

| 我想… | 从哪里开始 |
| --- | --- |
| 换语言，或用自己的 API 翻译 | 在「翻译方向」选语言。用自己的模型时，先[新增并激活配置](docs/zh/guide/configuration.md)，再选对应的翻译服务。 |
| 一次翻译多篇，查看进度或取消 | 多选原文，右键选同一种版式。在「服务连接」点[打开网页监控](docs/zh/guide/translation-options.md)。 |
| 放大正文字号，把译文放左边 | 展开[排版与输出](docs/zh/guide/translation-options.md#让译文更适合阅读)，可以单独调整正文、标题、图注和脚注。 |
| 统一专业术语，翻译表格 | 在「进阶设置」[导入术语表 CSV](docs/zh/guide/configuration.md#自定义术语表)，按需勾选「翻译表格文本」。 |
| 跳过末尾参考文献，给译文起个好找的名字 | 设置[跳过末尾页数](docs/zh/guide/translation-options.md#跳过末尾的参考文献)，再选择[附件标题格式](docs/zh/guide/attachment-naming.md)。 |
| 主服务失败时改用备用模型 | 激活多个服务并设置[自动切换顺序](docs/zh/guide/configuration.md#主服务失败时自动切换)。备用服务也可能收到内容并计费。 |
| 用多个账号一起翻译一篇长文 | 查看[账号池与正文分流](server/doc/account-pools.md)。普通翻译可以把账号池 ID 留空。 |
| 给现有 OpenAI 服务切换协议 | 在 [LLM API 配置管理](docs/zh/guide/configuration.md#使用自己的-api) 双击配置，选择 Chat Completions 或 Responses，再测试并保存。 |

## 遇到问题，先看这里

- **没有翻译菜单**　确认插件已启用，在 Zotero 中打开一次原文，等附件下载到本机，再右键这份 PDF。
- **连接不上**　在「服务连接」填入启动窗口显示的完整地址，点「检查连接」。使用账号池时尤其要核对端口。
- **能连接，翻译却失败**　连接成功只说明插件能访问服务端。用自己的 API 时，检查[模型、密钥和额度](docs/zh/guide/faq/translation-service.md)。
- **翻译完成却找不到附件**　先看「打开网页监控 → 翻译历史」，有成品可以直接下载。重新翻译可能再次计费。

[按症状排查](docs/zh/guide/faq/index.md) · [查看全部设置](docs/zh/guide/settings-reference.md) · [反馈问题](https://github.com/yankang104/zotero-pdf2zh/issues) · [4.2.24 更新说明](docs/releases/v4.2.24.md)

## 项目与来源

[yankang104](https://github.com/yankang104) 独立维护 YK 版的插件、服务端和配套引擎 [PDFMathTranslate-next](https://github.com/yankang104/PDFMathTranslate-next) 与 [BabelDOC](https://github.com/yankang104/BabelDOC)。[维护指南](docs/fork-development.md) · [Docker 部署](docs/zh/guide/docker.md)

本项目基于 [guaguastandup 的 Zotero PDF2zh](https://github.com/guaguastandup/zotero-pdf2zh)，沿用 [GNU AGPLv3](LICENSE)。启动流程参考上游 4.3.0。感谢[上游贡献者](https://github.com/guaguastandup/zotero-pdf2zh/graphs/contributors)、[PDFMathTranslate](https://github.com/Byaidu/PDFMathTranslate)、[PDFMathTranslate-next](https://github.com/PDFMathTranslate-next/PDFMathTranslate-next)、[BabelDOC](https://github.com/funstory-ai/BabelDOC) 和 [Zotero Plugin Template](https://github.com/windingwind/zotero-plugin-template) 的开发者。

[English](i18n/README.en.md) · [日本語](i18n/README.ja.md) · [한국어](i18n/README.ko.md) · [Français](i18n/README.fr.md) · [Italiano](i18n/README.it.md)
