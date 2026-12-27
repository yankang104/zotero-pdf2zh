# Zotero PDF2zh (YK)

在 Zotero 里右键文献或直接在 PDF 阅读器顶部点「翻译」，就能把译文存到原文所在条目下。想逐段核对，选**双语对照 PDF**（左原文、右译文）；想在电脑或平板上纯中文阅读，选**单语 PDF**。原文附件始终保留。

**4.2.27**　[下载插件 XPI](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.27/zotero-pdf-2-zh.xpi) · [下载 server.zip](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.27/server.zip) · [安装与升级](docs/zh/guide/installation.md) · [全部设置说明](docs/zh/guide/settings-reference.md) · [常见问题](docs/zh/guide/faq/index.md) · [4.2.27 更新说明](docs/releases/v4.2.27.md) · [English](i18n/README.en.md)

![同一页左边是英文原文，右边是中文译文](docs/public/yk/bilingual.png)

> 本仓库包含 **Zotero 插件**与配套 **YK Python 服务端**，统一使用 `PDFMathTranslate-next` 引擎（4.2.27 配套 `pdf2zh_next 2.10.2+yk.20` 与 `BabelDOC 0.8.2+yk.18`）。升级时请同步更新插件和服务端。

---

## 快速开始（Windows x64）

只需下载上方两个发布文件。插件负责 Zotero 交互与附件导入，服务端负责管理翻译环境、排队调度并调用引擎处理 PDF。

1. **安装插件。** 打开 [Zotero 桌面版](https://www.zotero.org/download/)，进入 **工具 → 插件**，点右上角齿轮，选择 **从文件安装插件**，选中 `zotero-pdf-2-zh.xpi`（不要解压 XPI）。
2. **启动服务端。** 完整解压 `server.zip` 到可写目录，进入 `server`，双击 **`Start-Server-Windows.cmd`**。首次运行需联网，程序会自动准备隔离的 Python 3.12 环境、校验 SHA-256 下载配套引擎、字体和版面模型。等窗口显示 **翻译环境已就绪** 后，翻译期间保持窗口开启。
3. **开始翻译。** 先找一份可选中文字、允许外发到在线服务的短英文 PDF：
   - **文库列表**：展开文献条目，右键原文 PDF，选 **Zotero PDF2zh (YK) → 翻译为双语对照 PDF**（或**单语 PDF**）。
   - **PDF 阅读器**：打开原文后，直接点顶部工具栏右侧的 **翻译** 下拉菜单，选 **双语对照版**、**纯译文版** 或 **设置**。
4. **阅读译文。** 等 Zotero 右下角进度提示显示 **已导入**，展开原条目即可打开新附件。

**没有 API Key 也能先试译。** 全新安装默认英译简中，使用 `SiliconFlow Free`（可用性与额度取决于服务商）。在线翻译会把待译内容发给所选服务商并可能计费；涉及未公开论文前，请先确认是否允许外发。

下次使用只需重新双击启动脚本。已有自己的模型账号时，可直接查看[配置模型与 API](docs/zh/guide/configuration.md)；macOS、Linux、旧版升级与 Docker 部署见[安装与升级](docs/zh/guide/installation.md)和[Docker 部署](docs/zh/guide/docker.md)。

![Zotero 中同一条目下的 Original、YK Demo-dual、YK Demo-mono 和导入完成提示](docs/public/yk/library.png)

*图中 `Original` 为原文，`dual` 与 `mono` 为分别生成的两份附件（示例由本地模拟模型生成）。*

---

## 核心功能一览

### 1. 日常翻译与 Zotero 集成
- **双触发入口**：支持文库列表右键菜单（适配 Zotero 7–11）与 PDF 阅读器顶部工具栏下拉菜单，阅读中无需切回主列表即可触发翻译或打开设置。
- **单语与双语对照**：按需生成纯译文版（`mono`）或左右对照版（`dual`）；可勾选「双语对照时译文在左」对调位置，并可设置导入后自动在阅读器中打开。
- **批量提交与防重复**：一次选中多条文献或原文 PDF 批量提交，自动去重并过滤非原文附件，同时阻止同一 PDF 同一版式重复运行。
- **实时进度与中途取消**：右下角进度面板显示提交、排队、百分比进度、阶段信息与质量提示（含已译/待核对段数及原文页码），支持在面板或网页端随时取消。
- **灵活的附件重命名**：默认重命名 Zotero 附件标题（不破坏磁盘文件名），提供 5 种风格：短标题、短标题优先、标题前缀+年份、完整标题，以及自定义模板（支持 `{title}`、`{titlePrefix}[$N]`、`{shortTitle}`、`{author}`/`{firstCreator}`、`{year}`、`{service}`、`{type}`）。详见[附件命名说明](docs/zh/guide/attachment-naming.md)。
- **传输容错与自动恢复**：提交前单次预检服务端能力并自动同步本机端口；支持请求幂等防重（`X-PDF2zh-Request-Id`）、429 队列满退避重试、断线 30 秒重连宽限、成品下载失败自动重试与本机输出目录回退导入。

### 2. 排版、术语与内容控制
- **分区字体与字号**：除全局字体风格（自动/衬线/无衬线/手写）外，可分别设置**论文题名、章节与小标题、正文、图注与表题、脚注**的字号比例（75%–150%）、中文字体与拉丁字母/数字字体。详见[日常使用与排版](docs/zh/guide/translation-options.md#让译文更适合阅读)。
- **跳过末尾页与局部输出**：支持设置「跳过末尾页数」（如跳过参考文献），并可配合「仅保留实际翻译的页面」只输出已译页面。
- **自定义术语表与自动提取**：支持导入 UTF-8 CSV 术语表（提供模板下载，上限 1 MiB；导入后直接保存在 Zotero 设置中，原 CSV 移动或删除不影响翻译），并可开关自动术语提取与保存提取结果。
- **扫描件 OCR 与兼容性开关**：默认开启「自动开启 OCR 版临时解决方案」，也提供强制 OCR、跳过清理、禁用富文本翻译、增强兼容性、无水印输出及跳过翻译缓存等精细控制。
- **表格与公式兼容选项**：提供「翻译表格文本」「更美观的表格」与「数学公式兼容（实验性，改善部分老式 Advance/MathType 字体与 TeX 分数线）」。注：在当前配套的 BabelDOC `0.8.2+yk.18` 下，「更美观的表格」会自动回退到 BabelDOC 0.8.2 的原生 Rust 表格处理。

### 3. 模型接入与 LLM API 配置管理
在 **设置 → PDF2zh → 进阶设置 → LLM API 配置管理** 中集中管理所有模型凭据：
- **丰富内置服务与自定义接口**：内置 23 个翻译服务入口（OpenAI、OpenAI-Liked、DeepSeek、阿里云百炼、SiliconFlow、Gemini、智谱、ModelScope、Azure OpenAI、Ollama、XInference、DeepL、Groq、Grok、Qwen-MT 等）以及任意自定义服务。
- **三种原生 API 协议**：
  - `OpenAI Chat Completions`
  - `OpenAI Responses`（OpenAI、OpenAI-Liked 与自定义接口均可直接切换；若连到不支持原生 Responses 的旧版本机服务端，插件会自动启用 Zotero 进程内临时转发桥）
  - `Anthropic Messages`（自定义接口支持）
- **编辑器内置联调工具**：支持 **检查连接**（不调用模型）、**测试模型**（发真实探测请求）与 **获取模型列表**；同一服务仅激活一项配置，删除配置时联动清除服务端残留的旧密钥。
- **按服务限流与推理参数**：可为单个服务设置 **RPM（每分钟请求上限）**，在「额外参数」中配置温度、超时、JSON 模式、推理强度（`reasoning_effort`），以及 DeepSeek V4 / Flash 的思考模式与思考强度。详见[额外参数说明](docs/zh/guide/extra-params.md)。

---

## 高级功能

### 1. 多服务商自动切换（Failover）
当主服务限流、超时、服务异常或欠费时，自动切到其他已激活的备用服务继续翻译，适合长文防中断。
- **使用方式**：在「LLM API 配置管理」中激活多个兼容服务，用「置顶」排好备用顺序，勾选 **翻译失败时自动切换服务**（首次开启需确认外发与计费提示）。
- **调度规则**：每篇 PDF 从主服务开始；某家失败后立即切换下一家（默认单次超时 90 秒）；鉴权失败或余额不足的服务在本篇中停用；所有候选都失败时等待 15 秒再试一轮。进度面板与任务详情会展示切换次数、原因与各服务 Token 用量。
- **与缓存配合**：两轮都失败时不发布半成品 PDF；保留翻译缓存时，重新提交可复用已译段落。详见[主服务失败时自动切换](docs/zh/guide/configuration.md#主服务失败时自动切换)。

### 2. 本地账号池与多账号正文分流（Account Pools）
适合拥有多把同模型密钥、需要**多账号合译一篇长文**、**按额度组精细控速**或**同时并行翻译多篇论文**的本机桌面用户。

| 场景 | 网页监控「并行任务」 | 插件侧配置 |
|---|---|---|
| 一篇论文固定用一个账号 | `1` | 选一个池，关闭正文分流 |
| 多账号合译一篇长文（单池） | `1` | 选一个含多账号的池，服务端与插件均开启正文分流 |
| 跨多个池合译一篇长文 | `1` | 勾选或逗号分隔多个同模型、同资料库授权的池，开启正文分流 |
| 多篇论文同时并行翻译 | 提交前调为 `2`–`8` | 选池后回 Zotero 多选论文一次提交（按需决定单篇是否再分流） |

- **核心能力与安全隔离**：
  - **严格本机鉴权**：仅支持本机回环地址，Zotero 与服务端须同一系统用户运行；每次启动生成临时随机令牌写入 `~/.zotero-pdf2zh/pool-<端口>.token`，密钥仅通过环境变量（`ZOTERO_POOL_KEY_*`）或启动时隐藏输入提供，绝不写入配置文件或日志。
  - **资料库边界控制**：每个池通过 `libraryIds` 绑定允许处理的 Zotero 资料库编号，防止敏感文献误发到未授权账号。
  - **额度组滚动统计**：按 `quotaGroups` 精确管理并发数（`concurrency`）、滚动 60 秒 RPM 与 TPM（配合 `maxOutputTokens` 预留与按实扣减）。
  - **熔断、冷却与跨池重分配**：429 按 `Retry-After` 冷却对应额度组；401 / 明确凭据错误暂停单账号、402 / 额度耗尽暂停整组，5 分钟后单探针指数退避恢复；多池模式下正文批次遇鉴权/限流/欠费可在授权范围内重分配；单次排队超时 60 秒即止损。
  - **隔离运行**：每篇论文通过 `/internal/pool/<task_id>/v1` 与临时令牌接入，任务结束即注销；探测、术语提取与单段补译固定走主账号，正文按批分流。
- **限制说明**：账号池目前仅支持兼容 Chat Completions 的接口；启用账号池后将忽略普通服务和主备自动切换设置，且不自动同步端口。完整模板与配置教程见 [账号池与正文分流指南](server/doc/account-pools.md)。

### 3. YK 服务端 Web 监控台、预热待命与环境自检
启动服务后，在插件设置中点 **打开网页监控**（默认 `http://127.0.0.1:8891/`）：
- **实时任务面板**：基于 SSE（`/events`）每秒刷新进度、账号池各成员正文批数与并发峰值，支持在线取消任务、实时调整最大并行篇数（1–8，持久化到 `config/server_prefs.json`）以及开关/自定义完成提示音。
- **翻译历史与在线预览**：查看历史记录与部分翻译质量报告，直接在线预览或下载已生成的 PDF 与术语表；即使 Zotero 端导入失败也能在此找回成品，避免重译重复计费。
- **一键环境自检（Doctor）与脱敏排障**：只读检查磁盘空间、目录权限、Python 虚拟环境与引擎版本、未知错误指纹，支持一键复制脱敏诊断报告与单任务最近日志（`/api/doctor`、`/api/task/<task_id>/log`）。
- **预热与常驻待命**：服务端启动后后台预热依赖、字体与版面模型；Windows 空闲内存 ≥ 3 GiB 时常驻一个无凭据预加载进程，减少首篇论文启动等待。
- **重启状态持久化**：任务状态与幂等请求索引存入 `server/translated/.task-state/<port>.sqlite3`，服务重启后已完成任务仍可查，异常中断任务明确标为已中断。

---

## 一次翻译经过哪些步骤

```text
Zotero 插件（校验原文 / 能力预检 / 幂等提交）
    │  POST /translate（附本次配置、术语、协议或账号池选择）
    ▼
YK Server（JobQueue 排队 / SQLite 持久化 / 账号池本地代理 / 挂载运行时策略）
    │  移交待命进程或启动隔离 Python 环境
    ▼
PDFMathTranslate-next（协议适配 / 限流 / 多服务切换 / 缓存）
    │  调度翻译回调
    ▼
BabelDOC（Rust + Python 解析、公式/引用保护、翻译编排、并发排版与写出 PDF）
    │  产出 mono / dual PDF 与 translation-report.json
    ▼
YK Server 校验并发布 ──> Zotero 插件轮询完成 ──> 下载校验、按模板重命名并导入原条目
```

- 引擎如何对接模型协议、限流与切换：见 [PDFMathTranslate-next (YK)](https://github.com/yankang104/PDFMathTranslate-next)
- 引擎如何保护公式/分式/等号、跨页连贯翻译与排版：见 [BabelDOC (YK)](https://github.com/yankang104/BabelDOC)

---

## 按场景快速查文档

| 我想… | 从哪里开始 |
| --- | --- |
| 换语言，或接自己的 API / 切换协议 | [配置服务、自定义接口与切换协议](docs/zh/guide/configuration.md#使用自己的-api) |
| 调大字号、改字体、把译文放左边、跳末尾页 | [日常使用与排版](docs/zh/guide/translation-options.md#让译文更适合阅读) |
| 导入自定义术语表 CSV | [自定义术语表](docs/zh/guide/configuration.md#自定义术语表) |
| 自定义译文附件标题格式 | [附件命名说明](docs/zh/guide/attachment-naming.md) |
| 配置主服务失败时自动切换备用服务 | [主服务失败时自动切换](docs/zh/guide/configuration.md#主服务失败时自动切换) |
| 配置多账号池与单篇正文分流 | [账号池与正文分流](server/doc/account-pools.md) |
| 查看全部设置项与额外参数 | [全部设置说明](docs/zh/guide/settings-reference.md) · [额外参数说明](docs/zh/guide/extra-params.md) |
| 使用 Docker 或 macOS / Linux 部署 | [安装与升级](docs/zh/guide/installation.md) · [Docker 部署](docs/zh/guide/docker.md) |

---

## 常见问题速查

- **右键没有翻译菜单**：确认插件已启用；在 Zotero 中先打开一次原文等附件同步到本机，再右键该 PDF（或直接在阅读器右上角点「翻译」）。
- **连不上服务端**：在「服务连接」核对启动窗口显示的完整地址并点「检查连接」；账号池模式不会自动同步端口，须手动填准确端口。
- **检查连接通过，但翻译失败**：连接通过只说明插件能访问服务端。使用自有 API 时请在编辑器里点「测试模型」，并核对[模型、密钥与额度排查](docs/zh/guide/faq/translation-service.md)。
- **翻译完成但 Zotero 没导入**：先点「打开网页监控 → 翻译历史」查看成品并直接下载，不要立刻重译以免重复计费。

[按症状排查](docs/zh/guide/faq/index.md) · [反馈问题](https://github.com/yankang104/zotero-pdf2zh/issues)

---

## 本地开发与测试

开发环境使用 **Node.js 22** 与 **Python 3.12**。完整构建、依赖基线与发布说明见 [开发与发布指南](docs/fork-development.md) 和 [依赖基线](server/doc/dependency-baseline.md)。

```powershell
# 1. Zotero 插件测试、规范检查与构建（输出到 plugin/build/zotero-pdf-2-zh.xpi）
Set-Location plugin
npm ci
npm test
npm run lint:check
npm run build

# 2. YK 服务端编译检查与单元测试
Set-Location ..
python -m compileall -q server
$env:PYTHONPATH = "server"
python -m pytest -q server/tests

# 3. 打包与发布工具测试
python -m unittest discover -s tools/tests -p "test_*.py"
python tools/package_server.py --output dist/server.zip
```

---

## 配套项目、来源与许可

- 本仓库与配套引擎由 [yankang104](https://github.com/yankang104) 独立维护：[zotero-pdf2zh](https://github.com/yankang104/zotero-pdf2zh) · [PDFMathTranslate-next](https://github.com/yankang104/PDFMathTranslate-next) · [BabelDOC](https://github.com/yankang104/BabelDOC)。
- 基于 [guaguastandup 的 Zotero PDF2zh](https://github.com/guaguastandup/zotero-pdf2zh)，沿用 [GNU AGPLv3](LICENSE)。感谢[上游贡献者](https://github.com/guaguastandup/zotero-pdf2zh/graphs/contributors)、[PDFMathTranslate](https://github.com/Byaidu/PDFMathTranslate)、[PDFMathTranslate-next](https://github.com/PDFMathTranslate-next/PDFMathTranslate-next)、[BabelDOC](https://github.com/funstory-ai/BabelDOC) 与 [Zotero Plugin Template](https://github.com/windingwind/zotero-plugin-template) 的开发者。

[English](i18n/README.en.md) · [日本語](i18n/README.ja.md) · [한국어](i18n/README.ko.md) · [Français](i18n/README.fr.md) · [Italiano](i18n/README.it.md)
