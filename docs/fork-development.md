# Zotero PDF2zh (YK) 开发与发布

本项目从 guaguastandup/zotero-pdf2zh 派生。插件、Server 和发布流程在本仓库，PDF2zh Next 与 BabelDOC 的开发分别在 `yankang104/PDFMathTranslate-next` 和 `yankang104/BabelDOC`。三个项目保留上游许可和署名。

## 本机开发

基线是 Node.js 22、Python 3.12、PDF2zh Next 2.10.2、BabelDOC 0.7.1、PyMuPDF 1.28.2。插件依赖通过 `npm ci` 安装。用 `npm run build` 生成 `plugin/build/zotero-pdf-2-zh.xpi`。

本机工作区的 `Start-Dev-Server.ps1` 使用隔离的 Python 环境，在 `127.0.0.1:8891` 启动 Server。脚本关闭源码自动更新，以便保留开发改动。`Start-Dev-Zotero.ps1` 使用独立配置和空文库，安装上一次构建的 XPI。通过 Zotero 的“工具 → 插件”启用 Zotero PDF2zh (YK)，然后在插件设置中检查连接。安装正式版本时，Server 启动器也默认使用 8891 端口。

本机的 PDF2zh Next 以 editable 模式安装，Server 执行该工作区的源代码。`Start-Dev-Server.ps1` 将 BabelDOC 源码加入 `PYTHONPATH`，其中的 `_rust_il.pyd` 使用同版本 PyPI 安装包中的原生扩展（仅限本机开发，Git 忽略该文件）。修改其 Rust 字体、布局、排版或 PDF 写出逻辑后，应使用该项目的 wheel 工作流构建，再更新调试环境的原生扩展。

## 改进内容

| 目标 | 代码入口 | 验收方式 |
| --- | --- | --- |
| 自定义 API 地址、模型和思考深度 | `plugin/addon/content/llmApiEditor.xhtml`、`server/utils/config_map.py`、PDF2zh Next 的 `translator/translator_impl/openai.py` | 用本机模拟 API 抓取请求。按模型核对思考字段和档位，验证不支持的模型不会收到错误参数。 |
| 专业符号、文字清晰度和字体 | `server/utils/math_fonts.py`、BabelDOC `rust/p2_stages/src/font_mapper.rs` 和 `rust/writer_core/src/fonts.rs` | 对照原 PDF 的希腊字母、上下标、数学字形和嵌入字体，检查显示与文本提取。 |
| 双栏段落错位和遮挡 | `server/utils/math_layout.py`、BabelDOC `rust/p2_stages/src/stages/layout_parser.rs` 与 `typesetting.rs` | 使用双栏论文页，检查阅读顺序、列边界及公式与正文重叠。 |
| 表格翻译 | `server/utils/table_geometry.py`、`server/utils/table_batching.py` 和 `server/utils/table_runner.py` | 检查跨行跨列、长译文、单位和表格内公式。对问题页分别记录保留布局模式与固定布局模式的表现。 |

原有界面已经支持自定义兼容接口，部分模型也已有思考参数。先用基线复现请求或 PDF 问题，再针对具体模型和样本文档修改。

## 给其他用户发布

1. 在自己的 GitHub 仓库启用 Actions，合入经过测试的改动，并让 `plugin/package.json` 与 `server/server.py` 的版本一致。发布标签用 `v` 加上述版本号。
2. 确认翻译引擎依赖与版本匹配。发布修改过的引擎时，先构建兼容的 wheel，并让 Server 安装清单固定到对应发布资产。保留许可证及对应版本的源码入口。
3. GitHub Actions 根据版本标签生成 XPI 和 `server.zip`。插件的更新清单由构建工具放在 `release` 标签下，Server 默认检查本仓库的正式 Releases。
4. 发版前安装旧版 XPI，验证 Zotero 能检查并加载新版。用旧 Server 验证能发现同一版 `server.zip`，并确认本机配置在更新后仍然可读。API 密钥通过个人配置输入。
