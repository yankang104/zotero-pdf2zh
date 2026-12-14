# 2026-12-14 翻译与 PDF 输出的 11 项修复验收

按[原始故障清单](../specs/2026-12-13-targeted-defect-fixes-prompt.md)核对，11 项均已修复并完成离线回归。功能、可维护性和架构三路终审未发现尚待处理的阻断问题。最终版沿用 4.2.3 版本号，提供本地 XPI 和配套的 Windows x64 Server ZIP。未更新本机安装或发布到远端。

## 本地最终版

产物位于三个仓库共同父目录下的 `output/4.2.3-final-20261214/`。插件和 Server 需配套使用。建议将 Server 解压到新目录，保留原包和原环境。已安装的同版本引擎可能被复用，确认当前运行环境加载了随包提供的两个 wheel 后再验证引擎修复。

| 文件 | SHA-256 |
| --- | --- |
| `Zotero-PDF2zh-YK-4.2.3-final.xpi` | `ed36c35d9fff1e8410cf316efa8c1dee5555cd3a5d05b2c24b073fe4dd1caefe` |
| `PDF2zh-Server-4.2.3-final-win64.zip` | `a624612b629b32e84c5719b1d5b8e031b59caa5eb70e5c4df9fd7ed4caa14d1d` |

Windows 包使用 Next `db014e62d55a3b3046f53ba94801353dc026cf21` 和 BabelDOC `9805a4aaf74fa9f12ec86c2522714be339716b6d` 的源码。两个 wheel 的校验值仅在本地打包副本的 `server/config/venv.json.example` 中更新，随包清单 `PDF2zh-Server-4.2.3-final-win64.manifest.json` 记录了文件哈希。仓库中指向已发布版本的下载校验值保持原样。单独从原有远程标签安装不会取得本次引擎修复。

## 故障、修复与验收结果

| 项目 | 根因 | 现有行为与回归证据 |
| --- | --- | --- |
| 1. Bing 和 Google 长文本 | 单次请求前直接截取字符串前缀，缓存却使用完整输入 | 按服务上限分段，保留边界空白并按顺序合并。每次实际发送均限流，瞬时失败只重试当前段。后段失败时不缓存前缀。纯空白直返仅用于这两个适配器。 |
| 2. Google 错误缓存 | HTTP 400 被转成普通译文，正则匹配还可能在内嵌标签处提前结束 | HTTP 错误向上传递。完整解析结果容器中的文本与换行，拒绝未闭合的结果。缓存参数隔离旧结果。 |
| 3. Unicode 字符 | 清理函数删除整个 Unicode C 类 | 只清理非空白的 Cc 控制字符，保留有语义的格式字符和空白。 |
| 4. Xinference 正文 | 直连和服务池都在全文替换结束标记 | 共用解码逻辑，仅移除响应明确声明且位于末尾的停止序列。正文和缺少明确声明时的字面标记均保留。直连、服务池和恢复缓存都有回归。 |
| 5. PDF 缺字 | 缺字后其余排版单元仍可被写成残缺译文 | 目标字形或样式不可用时恢复完整原段，质量摘要记录未译。多行参考文献重排保留词间距和链接，邻近条目仍可翻译。 |
| 6. PDF 对象修复 | 预处理清除有效批注，读取异常时改写对象，还可能覆盖编码流 | 只替换实际存在且明确为 `null` 的非流对象。验证了正常批注、空闲引用、编码流和读取失败后的原对象。 |
| 7. Form XObject | 写入失败仅记录警告，随后继续替换页面内容 | 失败带对象编号沿 Rust 错误路径返回。无效 Form 的测试确认页面内容引用未被替换。 |
| 8. 作者翻译摘要 | 主动保留和翻译失败共用同一状态 | 区分用户指定保留与翻译未完成。部分失败按作者行计一次，并记录原页码，排版同时失败也不重复计数。 |
| 9. 并排 PDF | 以较短文档的页数为上限，共用旋转方向，忽略嵌入异常 | 保留所有页面，缺页侧留空。两侧分别处理裁框、旋转和链接。并排页绘制可见批注外观，隐藏批注不显示，嵌入错误向上传递。 |
| 10. 流式模型测试 | 依赖响应首字段识别 SSE，部分回复、错误和完成事件可能被误判 | 按空行组帧，读取 `data`，支持 `id`、`retry`、多行数据和命名心跳。Chat、Responses、Messages 都覆盖多段文本和完成状态。Messages 另验证了非字符串文本、无停止原因、截断、拒答和达到输出长度上限。 |
| 11. 服务器密钥清理 | 接口吞掉配置错误，插件不检查响应，自定义网关可能与内置服务同名 | Server 串行处理并保留单文件原子替换，部分失败返回 HTTP 500 和逐引擎结果。插件核对 HTTP 与响应体，汇总提示未确认的服务。同名自定义网关不会触发内置密钥清理。 |

## 验证记录

| 范围 | 结果 |
| --- | --- |
| Zotero 插件 | 独立导出的提交版本通过 261 项测试，无跳过。TypeScript、ESLint、全目录 Prettier 和生产构建通过。 |
| PDFMathTranslate-next | 250 项测试及 74 个子测试通过。最终运行产生 69 条警告。 |
| BabelDOC Python | 61 项测试及 80 个子测试通过。 |
| BabelDOC Rust | 流水线、写入器和 IR 共 41 项通过，Python 桥接另有 2 项通过。重新生成的 IR 与工作区文件仅换行符不同。 |
| Server | 使用独立副本及示例配置，`unittest` 报告运行 337 项，0 失败、0 错误、15 条跳过记录。包含 2 项原生表格测试。 |
| 安装包 | 打包与产物校验测试 10 项通过。核对 XPI、更新清单、ZIP 文件内容和 wheel 摘要。用模拟引擎验证解压后 Server 的健康检查、任务提交与下载。 |
| 解压后复测 | 从 ZIP 所含的两个 wheel 离线安装到临时目录，复用已有的其他依赖。核对模块路径和原生扩展哈希后，38 项引擎测试及 11 个子测试、9 项密钥清理路由测试通过。这些复测与全量测试有重叠。 |
| 阅读器检查 | 固定版面和本地译文，实际写出单语及并排 PDF。两段译出，未译为 0。用 PyMuPDF 和 Poppler 核对裁框、页边文字、批注可见性、文字方向和链接位置。 |

Server 初次使用环境中安装的上游 Next 2.10.2，同一测试在三组参数下因缺失 `BasicSettings.translation_report` 报错。切换到本轮 YK 源码后通过，保留原断言。最终测试从本地同版本 wheel 读取 BabelDOC 的 YK 元数据，并断言实际加载独立副本的源码和本轮原生扩展。15 条跳过记录包括 8 条 POSIX 依赖、6 条文译 CLI 依赖和 1 个面向旧版 BabelDOC 的表格适配器测试类。

此前包含原有未提交改动的插件工作区通过 263 项测试，其中两项属于独立的模型超时改动。原有超时、界面和连接流程改动保留在原工作区，未纳入本次提交及安装包。三个仓库的提交差异均已检查空白错误。

## 审查与限制

- 功能审查复核了缺字回退、参考文献词界和链接、注释与编码流、Form 错误、作者摘要和并排合成。前轮审查复现的同名网关误删及命名心跳问题已补回归。
- 可维护性审查发现 Messages 的非字符串文本会被 `join` 隐式转为字符串。已复现并加入回归，修复后复核通过。SSE 组帧和通用事件处理共享，协议完成条件单独处理。
- 架构审查核对了缓存与请求策略、排版结果与质量摘要、网络调用与用户提示的职责边界。既有写入重试会复用字体元数据，可能重复追加字体 ID，未发现因此伪报成功的证据。本轮未扩大到整个写入器的重构。
- 续接终审时 `gpt-6.3-astra` 返回 503，三路改用 `gpt-6.2-astra`。审查以代码和测试用例为主，表中实测由主线程执行。未连接真实翻译服务，未在 Zotero 内实机操作，未读取或修改用户实际密钥。并排输出保留批注外观，未承诺批注仍可编辑。

## 改动文件与版本

以下按仓库相对路径分组，仅列与本次修复相关的文件。基准提交指本次修复前的版本。

**PDFMathTranslate-next 2.10.2+yk.3**，基准 `852d72adf991646e5661ff36a4e02d0c4412600c`。

- `pdf2zh_next/translator/` 下的 `base_translator.py`、`text_segmentation.py`、`failover.py`、`provider_attempt.py`、`xinference_response.py` 和 `translator_impl/` 下的 `bing.py`、`google.py`、`xinference.py`。
- `tests/` 下的 `test_translation_service_fixes.py`、`test_translation_pipeline.py`、`test_failover.py`。

**BabelDOC 0.8.2+yk.1**，基准 `70776515685e77a4979bd543a44b6d74463639d3`。

- `babeldoc/rust_writer_service.py` 和 `babeldoc/format/pdf/` 下的 `high_level.py`、`page_geometry.py`、`pdf_links.py`、`document_il/backend/pdf_assembler.py`。
- `rust/ir/schema.dsl.rs`、`rust/ir/src/generated.rs` 和 `rust/writer_core/src/pdf.rs`。
- `rust/pipeline_stages/src/` 下的 `stages/invisible_text_filter.rs`、`stages/paragraph_finder.rs`、`stages/paragraph_finder_inputs.rs`、`stages/typesetting.rs`、`stages/typesetting/typography.rs`、`translation/author_names.rs`。
- `rust/py_bridge/src/` 下的 `pipeline_runner.rs`、`production_stages.rs`、`translation/llm_only.rs`。
- `rust/pipeline_stages/tests/translation_format.rs` 和 `tests/` 下的 `test_translation_layout.py`、`test_pdf_assembly_and_repairs.py`、`test_pdf_free_xref.py`。

**Zotero 插件及 Server 4.2.3**，基准 `27c516f737d20fc2ebfe962b88b61e1b797d9026`。

- `plugin/addon/content/llmApiEditorEnhancements.js` 和 `plugin/src/modules/` 下的 `credentialClear.ts`、`llmApiPreferences.ts`、`preferenceScript.ts`。
- `plugin/tests/editorCatalog.test.mts`、`plugin/tests/credentialClearFlow.test.mts`、`server/server.py`、`server/utils/config.py`、`server/tests/test_llm_api_clear_route.py`。

验收使用 Windows、Python 3.12.16、PyMuPDF 1.28.2、Node.js 22.23.5。临时验证目录相对于三个仓库的共同父目录。`tmp/commit-check-20261214-1a0cdeb1/` 内有 `next-final.xml` 和 `babeldoc-final.xml`。扩展 SHA-256 为 `2466C384B798D3B74D0821344AB1BEE21961EEF33583C9023A09C15E4C00FC73`。阅读器样本和 `output.json` 位于 `tmp/reader-check-1a0cdeb1/output/`。
