startup-begin = 插件加载中
startup-finish = 插件已就绪

prefs-title = PDF2zh

prefs-menu-translate-mono = 翻译为单语 PDF
prefs-menu-translate-dual = 翻译为双语对照 PDF
prefs-menu-reader-translate = 翻译
prefs-menu-reader-dual = 双语对照版
prefs-menu-reader-mono = 纯译文版
prefs-menu-reader-settings = 设置

operation-progress-title = PDF2zh
operation-server-port-synced = 已从 { $address } 同步至新端口。
operation-progress-details = 详情
operation-progress-close = 关闭
operation-progress-cancel = 取消翻译
operation-progress-cancelling = 正在取消…
operation-progress-cancel-error = 未能确认取消，仍将跟踪任务。{ $detail }
operation-progress-collapse = 收起
operation-progress-expand = 展开
operation-progress-queued = 等待翻译
operation-progress-skipped = 已取消
operation-progress-not-submitted = 连接中断，未提交
operation-panel-submitting = 正在提交…
operation-panel-accepted = 已提交，等待翻译…
operation-panel-importing = 正在导入译文…
operation-panel-done = 已导入
operation-panel-partial = 已导入部分译文。已翻译 { $translated }/{ $total } 段，原文第 { $pages } 页有 { $unresolved } 段需核对。
operation-progress-processing = 正在准备请求...
operation-progress-submitting = 正在提交「{ $fileName }」...
operation-progress-accepted = 已提交，正在{ $action }「{ $fileName }」
operation-progress-running = 正在{ $action }「{ $fileName }」{ $suffix }
operation-progress-importing = 服务器已完成，正在导入「{ $fileName }」的译文...
operation-progress-file-done = 「{ $fileName }」已导入
operation-progress-file-cancelled = 「{ $fileName }」已取消
operation-progress-file-failed = 「{ $fileName }」失败：{ $message }
operation-progress-waiting = 等待处理「{ $fileName }」
operation-progress-reconnecting = 与 Server 的连接暂时中断，正在重新检查；任务可能仍在运行
operation-progress-summary = 正在处理 { $done }/{ $total } 个文件
operation-action-translate = 翻译
operation-batch-progress = 第 { $current }/{ $total } 个：{ $text }
operation-error-translate = 请选择原文 PDF，或选择含原文附件的条目。
operation-error-translation-already-running = 同一 PDF 的此版式正在翻译，请查看当前任务。

operation-error-no-selection = 请先选择一个条目或 PDF 附件。
operation-error-wenyi-translate-only = Wenyi 仅支持 PDF 翻译。
operation-error-wenyi-key-required = Wenyi 需要 DeepSeek API Key。请在「翻译服务配置」中填写并激活 DeepSeek 配置。
operation-error-unknown = 操作失败，未收到错误原因。请查看 Server 日志。
operation-error-single-file = 处理「{ $fileName }」时出错

    { $message }
operation-batch-started = 已开始处理 { $count } 个文件，请稍候
operation-batch-completed =
    { $kind ->
        [disconnected] 连接已中断。成功 { $succeeded } 个，部分翻译 { $partial } 个，失败 { $failed } 个，已取消 { $cancelled } 个，未提交 { $notSubmitted } 个
        [partial] 成功 { $succeeded } 个，部分翻译 { $partial } 个，失败 { $failed } 个，已取消 { $cancelled } 个
        [cancelled] 处理结束。成功 { $succeeded } 个，失败 { $failed } 个，已取消 { $cancelled } 个
        [failed] 处理失败。失败 { $failed } 个
        [mixed] 处理结束。成功 { $succeeded } 个，失败 { $failed } 个
       *[success] 全部完成。成功 { $succeeded } 个
    }
operation-error-no-files = Server 没有返回可导入的文件。请先检查任务记录和输出目录。
operation-error-output-mismatch = Server 返回的文件与所选翻译类型不符。请检查任务记录和输出目录。
operation-error-completed-no-files = Server 已标记任务完成，但没有返回文件。请先检查输出目录，确认结果后再决定是否重新翻译。
operation-table-native-fallback = 当前 Server 不支持所选的增强表格模式。本次使用普通表格翻译。

operation-error-no-attachment = 所选条目没有可用的 PDF 附件。请先添加 PDF，或直接选择 PDF 附件。
operation-error-not-pdf = 当前附件格式无法处理。请直接选择要处理的 PDF 附件。
operation-error-source-missing = 本机找不到原文 PDF。请先在 Zotero 中打开附件，等待同步下载，或重新链接本地文件。
operation-error-source-read = 原文 PDF 无法读取，文件尚未提交。请确认 Zotero 能打开它。

    原始错误：{ $detail }
operation-error-no-task-id = Server 已接收请求，但没有返回任务编号。请先在 Server 中查看任务状态，以免重复提交。
operation-error-wait-timeout = 等待 Server 返回结果超时。任务可能仍在运行，请先查看 Server 的任务列表。
operation-error-task-missing = Server 已找不到这项任务。请先检查输出目录，再决定是否重新翻译。
operation-error-task-pending = 任务还在运行，结果尚未返回。请在 Server 中查看进度。
operation-error-flash-server = 当前 Server 无法控制 deepseek-flash 的思考设置，翻译尚未提交。请使用支持该功能的 Server，再试一次。
operation-error-rpm-server = 当前服务器未声明支持按服务限制每分钟请求数（RPM），翻译尚未提交。请更新服务器和 Next 引擎，或在相关 LLM API 配置中清空 RPM。
operation-error-result-empty = Server 返回的「{ $fileName }」是空文件。请先检查其输出目录中的文件。
operation-error-result-invalid = Server 返回的「{ $fileName }」无法作为 PDF 导入。请先打开 Server 输出目录中的文件确认是否完整。

    原始错误：{ $detail }
operation-error-import-no-item = Zotero 未创建附件。
operation-error-import-file = Zotero 无法导入「{ $fileName }」。请检查条目所在文库的写入权限，或从 Server 输出目录手动添加。

    原始错误：{ $detail }
operation-error-detail-truncated = 点击「复制错误信息」可获取完整错误。

server-error-missing-address-title = 请先填写 PDF2zh Server 地址
server-error-missing-address-help = 打开 Zotero 设置 → PDF2zh，在「Python Server IP」中填写地址，例如 http://localhost:8890。
server-error-invalid-address-title = PDF2zh Server 地址格式有误
server-error-invalid-address-help = 请填写以 http:// 或 https:// 开头的 Server 地址，例如 http://localhost:8890。
server-error-unreachable-title = 无法连接 PDF2zh Server
server-error-unreachable-help = 本机部署请确认 Server 已启动。远程部署请核对地址和网络。然后在 PDF2zh 设置中点「测试连接」。
server-error-timeout-title = PDF2zh Server 响应超时
server-error-timeout-help = 请确认 Server 仍在运行。使用远程 Server 时，请同时检查网络。
server-error-unexpected-response-title = 未收到有效的 PDF2zh Server 响应
server-error-unexpected-response-help = 请核对「Python Server IP」是否指向 PDF2zh Server。地址正确时，请检查插件和 Server 版本是否配套。
server-error-access-denied-title = Server 拒绝访问
server-error-access-denied-help = 请检查 Server 或反向代理的访问权限。共享服务可联系管理员。
server-error-file-too-large-title = 上传的 PDF 超过大小限制
server-error-file-too-large-help = 请使用较小的 PDF，或请管理员调整 Server 或代理的上传上限。
server-error-file-missing-title = Server 上找不到结果文件
server-error-file-missing-help = 请检查 Server 输出目录中文件是否被移动或清理。找到文件后可手动导入 Zotero。
server-error-http-title = Server 请求失败（HTTP { $status }）
server-error-http-help = 请查看 Server 日志。使用共享服务时，可以把此提示提供给管理员。
server-error-phase-check = 文件尚未提交。
server-error-phase-submit = 无法确认任务是否已提交。请先查看 Server 任务列表，再决定是否重试。
server-error-phase-poll = 任务已提交，可能仍在运行。恢复连接后请先查看任务列表。
server-error-phase-download = 任务已返回结果。请先检查 Server 输出目录，再尝试导入。
server-error-phase-rejected = 本次上传被 Server 或代理拒绝。
server-error-details = 技术信息：{ $detail }

glossary-no-file = 未选择术语表
glossary-picker = 选择自定义术语表 CSV
glossary-error-format = 请选择非空的 CSV 术语表。
glossary-error-read = 无法读取术语表。请在插件设置中重新选择 UTF-8 编码的 CSV。
glossary-error-size = 术语表大小不能超过 1 MiB。
glossary-error-server = 当前 Server 不支持自定义术语表。请连接支持该功能的 Server，或清除已选术语表。
operation-error-wenyi-server = 这个 Server 不支持 Wenyi。请连接支持 Wenyi 的 Server，或在插件设置中切换翻译引擎。
glossary-template-saved = 模板已保存：{$path}，填好术语后回到插件设置上传即可。
glossary-template-failed = 模板保存失败：{$error}

custom-service-server-required = 当前 Server 无法使用这项自定义模型配置。请更新 Server，或切换到预设服务商。
custom-service-protocol-engine-required = 此 API 协议需要使用 PDF2zh_next 引擎。
custom-service-protocol-server-required = 请更新 Server 以使用所选的 API 协议。
failover-consent = 翻译失败时，文档内容可能会发给其他已激活的服务。服务器将收到所有候选服务的凭据，各服务可能单独计费。要启用自动切换吗？
failover-count = 可用服务（{ $count } 项）
failover-primary = 主服务
failover-current = 正在使用 { $current } · 第 { $round } 轮 · 已切换 { $switches } 次
failover-summary = 最后使用 { $current } · 共 { $round } 轮 · 切换 { $switches } 次
failover-waiting = 正在等待下一轮重试
failover-usage = { $service } · 请求 { $requests } 次 · 失败 { $failures } 次 · 消耗 { $tokens } 个 Token
failover-quota = 额度不足
failover-timeout = 请求超时
failover-network = 网络连接失败
failover-invalid_response = 响应无效
failover-unknown = 请求失败
failover-http-401 = HTTP 401 · 身份验证失败
failover-http-403 = HTTP 403 · 无访问权限
failover-http-429 = HTTP 429 · 请求频率超限
failover-http-502 = HTTP 502 · 上游服务异常
failover-http-503 = HTTP 503 · 服务不可用
operation-error-failover-exhausted = 所有候选服务均已失败。请检查密钥、额度和网络连接后重试。
failover-disabled = 未激活
failover-incomplete = 缺少模型、密钥或必要的服务地址
failover-incompatible = Next 自动切换暂不支持此服务或协议
failover-no-backup = 暂无可用的备用服务，本次仅使用主服务。
operation-error-failover-primary = 请在 LLM API 配置管理中激活兼容的服务并选为主服务，检查模型、密钥及服务地址，或关闭自动切换。
operation-error-failover-server = 当前服务器无法为所有候选服务和协议自动切换。请更新服务器和 Next 引擎，停用不兼容的备用服务，或关闭自动切换。
server-error-pool-local-title = 账号池需要本机回环地址
server-error-pool-local-help = 请填写启动窗口显示的地址，例如 http://127.0.0.1:8891。账号池不会自动同步端口。
server-error-pool-version-title = 账号池需要配套的 YK 服务端
server-error-pool-version-help = 请使用 YK 4.2.13 或更新版本，并同时更新插件与引擎。账号池不会自动同步端口。
server-error-pool-authorization-title = 无法取得本机账号池授权
server-error-pool-authorization-help = 请用同一系统用户运行 Zotero 和配套服务，确认账号池已启用，并核对启动窗口显示的端口。账号池不会自动同步端口。
operation-error-pool-library = 所选账号池未授权当前资料库。请检查资料库编号和账号池配置。
operation-error-pool-server = 账号池不可用。请检查本地服务的账号池配置、配套 Next 引擎和资料库授权。未提交论文。
operation-error-pool-ids = 请用逗号分隔账号池 ID，不要留空或重复。每个 ID 允许 1～64 位英文字母、数字、下划线或连字符。
operation-error-pool-split = 已选多个账号池。请勾选下方正文分流，或只保留一个池。
operation-error-pool-model = 所选账号池使用了不同的模型，请选择相同模型的池。
operation-error-pool-missing = 选中的账号池不在当前服务列表中。请检查输入框内的 ID。
operation-error-pool-permission = 所选池中有账号池未授权正文分流，请取消选择该池或检查服务端配置。
operation-error-pool-upgrade = 此服务不支持同时选择多个账号池，请启动新版开发服务或只选一个池。
operation-error-pool-catalog = 无法读取账号池，请检查本机服务地址及账号池配置。已保留原选择。
operation-pool-selected = 已选 { $count } 个池
operation-pool-detail = { $model } · { $count } 个账号
operation-pool-fixed = 仅固定账号
