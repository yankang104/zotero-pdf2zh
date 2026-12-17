# Next 本机并行翻译和账号池

账号池默认关闭，仅支持本机运行的 Next 和兼容 Chat Completions 的账号。**只翻一篇时，把「并行任务」设为 1，仍可用多个池并行翻译正文。** 清空插件中的池 ID 即可恢复普通服务和主备设置。

> **适用版本为 YK 4.2.13。** 请同时升级插件和服务端。启动器会安装配套的 Next 和 BabelDOC。4.2.12 使用旧的本机认证协议，混装会导致账号池无法连接。[查看 4.2.12 配置指南](https://github.com/yankang104/zotero-pdf2zh/blob/v4.2.12/server/doc/account-pools.md)

文中 `server/` 指实际启动的服务端目录。解压版使用解压出的 `server/`，源码版使用仓库中的 `server/`。同一台电脑有多份服务时，只编辑正在使用的那份 `server/config/account_pools.json`。

## 单篇怎么并行

| 你要做的事 | 设置 | 实际行为 |
| --- | --- | --- |
| 一篇用一个账号 | 填池 ID，取消勾选正文分流 | 服务端选一个主账号。正文可以同时发送多批，受该账号和额度组的并发上限约束。 |
| 一篇用两个或更多账号 | 池里列出这些账号，设 `allowBatchSplit` 为 `true`，重启服务，再勾选插件的正文分流 | 连接探测、自动术语提取、单段补译留在主账号。正文按批轮转给当前有余量的账号。每个账号都可能收到正文和上下文并产生费用。 |
| 一篇指定多个池 | 在「进阶设置 → LLM API 配置管理」点击「读取账号池」，勾选需要的池并开启正文分流 | 仅所选池参与。按同一模型、资料库权限和分流许可逐池校验，合并去重后的账号按可用额度轮转。任一池不符合条件，整项请求都会被拒绝。 |
| 偶尔批量翻译 | 提交前在服务端网页「翻译任务 → 并行任务」选 1～8 | 只改变同时处理的 PDF 数。多选时完成一篇再补一篇。单选一篇只会启动一个 PDF 任务。 |

一篇 PDF 只建立一个任务。引擎在本机解析版面，按段落组织正文批次，使用同一模型和本篇术语信息发出请求。返回的译文按批次里的段落标识匹配，再写回对应页面和段落。先返回的段落可先交给后台线程草排。其他批次继续翻译，最后统一定稿并生成所选的 PDF。即使只开一个账号，也能一边翻译一边草排。

**三个池、六个账号的例子。** `pool1` 包含 A、B，`pool2` 包含 C、D，`pool3` 包含 E、F。只选 `pool1, pool3` 时，C、D 不接收这篇论文。三个池全选，每账号允许 1 路、合计允许 6 路时，将「最大并发数」设为 6，正文有足够批次就能六路并行。服务按可用账号分发，不保证每池平均分配。每次翻译会使用提交时的设置，变更选择只影响后续提交。若有五六个独立池，分别在 `pools` 下声明后按同样方式勾选。

**建议先按实际额度决定并发。** 例如 A、B 各允许 4 个请求，两者共享的组允许 8 个，可在插件「请求与进度」把「最大并发数」设为 8，「最大 QPS」按服务许可设置。QPS 限制每秒发起的请求数，最大并发数限制同时工作的线程数。若两账号合计只允许 4 个在途请求，组上限要填 4。提高篇数或添加账号都不会增加共享额度。模板中的数值仅用于说明。

## 首次启用

1. **确认资料库编号。** 在 Zotero 中选中目标资料库的一条文献，打开「工具 → 开发者 → 运行 JavaScript」，执行下方只读表达式。将返回的整数填入 `libraryIds`。不同 Zotero 配置文件的编号可能不同。

   ```js
   Zotero.getActiveZoteroPane().getSelectedItems()[0].libraryID
   ```

2. **配置账号。** 在解压后的 `server/config` 中，将[六池六账号模板](../config/account_pools.six-pools.json.example)、[三池六账号模板](../config/account_pools.multi.json.example)或[单池模板](../config/account_pools.json.example)复制为 `account_pools.json`。已有配置时只需编辑原文件，保留原账号和额度组。替换所有示例服务地址、模型名、资料库编号和限额，删除不用的账号及其引用。多池模板默认六个账号共用一组额度，每账号 1 路，合计 6 路。仅在服务商确认额度独立时分设额度组。多池模板已将各池 `allowBatchSplit` 设为 `true`，单池模板默认关闭。保留 `layoutConcurrency` 为 `1`。`apiKeyEnv` 填变量名，启动时再输入密钥。修改文件后需重启服务。

3. **启动本机服务。** 等旧任务完成并退出旧服务，双击 `server/Start-Server-Windows.cmd`。修改配置后需退出并重启。默认端口是 `8891`，也可沿用自己的 `launcher-port.txt`。未指定端口时可自动换到空闲端口，显式指定端口仍须确保可用。账号池模式下插件不会自动同步端口，请按启动窗口显示的实际地址填写。无需为各个账号池分别启动服务。

   按 `ZOTERO_POOL_KEY_A`、`ZOTERO_POOL_KEY_B` 等变量名提示输入密钥，输入时不回显。也可事先在启动终端中设置对应环境变量。服务只在内存中保留密钥，不修改父终端。非交互式启动必须预设变量。不要把真实密钥放在命令行参数、JSON、截图或聊天里。等窗口显示翻译环境已就绪，翻译期间保持窗口开启。

4. **连接插件。** 从 Zotero 的「工具 → 插件 → 从文件安装插件」选择同一版本的 `zotero-pdf-2-zh.xpi`。选 `pdf2zh_next`，服务地址填 `http://127.0.0.1:8891`。在「进阶设置 → LLM API 配置管理」点「读取账号池」，勾选所需的池，也可手填 `pool1, pool2, pool3`，支持中文逗号。勾选「允许所选池内的多个账号共同翻译一篇论文的正文」，再点「检查连接」。多选不会自动开启分流。切换服务地址会清除旧服务的列表，保留输入框里的选择，请重新读取并核对。

5. **验证单篇。** 选择已获授权的原文 PDF 发起翻译。打开[本机任务页](http://127.0.0.1:8891/)，查看「账号池」下的分组。开始时可能只有主账号有请求。正文阶段看各池的「正文」批数、在途请求和整篇峰值。结束后在「翻译历史」展开本篇，再核对 Zotero 条目和 PDF。检查连接时会核对当前可识别的资料库，批量提交时会在读取 PDF 内容前逐一核对所有附件的资料库、所选池、模型和分流权限。服务端收到请求后再次校验。

## 连接检查与本机授权

`/health` 只提供通用状态、版本、并行篇数等信息。请在插件中点击「读取账号池」和「检查连接」。若提示授权失败，请检查服务端是否成功加载配置、端口是否一致、两端是否由同一系统用户运行。

每次启动启用账号池的服务时，都会生成新的随机令牌，并原子写入当前用户主目录的 `.zotero-pdf2zh/pool-<端口>.token`。正常退出会清理本次令牌。插件只在访问本机账号池目录和提交池任务时，通过 `Authorization` 请求头发送该令牌。目录和提交拒绝 `Origin: null`，仅接受回环来源且 Origin 缺省或为 `chrome://zotero` 的已授权请求。不要分享令牌文件或把它写入偏好、请求正文或日志。能读取该用户文件的其他进程也能使用令牌。

以下 PowerShell 命令可在同一用户下核对能力。把端口改成启动窗口显示的值。命令只输出能力和池目录，不打印令牌。

```powershell
$port = 8891
$uri = "http://127.0.0.1:$port/api/account-pools"
$tokenPath = Join-Path $HOME ".zotero-pdf2zh/pool-$port.token"
$catalog = Invoke-RestMethod -Uri $uri -MaximumRedirection 0 -Headers @{
    Authorization = 'Bearer ' + (Get-Content -LiteralPath $tokenPath -Raw).Trim()
}
$catalog | Select-Object accountPool, multiAccountPool, layoutConcurrency
$catalog.pools | Select-Object id, model, memberCount, allowBatchSplit, libraryIds
```

配套引擎就绪后，`accountPool`、`multiAccountPool` 应为 `True`。目录不返回账号密钥或上游地址。单池请求使用 `accountPool.id`，多池请求使用 `ids`，两者只能选其一。下面是多池请求片段。

```json
{
  "accountPool": {
    "ids": ["pool1", "pool2", "pool3"],
    "libraryId": 1,
    "splitBatches": true
  }
}
```

## 怎么看进度，怎么调整篇数

- 任务页每秒更新。每个账号的「请求」包含正文、探测和术语等请求，「正文」仅统计该账号已获准发送的正文批次，可能包含重试。两项都按请求计数，和 PDF 页数、段落数不同。每个账号仅在首次获得额度后出现。
- 同一账号出现在多个池时只参与一次。按输入框顺序，第一个引用它的池统计其请求和 token，后面的池标注共享。比如先选 A、B 所在池，再选 B、C 所在池，两个池的小计分别包含 A、B 和 C。共享限额只计算一次。`poolUsage.pools` 保存分组，`reassignments` 记录正文转给其他账号的次数。
- 「当前并发」为这一篇已取得额度、尚未结束的请求数，「峰值」为运行以来的最高值。短请求可能在两次刷新之间完成，峰值仍会保留。任务接口 `/api/tasks/<任务编号>` 的 `task.poolUsage` 提供同样的统计。旧历史没有采集过的字段不会补算。
- 「并行任务」在网页调整后立即用于服务端队列，并保存至 `config/server_prefs.json`。调小上限不会中断已运行的任务。插件在每批提交前读取一次篇数，提高上限后请在下一批观察效果。未配置账号池时插件按一篇提交。
- 启动器沿用任务页保存的篇数，首次默认为 1。一次需要翻译四篇时，可在任务页把「并行任务」改为 4，然后在 Zotero 里提交这四篇。

- 顶层 `layoutConcurrency` 只限制账号池任务同时进行本地版面推理的论文数，支持 1 或 2，省略时为 1。设为 2 只影响多篇识别。本机四篇测试中双路识别更慢且占用更多内存，建议保持 1。单篇翻译与草排重叠无需改这个值。池任务共用 `translated/.task-state/layout.lock`，第二个槽使用 `.1` 后缀。池任务每篇复用一次加载的模型，加载时不占推理槽。普通 Next 任务仍可使用版面缓存和预热，不占池的推理槽。混合运行时总推理并发可能超过池上限，CPU 和内存峰值也可能上升。下载接口只提供 PDF 和 `.glossary.csv`。

## 按实际额度选择配置

| 情况 | 如何填写 |
| --- | --- |
| 只有 A 一个账号 | 删除 `accounts.B`，把 `pools.lab.accounts` 改为 `["A"]`。各篇共用 A 的并发上限和所在组的预算。 |
| A、B 共用额度，或尚未确认 | 两个 `quotaGroupId` 都用 `shared`。模板中每账号最多 4 个请求在途，两者合计最多 8 个，每分钟合计 60 次请求、120000 token。这些仅为示例值。 |
| 服务商确认两组额度独立 | 在 `quotaGroups` 定义两个不同的组，分别填写各自的 `concurrency`、`rpm` 和 `tpm`，再把 A、B 分别指向对应组。账号自身的并发上限仍然生效。 |
| 资料库的文献权限不同 | 建立不同的池，分别列出允许的 `libraryIds` 和账号。若指定资料库只能发给 A，应只给它配置 A。填写池 ID 后，每一篇都有可能分到该池的任一健康成员。 |
| 一篇长文允许多账号处理 | 将该池 `allowBatchSplit` 设为 `true`，重启服务，再勾选插件的正文分流。关闭任一端的授权都不会自动放宽规则。若插件申请分流而服务端未授权，服务端会拒绝任务。 |

只使用本人或所在组织授权的 API 和额度。同一个凭据只定义一次，多个池可引用相同账号 ID。服务商按项目、组织或其他范围共享限额时，应让相应账号指向同一额度组。同一额度组的统计覆盖本服务进程里所有引用它的池。其他服务实例和直接调用该接口的程序有各自的计数，需要预留它们的用量。

## 配置字段和限制

- 账号 ID、池 ID、额度组 ID 允许 1 至 64 个英文字母、数字、下划线或连字符。池 ID 可能出现在任务历史和附件标题中，请勿用敏感信息命名。密钥变量使用 `ZOTERO_POOL_KEY_` 前缀，后缀只用大写英文字母、数字和下划线。
- `baseUrl` 填兼容 Chat Completions 的 API 根地址，保留服务商要求的版本路径。服务端追加 `/chat/completions`，使用 Bearer 鉴权和非流式请求。远端要求 HTTPS，本机模拟接口可以使用回环 HTTP。路径须为可打印的 ASCII，非 ASCII 字符应先按 URL 规则编码。请勿填网页地址、完整补全路径、用户名、查询参数或密钥。该模式不接受独立的术语引擎、其他协议或旧服务商参数。
- 每个池固定一个 `model`，多选时模型名必须完全相同。请确认所有成员确实提供相同模型版本，并允许处理正文、提示词和相关术语。仅模型名一致无法验证不同服务商的实际模型实现。多池使用所有已设置的 `maxOutputTokens` 中的最小值。分流只分配正文批次，探测、术语提取和单段补译仍使用该篇绑定的主账号。
- `concurrency` 是同时在途的请求数，范围为 1 至 256。组的值必填，账号省略则继承组上限。`rpm` 和 `tpm` 为可选正整数，按滚动 60 秒统计。启用 `tpm` 时须填写 `maxOutputTokens`，实际请求也会携带对应的 `max_tokens`，模型需要支持该参数。插件的 QPS 和工作线程数还会分别限制每篇的发送速度。
- 每次请求先按序列化请求体的 UTF-8 字节数加 `maxOutputTokens` 预留额度。服务返回 `usage.total_tokens` 后按报告值修正，缺少用量时保留预留。单次预留大于所有可用组的 TPM 时请求失败。预留是估算，可能导致额外等待，账单以服务商为准。

## 隔离和故障处理

**适用范围是可信的本机单用户桌面。** 资料库编号由插件提供，用于减少误发。本机其他进程仍可能访问任务接口、输出文件和服务设置。多人或不同保密级别使用时，请分开操作系统用户、服务实例和有访问限制的工作目录，避免共享本机服务或将它暴露到网络。

- **凭据与文件。** 服务端通过同一监听端口的 `/internal/pool/<任务编号>/v1` 和随机临时令牌识别每篇，任务结束后注销。每篇独立运行 Next，子进程只拿到本篇临时凭据。每篇有独立输入、配置、工作目录、译文缓存、报告和产物路径。完成或正常取消时清理临时目录。池模式不继承旧 `config.toml` 的自定义设置，其中的自定义字体、缓存等设置不会继承，会在任务警告中明确说明。插件明确下发的翻译和排版选项仍生效。译文、选择保存的术语表、日志和任务历史可能保留在磁盘。
- **任务隔离。** 服务端用 `--pool-task-id` 传入任务编号。Next 校验绝对配置路径、临时目录和回环回调地址中的任务编号。旧 `ZOTERO_PDF2ZH_JOB_DIR` 不会开启池模式。池进程按白名单继承环境，移除厂商密钥和代理变量，对回环地址设置 `NO_PROXY`。本地模型客户端忽略环境代理，普通任务仍沿用其原有代理配置。
- **网络。** 账号、批次和 PDF 都共用一个 HTTP 服务端口。Windows 上 Python 的 `asyncio` 可能通过短暂的本机连接唤醒事件循环，向模型发起的出站请求也会使用系统分配的源端口。无需额外配置服务端口。
- **并行与取消。** 同组内有多篇等待时，优先服务最久未获额度且当前能发送请求的论文。取消只停止对应任务和待发请求，已发请求仍可能计费。任务详情 `poolUsage.accounts` 记录各账号的请求次数和收尾时已经收到的 token 数，迟到的返回值可能未计入记录。
- **排队和取消。** 可恢复的异步翻译遇到 `429 JobQueueFull` 时，插件按 `Retry-After` 重试，缺失时逐步退避。首次上传与排队重试共用 10 分钟预算。断线后最多另留 30 秒核对提交结果，同一请求编号重放会返回原任务和取消能力。任务受理后的翻译时长另计。Next 通过子进程和取消管道执行，连续 30 分钟无进展时终止等待。多篇同时断线时，每批只自动弹一次连接错误，可逐篇查看详情。
- **账号池排队超时。** 单个模型请求从到达网关起，首次分配账号和跨池重分配共用最多 60 秒。引擎传入更短的读取超时时，网关会缩短等待，并为回传错误预留读取时长的 10%（最多 1 秒）。到期后，网关移除待发请求，返回 `503 queue_timeout`、`Retry-After: 2` 和 `x-should-retry: false`。Next 不会自动重试这次排队。这样可以避免账号繁忙时一直等待或重复提交。请稍后重试，或减少同时翻译的论文数量。这个上限只管分配账号，整篇翻译可以超过 60 秒。已发给服务商的请求仍可能计费。
- **限流与恢复。** 普通 429 只冷却对应组，优先读取 `retry-after-ms`，再读取 `Retry-After`。所有可用组均需等超过 60 秒时，网关返回限流信息。优先选择剩余冷却最短的账号。401 或有明确凭据错误码的 403 暂停该账号，普通权限 403 不停用账号。402 或结构化额度耗尽错误暂停整个组。仅在错误消息里出现余额相关文字不会触发停用。
- **恢复探测。** 暂停 5 分钟后，有请求时只放行一次探测。成功后恢复正常并发。再次明确鉴权失败或额度耗尽时，只对相应账号或组重新暂停 5 分钟。探测遇到普通 429 时遵守服务商的限流时间，遇到网络异常、5xx 或无效响应时依次等待 5、10、20、40、60 秒，之后每次最多等待 60 秒。等待结束后仍只放行一次探测。
- **分流和重分配。** 单池开启分流后，多个成员可轮流处理不同批次。某一批被拒绝时，单池网关不会把该批转给另一账号。只有同时选择多个池，正文批次遇到明确的 401、403、限流或欠费时，才可在已授权范围内重分配。鉴权或权限拒绝跳过当前账号，限流或余额不足跳过整个额度组。每批在一次网关处理期间最多尝试每个可用账号一次，每次均计入额度。短暂冷却可等待，无可用候选时返回错误。网关不会因超时、普通参数错误或未知错误额外转发。Next 原有重试仍可能生效。探测、术语、单段补译始终绑定主账号，主账号不可用时这些步骤可能失败。
- **回退。** 等在途任务结束，清空插件中的池 ID，即可继续使用原服务或主备设置。若希望彻底停用账号池，停止服务，将 `config/account_pools.json` 改名备份，再重新启动。保留旧版服务目录和译文，便于回退。

## 服务端传给 Next 的环境变量

以下变量由服务端按任务设置，无需手动配置。

| 变量 | 用途 |
| --- | --- |
| `ZOTERO_PDF2ZH_LAYOUT_STATE` | 版面状态目录，普通任务与池任务均可使用。 |
| `ZOTERO_PDF2ZH_LAYOUT_CACHE` | 资料库编号与原文摘要组成的缓存标识。跳过缓存时不传。 |
| `ZOTERO_PDF2ZH_LAYOUT_LOCK` | 池任务的版面推理锁文件路径。 |
| `ZOTERO_PDF2ZH_LAYOUT_SLOTS` | 池任务可同时推理的论文数，只取 `1` 或 `2`。 |

## English quick start

Use a matching plugin, Server, Next and BabelDOC. Version 4.2.13 requires a per-user token and an authenticated pool catalog. The 4.2.12 packages use the original protocol. Copy `config/account_pools.multi.json.example` (three pools) or `config/account_pools.six-pools.json.example` (six pools) to `config/account_pools.json`. Set authorized API base URLs, library IDs, a common model and actual quota limits. Keep shared billing limits in one group. Enable `allowBatchSplit` in each selected pool. Start `Start-Server-Windows.cmd` and enter keys at the hidden prompts, or set the indicated environment variables before starting. Install `zotero-pdf-2-zh.xpi`, choose Next and use the displayed loopback URL (default `http://127.0.0.1:8891`). Load and select pools in the advanced API settings. Allow body splitting and check the connection. All selected accounts may receive document content and incur charges. Probes, terminology and individual repairs stay on the primary account. See Tasks and Translation History for per-pool counts and peak concurrency. Parallel Jobs controls PDF count (1–8). Keep it and `layoutConcurrency` at 1 for one PDF. Only multi-pool jobs can reassign a refused body batch. Use only on a trusted single-user desktop. Clear the pool IDs to return to your usual service.

Each model request can wait up to 60 seconds for an account across all selected pools. A shorter read timeout reduces that wait. A `503 queue_timeout` response includes `x-should-retry: false`. Next stops waiting without automatically retrying. Try again later or translate fewer papers at once.
