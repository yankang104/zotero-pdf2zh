pref-title = Zotero PDF2zh (YK)
pref-help = { $name } Build { $version } { $time }

pref-config          = Zotero PDF2zh配置
pref-config-basic    = PDF2zh翻译配置
pref-journal-title = 文献翻译设置
pref-journal-direction = 翻译方向
pref-journal-direction-note = 语言与翻译服务
pref-journal-connection = 服务连接
pref-journal-connection-note = Python 服务器
pref-journal-requests = 请求与进度
pref-journal-requests-note = 并发和页面范围
pref-journal-layout = 排版与输出
pref-journal-layout-note = 字体与字号、附件命名、自动打开
pref-journal-naming = 附件命名与双语顺序
pref-journal-advanced = 进阶设置
pref-journal-advanced-note = 术语表、表格与公式、OCR、缓存、API 管理
pref-journal-api = LLM API 配置管理
pref-llm-failover = 翻译失败时自动切换服务
pref-llm-failover-note = Next 先用当前选定的翻译服务，再按列表顺序尝试其他已激活的服务。可用「置顶」调整备用顺序。各服务可能收到文档内容并单独计费。
pref-journal-api-note = 双击配置可编辑，点击状态可激活或停用。同一服务只能激活一项配置。
pref-journal-help = 注意事项
pref-journal-run = 翻译前请先启动服务器并保持终端开启。请同步更新插件和服务器。
pref-journal-docs = 使用文档
pref-journal-free = 本插件免费开源。YK 版由 yankang104 维护，基于 guaguastandup 的 Zotero PDF2zh。
pref-serverip        = 服务器地址
pref-service         = 翻译服务
pref-qps             = 最大 QPS
pref-qps-unit        = 次 / 秒
pref-poolSize        = 最大并发数
pref-pool-unit       = 0 跟随 QPS
pref-page-unit       = 页
pref-rename          = 翻译后重命名附件标题
pref-rename-style    = 标题格式
pref-rename-style-short =
    .label = 短标题-服务-类型
pref-rename-style-short-or-prefix =
    .label = 短标题优先-服务-类型
pref-rename-style-prefix =
    .label = 标题前缀-年份-服务-类型
pref-rename-style-full =
    .label = 完整标题-服务-类型
pref-rename-style-custom =
    .label = 自定义模板
pref-rename-example-shortTitle = 示例：LLM Survey-服务-类型
pref-rename-example-shortTitleOrPrefix = 有短标题时用短标题；没有时按上面的词数截取。示例：{ $prefix }-服务-类型
pref-rename-example-titlePrefix = 示例：{ $prefix }-2024-服务-类型
pref-rename-example-fullTitle = 示例：Attention Is All You Need-服务-类型
pref-rename-example-custom = 模板示例：{ $example }
pref-rename-prefix-length = 前缀单词数
pref-rename-template = 标题模板
pref-showProgress    = 在 Zotero 右下角显示翻译进度
pref-skipLastPages   = 跳过末尾页数

pref-sourceLang      = 源语言
pref-targetLang      = 目标语言

pref-clear =
    .label = 清除

# pdf2x
pref-ocr             = 强制开启OCR版临时解决方案（不推荐）
pref-autoOcr         = 自动开启OCR版临时解决方案
pref-transFirst      = 双语对照时译文在左
pref-next-output = 排版
pref-next-content = 表格、公式与参考文献
pref-next-glossary = 术语表
pref-next-scans = 扫描件与 OCR
pref-next-advanced = 兼容性与缓存
pref-noWatermark = 无水印输出（兼容较早的 Next 版本）
pref-fontFamily      = 选择字体
pref-typography = 分区字体与字号
pref-typography-role = 文档部分
pref-role-title = 论文题名
pref-role-heading = 章节与小标题
pref-role-body = 正文
pref-role-caption = 图注与表题
pref-role-footnote = 脚注
pref-typography-scale = 相对原字号（75% 至 150%）
pref-typography-family = 本部分字体
pref-typography-latin = 普通拉丁字母与数字
pref-family-global = 跟随全局字体
pref-family-role = 跟随本部分字体
pref-family-auto = 匹配原文字体风格
pref-family-serif = 衬线体
pref-family-sans = 无衬线体
pref-family-script = 手写体
pref-pdf2x-config-title = pdf2zh 2.x 配置
pref-saveGlossary    = 保存自动提取术语表
pref-disableGlossary = 禁用自动术语提取

pref-glossary-file-choose = 选择术语表 CSV…
pref-glossary-file-template = 下载模板
pref-glossary-file-clear = 移除
pref-glossary-file-help = 不知道格式？点「下载模板」，填好术语保存后，再点「选择术语表 CSV」上传即可。术语内容会保存在设置里，原文件移动或删除都不影响翻译。
pref-enhanceCompatibility         = 增强兼容性（会启用跳过清理、禁用富文本翻译，并可能使译文在前）
pref-skipClean                    = 跳过清理步骤（可能增强兼容性）
pref-disableRichTextTranslate     = 禁用富文本翻译（可能增强兼容性）
pref-translateTableText           = 翻译表格文本（实验性）
pref-prettierTables = 更美观的表格
pref-onlyIncludeTranslatedPage    = 仅保留实际翻译的页面（仅设置跳过/选择页面时生效）

pref-output = 翻译结果
pref-output-hint = 在条目或原文 PDF 的右键菜单中选择单语或双语对照。每份原文生成一份所选附件。
pref-mono-open = 自动打开单语译文
pref-dual-open = 自动打开双语对照

pref-llmapi-services  = 翻译服务配置
pref-llmapi-add       = 新增
pref-llmapi-remove    = 删除
pref-llmapi-edit      = 编辑
pref-llmapi-activate  = 激活
pref-llmapi-deactivate = 停用
pref-llmapi-totop     = 置顶
pref-check-connection = 检查连接
pref-open-web-dashboard = 打开网页监控
pref-ignoreCache      = 跳过翻译缓存（重新请求翻译服务，会产生额外费用，默认关闭）

pref-mathCompatibility = 数学公式兼容（实验性，改善部分根号、变量和分数线）


pref-rename-template-fields = { $title } 完整标题 · { $prefix } 标题前缀 · { $short } 短标题 · { $author } 作者 · { $year } 年份 · { $service } 服务 · { $type } 输出类型。{ $count } 取前 5 词。

pref-service-config-hint = 请在「进阶设置」的「LLM API 配置管理」中填写并激活 API Key。服务器已配置时可忽略。
pref-account-pool = 本地 API 账号池 ID
pref-account-pool-load = 读取账号池
pref-account-split = 允许所选池内的多个账号共同翻译一篇论文的正文
pref-account-pool-note = 勾选账号池，或用逗号分隔多个 ID。多选时须开启正文分流，所有池须使用同一模型并获资料库授权。共享账号只计算一次。多个账号会收到正文，可能分别计费。「并行任务」设为 1 也能分流。留空沿用下方服务设置，使用账号池时忽略主备设置。
