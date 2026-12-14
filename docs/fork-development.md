# Zotero PDF2zh (YK) 开发与发布

本项目由 [guaguastandup/zotero-pdf2zh](https://github.com/guaguastandup/zotero-pdf2zh) 派生。插件和 Server 在 [yankang104/zotero-pdf2zh](https://github.com/yankang104/zotero-pdf2zh) 一起发布。配套引擎由 [yankang104/PDFMathTranslate-next](https://github.com/yankang104/PDFMathTranslate-next) 和 [yankang104/BabelDOC](https://github.com/yankang104/BabelDOC) 分别发布。三个项目保留上游许可和署名。

## 一次翻译经过哪些模块

在 Zotero 里选中 PDF 后，插件把文件和本次配置提交给 Server。Server 为任务分配 UUID 并调用所选引擎。以 Next 为例，BabelDOC 解析页面、提供待译段落，Next 的协议适配器调用模型，再由 BabelDOC 排版并写出 PDF。Server 登记产物后，插件按任务编号取得文件并导入 Zotero。

| 要修改的功能 | 代码入口 | 该模块负责什么 |
| --- | --- | --- |
| Zotero 交互和任务通信 | `plugin/src/modules/pdf2zhHelper.ts`、`pdf2zhTaskClient.ts` | Helper 组装配置并更新界面，任务客户端负责提交、重试及轮询。可恢复提交复用同一请求编号，收到回执后按 Server UUID 查询。 |
| HTTP 请求和排队 | `server/server.py`、`server/utils/job_queue.py` | 路由校验请求、准备任务文件。队列在解码 PDF 前预留容量，工作线程退出时归还名额。翻译、双语对照和裁剪对照共用这条路径。 |
| 任务状态与重启恢复 | `server/utils/task_manager.py`、`task_store.py` | TaskManager 管理进度、取消和终态。TaskStore 用 SQLite 保存请求编号与任务的对应关系及产物索引。服务重启后，已完成任务仍可查询，中途停止的任务标记为中断。 |
| 运行环境和模型请求 | `server/utils/execute.py`、Next 的 `translator/translator_impl/openai.py` | Server 检查实际执行环境支持的协议并读取子进程进度。Next 构造模型请求、处理重试、判断返回是否完整，以及按实际端点区分缓存。 |
| PDF 解析、段落与写出 | BabelDOC 的 `rust/parser_core`、`rust/pipeline_stages`、`rust/writer_core` | Rust 层处理页面结构、参考文献片段、排版和 PDF 写出。`rust/py_bridge` 衔接 Python 调用，Server 的 `utils/reference_layout.py` 传递跨页、跨分卷的参考文献上下文。 |

桌面 Server 默认同时执行 1 个任务，允许 4 个任务等待，单次 HTTP 请求体上限为 256 MiB，包含 Base64 编码开销。可通过 `--max-concurrent-jobs`、`--max-pending-jobs`、`--max-upload-mib` 调整。按任务查询的接口为 `GET /api/tasks/<task_id>`。恢复索引位于 `server/translated/.task-state/<port>.sqlite3`，PDF 文件保存在输出目录。

## 本机开发

开发环境使用 Node.js 22 和 Python 3.12。在 `plugin` 目录执行 `npm ci`、`npm test`、`npm run lint:check` 和 `npm run build`。构建结果位于 `plugin/build`，包括 `zotero-pdf-2-zh.xpi` 和更新清单。

YK v4.2.5 对应 `pdf2zh_next==2.10.2+yk.4`、`BabelDOC==0.8.2+yk.2` 和 `PyMuPDF==1.28.2`。Windows x64 的 CPython 3.12 wheel 在 `server.zip` 的 `server/wheels` 目录中。其他平台需要 Rust、Cargo 和系统编译工具，从匹配的 YK 源码构建 BabelDOC。首次安装仍需联网获取第三方依赖、模型和字体，在线翻译还需访问服务商 API。详见[依赖基线](https://github.com/yankang104/zotero-pdf2zh/blob/main/server/doc/dependency-baseline.md)。

开发时在 `server` 目录启动测试实例。若同时调试引擎，可把两个相邻源码仓库加入当前终端的 `PYTHONPATH`。BabelDOC 需要与源码匹配的原生扩展，修改 Rust 实现后请重新编译。

在「LLM API 配置管理」新增自定义接口时，可以选择 Chat Completions、OpenAI Responses 或 Anthropic Messages。使用后两种协议时，选择 `pdf2zh_next` 引擎，并运行与插件配套的 YK Server 和 PDF2zh Next。Base URL 可以填写带网关前缀的 API 根地址，也可以填写完整请求地址。思考强度留在「默认」时，请求由模型自身的默认设置决定。

## 改进内容

| 目标 | 代码入口 | 验收方式 |
| --- | --- | --- |
| 自定义 API 协议、地址、模型和思考强度 | `plugin/addon/content/llmApiEditor.xhtml`、`server/server.py`、PDF2zh Next 的 `translator/translator_impl/openai.py` | 用本机模拟 API 核对三种协议的请求路径和思考参数。 |
| 专业符号、文字清晰度和字体 | `server/utils/math_fonts.py`、BabelDOC `rust/pipeline_stages/src/font_mapper.rs` 和 `rust/writer_core/src/fonts.rs` | 对照原 PDF 的希腊字母、上下标、数学字形和嵌入字体，检查显示与文本提取。 |
| 双栏段落错位和遮挡 | `server/utils/math_layout.py`、BabelDOC `rust/pipeline_stages/src/stages/layout_parser.rs` 与 `typesetting.rs` | 使用双栏论文页，检查阅读顺序、列边界及公式与正文重叠。 |
| 表格翻译 | `server/utils/table_geometry.py`、`server/utils/table_batching.py` 和 `server/utils/table_runner.py` | 检查跨行跨列、长译文、单位和表格内公式。对问题页分别记录保留布局模式与固定布局模式的表现。 |

原有界面已经支持自定义兼容接口，部分模型也已有思考参数。先用基线复现请求或 PDF 问题，再针对具体模型和样本文档修改。

## 版本与更新通道

1. 先在 YK 的 Next 和 BabelDOC 仓库发布匹配的引擎版本和源码。核对 Server 的安装清单与发布资产，并保留上游许可证。
2. 同步 `plugin/package.json`、`plugin/package-lock.json` 和 `server/server.py` 的版本。本版为 `4.2.5`，对应标签 `v4.2.5`。保留插件 ID `pdf2zh@users.noreply.github.com.yankang104` 和偏好前缀 `extensions.zotero.pdf2zh-yk`，使旧版 YK 能原位升级。
3. 在同一个正式版本下发布 [zotero-pdf-2-zh.xpi](https://github.com/yankang104/zotero-pdf2zh/releases/latest/download/zotero-pdf-2-zh.xpi)、[server.zip](https://github.com/yankang104/zotero-pdf2zh/releases/latest/download/server.zip) 和 [docker.zip](https://github.com/yankang104/zotero-pdf2zh/releases/latest/download/docker.zip)。Docker 仅提供本地构建材料，不发布预构建镜像。手动下载使用 `releases/latest/download/`。Server 默认检查本仓库的正式发布。
4. 把 [update.json](https://github.com/yankang104/zotero-pdf2zh/releases/latest/download/update.json) 与 [update-beta.json](https://github.com/yankang104/zotero-pdf2zh/releases/latest/download/update-beta.json) 和 XPI 一起上传到同一份草稿，再将它设为最新正式版。清单的 `update_link` 必须指向带版本号的 XPI，`update_hash` 必须与实际文件的 SHA-512 一致。发布后从两个公开入口下载并逐字节核对。
5. 4.2.4 的旧清单地址已失效，升级需手动安装一次 4.2.5 的 XPI。确认原有设置仍在，再检查插件更新与 Server 版本，并试译一页。上游版使用不同的插件 ID。
