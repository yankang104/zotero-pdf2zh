# Zotero PDF2zh (YK)

在 Zotero 里右键一篇论文，选择**双语对照**或**单语译文**。翻译完成后，新 PDF 会作为附件回到原条目下，原文仍可单独打开。

[下载 YK 发布版](https://github.com/yankang104/zotero-pdf2zh/releases) · [安装与升级](docs/zh/guide/installation.md) · [English](docs/en/guide/installation.md) · [反馈问题](https://github.com/yankang104/zotero-pdf2zh/issues)

## 安装说明

本文对应 **4.2.4**。在 [Releases](https://github.com/yankang104/zotero-pdf2zh/releases) 中展开同一版本的 **Assets**，下载 `zotero-pdf-2-zh.xpi` 和 `server.zip`。前者给 Zotero 增加菜单，后者在电脑上处理 PDF。GitHub 自动生成的 Source code 压缩包供开发使用。

### Windows x64 首次安装

1. 安装 [Zotero 桌面版](https://www.zotero.org/download/) 和 [uv](https://docs.astral.sh/uv/getting-started/installation/)。重新打开 PowerShell，运行 `uv python install 3.12`，再用 `uv python find 3.12` 确认能找到解释器。
2. 把 `server.zip` 完整解压到有写入权限的新文件夹。打开其中的 `server`，双击 **`Start-Server-Windows.cmd`**，翻译期间保持终端开启。首次准备依赖需要联网。
3. 在浏览器打开 [本机服务状态](http://127.0.0.1:8891/health)。看到 `status` 为 `ok`、`version` 为 `4.2.4` 即可继续。若终端显示其他端口，以终端为准。
4. 打开 Zotero 的 **工具 → 插件**，点齿轮，选择 **从文件安装插件**，选中未解压的 `.xpi`。按提示重启后，进入 **设置 → PDF2zh**，填写 `http://127.0.0.1:8891`，点击 **检查连接**。地址末尾不要加 `/health`。
5. 先用一页能选中文字、没有敏感信息的英文 PDF。展开文献条目，右键原文附件，选择 **Zotero PDF2zh (YK) → 翻译为双语对照 PDF**。首次试译还会下载引擎依赖、字体和版面模型。完成后打开新增的附件，核对原文和译文。

下次使用只需启动 Server，再从 Zotero 右键翻译。可以为启动脚本创建快捷方式，脚本本身留在 `server` 文件夹中。

**换用自己的模型**　默认引擎为 `pdf2zh_next`，默认服务为 `siliconflowfree`，可用性取决于服务商。使用自己的 API 时，进入 **进阶设置 → LLM API 配置管理**，双击编辑配置，填入地址、模型和密钥，保存并激活，再在「翻译方向」中选中对应服务。

**数据与费用**　使用在线服务时，待译内容会发给所选服务商。启用自动切换后，备用服务也可能收到内容并计费。请先确认文档允许外发。

## 常见问题

| 遇到的情况 | 先做这一步 |
| --- | --- |
| 提示找不到 uv 或 Python | 在新终端运行 `uv --version` 和 `uv python find 3.12`。启动脚本要求两者已安装。 |
| 检查连接失败或版本不对 | 核对终端地址与 `/health`。旧服务仍在运行时，等任务完成再退出旧窗口，启动新版。 |
| 连接成功但翻译失败 | 看终端第一条错误。下载失败请查网络和磁盘空间，模型报错请查已激活的配置、权限和额度。 |
| 从其他版本切换 | YK 有独立的插件 ID 和更新通道。首次切换需手动安装 YK 的 XPI 和 Server。升级前保留旧目录及配置。 |

[macOS、Linux 和升级步骤](docs/zh/guide/installation.md) · [Docker 部署](docs/zh/guide/docker.md) · [设置字段](docs/zh/guide/settings-reference.md) · [故障排查](docs/zh/guide/faq/index.md) · [4.2.4 更新说明](docs/releases/v4.2.4.md)

## 维护与来源

[yankang104](https://github.com/yankang104) 维护 YK 版的插件、Server 和配套引擎 [PDFMathTranslate-next](https://github.com/yankang104/PDFMathTranslate-next) 与 [BabelDOC](https://github.com/yankang104/BabelDOC)。YK 版支持自定义模型接口、服务切换、翻译进度查看和双语附件管理。开发与打包见[维护指南](docs/fork-development.md)。

本项目基于 [guaguastandup 的 Zotero PDF2zh](https://github.com/guaguastandup/zotero-pdf2zh)，沿用 [GNU AGPLv3](LICENSE)。感谢[上游贡献者](https://github.com/guaguastandup/zotero-pdf2zh/graphs/contributors)、[PDFMathTranslate](https://github.com/Byaidu/PDFMathTranslate)、[PDFMathTranslate-next](https://github.com/PDFMathTranslate-next/PDFMathTranslate-next)、[BabelDOC](https://github.com/funstory-ai/BabelDOC) 和 [Zotero Plugin Template](https://github.com/windingwind/zotero-plugin-template) 的开发者。
