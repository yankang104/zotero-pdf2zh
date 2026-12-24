# 用多个账号翻译一篇长文或同时翻译多篇

**只有一个常用模型，想先翻一篇？** 在 Zotero 里选择翻译服务，把「本地 API 账号池 ID」留空即可。普通模式也可以多选 PDF，插件会逐篇提交。只有需要一起调度多个账号、限制共享额度或同时处理多篇时，才需要配置下面的账号池。

账号池把允许处理同一类文献的账号放在一起。比如两把密钥都能调用同一模型，可以让它们轮流翻译一篇论文的不同段落。**每个参与账号都可能收到正文和上下文，并分别计费。** 请只使用本人或组织授权的账号，并确认文献允许发送给所有入选账号。

适用于 YK 4.2.20、本机 PDF2zh 2.x（Next）和兼容 Chat Completions 的接口。请用同一系统用户运行 Zotero 和服务端。4.2.12 使用旧授权方式，升级时请同时更新 XPI 和服务端。[旧版指南](https://github.com/yankang104/zotero-pdf2zh/blob/v4.2.12/server/doc/account-pools.md) · [English quick start](#english-quick-start)

## 先选一种用法

| 你要做什么 | 网页监控里的「并行任务」 | 插件里怎么选 |
| --- | --- | --- |
| 一篇论文用一个账号 | `1` | 选一个池，关闭正文分流。服务端从池里选一个主账号。 |
| 两个账号一起翻一篇 | `1` | 选一个包含两个账号的池，服务端允许分流，插件也勾选正文分流。 |
| 一篇长文用多个池 | `1` | 勾选多个池并开启正文分流。各池须允许分流、使用同一模型并授权当前资料库。 |
| 四篇论文每次翻两篇 | 提交前设为 `2` | 可只选一个池，关闭分流，回到 Zotero 多选四篇提交。想让每篇再分给多个账号时才开启分流。 |

如果希望主服务失败时才换用另一种模型，清空池 ID，在「LLM API 配置管理」里使用「翻译失败时自动切换服务」。选择账号池后，普通服务和主备设置会被忽略。

## 首次启用

以下用两个账号 A 和 B 分担一篇论文。`server/` 指你正在使用的那份解压目录。整个过程只需启动一个服务。

### 1. 确认哪些文献可以交给这两个账号

在目标 Zotero 资料库中选中一条文献，打开 **工具 → 开发者 → 运行 JavaScript**，运行下面的只读表达式。记下返回的整数，稍后填到 `libraryIds`。不同资料库的编号可能不同。

```js
Zotero.getActiveZoteroPane().getSelectedItems()[0].libraryID
```

### 2. 选一个模板，保存为 `account_pools.json`

打开 `server/config`，复制一份模板，改名为 `account_pools.json`。已有配置时先备份，再编辑原文件。升级时把旧服务的这份配置复制到新服务的 `config` 目录，核对资料库和额度。不要把示例文件直接当成自己的有效账号。

| 需要的组合 | 复制哪个文件 | 示例中的池 ID |
| --- | --- | --- |
| 两个账号放在一个池里 | [account_pools.json.example](../config/account_pools.json.example) | `lab` |
| 六个账号，每两个一组 | [account_pools.multi.json.example](../config/account_pools.multi.json.example) | `pool1`、`pool2`、`pool3` |
| 六个账号，分别选择 | [account_pools.six-pools.json.example](../config/account_pools.six-pools.json.example) | `pool1` 到 `pool6` |

选第一份模板时，按下面的顺序修改。

| 要改的地方 | 填什么 |
| --- | --- |
| `accounts` 中 A、B 的 `baseUrl` | 各自的 API 根地址，保留服务商要求的版本路径。不要填网页地址或末尾的 `/chat/completions`。 |
| A、B 的 `apiKeyEnv` | 保留 `ZOTERO_POOL_KEY_A` 和 `ZOTERO_POOL_KEY_B` 这样的变量名。**真实密钥在启动时输入，请勿写进 JSON。** |
| `pools.lab.libraryIds` | 填上一步的资料库编号。例如返回 `3`，就填 `[3]`。 |
| `pools.lab.model` | 两个账号都能调用的同一模型 ID。 |
| `pools.lab.allowBatchSplit` | 本例要分担正文，把单池模板中的 `false` 改为 `true`。多池模板已开启。 |
| 每个账号和 `quotaGroups` 的额度 | 按实际授权填写。若 A、B 各允许 1 个请求，合计允许同时 2 个，各账号的 `concurrency` 填 `1`，共享组填 `2`。核对 `rpm`、`tpm` 和 `maxOutputTokens`，模板数值只作示例。 |

不确定两个账号的额度是否独立时，保留同一个额度组。`layoutConcurrency` 先保持 `1`。只启用部分账号时，记得一起移除不用的账号定义和池内引用。[更多额度示例](#按实际额度选择配置)

### 3. 重启服务并输入密钥

等在途任务结束，退出旧服务，再双击 `server/Start-Server-Windows.cmd`。按窗口提示分别输入 A、B 的密钥，输入时不会显示字符。也可在启动终端预先设置对应的环境变量，非交互式启动需提前设置。修改配置后需要重新启动服务。

等窗口显示 **翻译环境已就绪**，记下它显示的完整地址。默认端口为 `8891`，被占用时可能改变。若自己用 `launcher-port.txt` 指定了端口，请确保该端口空闲。

### 4. 在 Zotero 选池

1. 打开 **设置 → PDF2zh**，选择 **PDF2zh 2.x**。在「服务连接」填入**本次启动窗口显示的地址**。账号池模式不会自动换端口。
2. 展开 **进阶设置 → LLM API 配置管理**，点 **读取账号池**。本例只勾选 `lab`。也可手填池 ID，用中文或英文逗号分隔多个 ID。
3. 勾选 **允许所选池内的多个账号共同翻译一篇论文的正文**。多选不会自动勾选此项。回到「服务连接」点 **检查连接**。更换服务地址后，请重新读取并核对所选池。
4. 在 **请求与进度** 中把「最大并发数」设为本例允许的 `2`，按实际额度设置「最大 QPS」。在 **打开网页监控 → 翻译任务** 里保持「并行任务」为 `1`。

### 5. 确认两个账号都在工作

从 Zotero 右键一份获准外发、有足够正文的 PDF 试译。打开网页监控，在任务的「账号池」中看 A 和 B 各自的**正文批数**。两边都大于 0，说明这篇确实分给了两个账号。只看到一个账号时，先看是否还在探测或提取术语，再核对分流开关、额度和正文批数。短文可能只有一批。

完成后在「翻译历史」核对请求统计，并打开 Zotero 原条目下的译文。要恢复普通翻译，清空插件里的池 ID。彻底停用账号池时，等任务结束，退出服务，将 `config/account_pools.json` 改名备份，再启动。

## 多个池怎样分担同一篇？

以三池模板为例，`pool1` 有 A、B，`pool2` 有 C、D，`pool3` 有 E、F。只选 `pool1, pool3` 时，C、D 不会收到这篇正文。三个池都选时，如果每个账号允许同时 1 个请求、共享组允许 6 个，「最大并发数」可以设为 `6`。实际并发还取决于正文批数和可用额度。

每篇仍是一个 PDF 任务。探测、自动术语提取和单段补译由主账号完成。正文按批分给有余量的账号，译文按段落编号回到原位置。各池的批数可能不同。更换选择只影响之后提交的任务。

**提示「账号池排队超时」时**，请稍后重试或减少同时翻译的论文数量。单次模型请求最多等 60 秒分配账号，读取超时更短时会提前结束。整篇可以翻译更久。[查看限流和恢复规则](#隔离和故障处理)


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

For one ordinary translation, leave **Local API pool IDs** empty. To have two authorized accounts share one paper, use the matching 4.2.20 plugin and local Server under the same system user on a trusted desktop. Version 4.2.12 used a different authorization method. Each account may receive document text and incur charges.

1. Select a paper in the intended Zotero library. In **Tools → Developer → Run JavaScript**, run `Zotero.getActiveZoteroPane().getSelectedItems()[0].libraryID` and note the number.
2. Copy [account_pools.json.example](../config/account_pools.json.example) to `server/config/account_pools.json`. Set the two API roots, the `lab` pool’s `libraryIds` and the model ID both accounts can use. Change `allowBatchSplit` to `true`. Keep key variable names in the file and supply the actual keys at launch.
3. Enter the real account and shared quota limits. If each account allows one request at a time and the shared group allows two, set account `concurrency` to `1` and group `concurrency` to `2`. Keep `layoutConcurrency` at `1` for a single PDF.
4. Restart the Server. On Windows, double-click `Start-Server-Windows.cmd`. Enter the keys at the hidden prompts or set the named environment variables before launch. In Zotero, choose **PDF2zh 2.x**. Enter the exact local address printed by the launcher under **Connection**.
5. In **Advanced → LLM API configuration**, click **Load pools**, select `lab` and allow body splitting. Click **Check Connection**. For the example above, set **Max workers** to `2` and keep **Web Monitor → Tasks → Parallel Jobs** at `1`.
6. Translate a paper with several body batches. Check the account counts in Tasks or History. A positive body batch count for both A and B confirms they shared the paper. Probes, terminology and individual repairs stay on the primary account. Clear the pool IDs to return to your usual service.

For more pools, use the [three-pool](../config/account_pools.multi.json.example) or [six-pool](../config/account_pools.six-pools.json.example) template. Selected pools need the same model, access to the current library and body splitting enabled. Only multi-pool jobs can reassign a refused body batch. **Parallel Jobs** controls how many PDFs run at once, from 1 to 8.

Each model request can wait up to 60 seconds for an account across all selected pools. A shorter read timeout reduces that wait. A `503 queue_timeout` response includes `x-should-retry: false`. Next stops waiting without automatically retrying. Try again later or translate fewer papers at once.
