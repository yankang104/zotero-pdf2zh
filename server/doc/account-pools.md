# Next 本机并行翻译和账号池

适用于 YK 4.2.12 的插件和配套服务端。账号池默认关闭，仅支持本机运行的 Next 和兼容 Chat Completions 的账号。**平时只翻一篇，把「并行任务」设为 1，就可以同时指定多个独立账号池处理这篇论文的正文。** 所有池共用本机服务地址 `http://127.0.0.1:8891`。清空池 ID 会恢复原来的单服务和主备设置。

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

3. **启动本机服务。** 等旧任务完成并退出旧服务，双击 `server/Start-Server-Windows.cmd`。修改配置后需退出并重启。默认端口是 `8891`，也可沿用自己的 `launcher-port.txt`。若该端口被其他程序占用，请先处理冲突。无需为各个账号池分别启动服务。

   按 `ZOTERO_POOL_KEY_A`、`ZOTERO_POOL_KEY_B` 等变量名提示输入密钥，输入时不回显。也可事先在启动终端中设置对应环境变量。服务只在内存中保留密钥，不修改父终端。非交互式启动必须预设变量。不要把真实密钥放在命令行参数、JSON、截图或聊天里。等窗口显示翻译环境已就绪，翻译期间保持窗口开启。

4. **连接插件。** 从 Zotero 的「工具 → 插件 → 从文件安装插件」选择同一版本的 `zotero-pdf-2-zh.xpi`。选 `pdf2zh_next`，服务地址填 `http://127.0.0.1:8891`。在「进阶设置 → LLM API 配置管理」点「读取账号池」，勾选所需的池，也可手填 `pool1, pool2, pool3`，支持中文逗号。勾选「允许所选池内的多个账号共同翻译一篇论文的正文」，再点「检查连接」。多选不会自动开启分流。切换服务地址会清除旧服务的列表，保留输入框里的选择，请重新读取并核对。

5. **验证单篇。** 选择已获授权的原文 PDF 发起翻译。打开[本机任务页](http://127.0.0.1:8891/)，查看「账号池」下的分组。开始时可能只有主账号有请求。正文阶段看各池的「正文」批数、在途请求和整篇峰值。结束后在「翻译历史」展开本篇，再核对 Zotero 条目和 PDF。连接检查确认本机服务能力，已读取的列表可提示模型和分流冲突，提交时服务端会再次校验全部池及资料库权限。

可在另一个 PowerShell 窗口查看服务能力。按以上方式启动，预期 `accountPool` 和 `multiAccountPool` 均为 `True`，`maxConcurrentJobs` 和 `layoutConcurrency` 均为 `1`。

```powershell
Invoke-RestMethod 'http://127.0.0.1:8891/health' | Select-Object accountPool, multiAccountPool, maxConcurrentJobs, layoutConcurrency
```

本机 `GET /api/account-pools` 仅返回池 ID、模型、成员数和分流许可。插件提交单池时沿用 `accountPool.id`。多池时使用下面的请求片段，`ids` 与 `id` 只能选其一。旧服务缺少 `multiAccountPool` 能力时，插件在读取 PDF 前停止多池任务。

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

- 顶层 `layoutConcurrency` 限制同时进行本地版面识别的论文数，支持 1 或 2，省略时为 1。设为 2 只影响多篇识别。本机四篇测试中双路识别更慢且占用更多内存，建议保持 1。单篇翻译与草排重叠无需改这个值。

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
- `baseUrl` 填兼容 Chat Completions 的 API 根地址，保留服务商要求的版本路径。服务端追加 `/chat/completions`，使用 Bearer 鉴权和非流式请求。远端要求 HTTPS，本机模拟接口可以使用回环 HTTP。请勿填网页地址、完整补全路径、用户名、查询参数或密钥。该模式不接受独立的术语引擎、其他协议或旧服务商参数。
- 每个池固定一个 `model`，多选时模型名必须完全相同。请确认所有成员确实提供相同模型版本，并允许处理正文、提示词和相关术语。仅模型名一致无法验证不同服务商的实际模型实现。多池使用所有已设置的 `maxOutputTokens` 中的最小值。分流只分配正文批次，探测、术语提取和单段补译仍使用该篇绑定的主账号。
- `concurrency` 是同时在途的请求数，范围为 1 至 256。组的值必填，账号省略则继承组上限。`rpm` 和 `tpm` 为可选正整数，按滚动 60 秒统计。启用 `tpm` 时须填写 `maxOutputTokens`，实际请求也会携带对应的 `max_tokens`，模型需要支持该参数。插件的 QPS 和工作线程数还会分别限制每篇的发送速度。
- 每次请求先按序列化请求体的 UTF-8 字节数加 `maxOutputTokens` 预留额度。服务返回 `usage.total_tokens` 后按报告值修正，缺少用量时保留预留。单次预留大于所有可用组的 TPM 时请求失败。预留是估算，可能导致额外等待，账单以服务商为准。

## 隔离和故障处理

**适用范围是可信的本机单用户桌面。** 资料库编号由插件提供，用于减少误发。本机其他进程仍可能访问任务接口、输出文件和服务设置。多人或不同保密级别使用时，请分开操作系统用户、服务实例和有访问限制的工作目录，避免共享本机服务或将它暴露到网络。

- **凭据与文件。** 服务端通过同一监听端口的 `/internal/pool/<任务编号>/v1` 和随机临时令牌识别每篇，任务结束后注销。每篇独立运行 Next，子进程只拿到本篇临时凭据。每篇有独立输入、配置、工作目录、译文缓存、报告和产物路径。完成或正常取消时清理临时目录。池模式不继承旧 `config.toml` 的自定义设置，插件明确下发的翻译和排版选项仍生效。译文、选择保存的术语表、日志和任务历史可能保留在磁盘。
- **网络。** 账号、批次和 PDF 都共用一个 HTTP 服务端口。Windows 上 Python 的 `asyncio` 可能通过短暂的本机连接唤醒事件循环，向模型发起的出站请求也会使用系统分配的源端口。无需额外配置服务端口。
- **并行与取消。** 同组内有多篇等待时，优先服务最久未获额度且当前能发送请求的论文。取消只停止对应任务和待发请求，已发请求仍可能计费。任务详情 `poolUsage.accounts` 记录各账号的请求次数和收尾时已经收到的 token 数，迟到的返回值可能未计入记录。
- **限流与失败。** 收到 429 时只冷却对应组，遵守 `Retry-After`。所有可用组都需等待超过 60 秒时，网关直接返回限流信息。401 或 403 停用对应账号，402 或明确的余额耗尽信息暂停整个组。默认绑定模式不会把同一篇自动改发到其他账号。检查凭据、余额和真实剩余额度后再重启。重启会重置本机内存中的窗口、冷却和停用状态。
- **多池正文重分配。** 当服务明确拒绝正文请求时，网关可将该批次转给所选池内其他符合条件的账号。鉴权失败跳过当前账号，限流或余额不足跳过整个额度组。每批在一次网关处理期间最多尝试每个可用账号一次，每次尝试均计入额度。没有合适账号时返回错误。网关不因超时、普通参数错误或未知错误额外转发。Next 原有重试仍可能生效。主账号不可用时，固定使用它的步骤可能失败。
- **回退。** 等在途任务结束，清空插件中的池 ID，即可继续使用原服务或主备设置。若希望彻底停用账号池，停止服务，将 `config/account_pools.json` 改名备份，再重新启动。保留旧版服务目录和译文，便于回退。

## English quick start

Use the matching YK 4.2.12 plugin and Server. Copy `config/account_pools.multi.json.example` (three pools) or `config/account_pools.six-pools.json.example` (six pools) to `config/account_pools.json`. Set authorized API base URLs, library IDs, a common model and actual quota limits. Keep shared billing limits in one group. Enable `allowBatchSplit` in each selected pool. Start `Start-Server-Windows.cmd` and enter keys at the hidden prompts, or set the indicated environment variables before starting. Install `zotero-pdf-2-zh.xpi`, choose Next and use the displayed loopback URL (default `http://127.0.0.1:8891`). Load and select pools in the advanced API settings. Allow body splitting and check the connection. All selected accounts may receive document content and incur charges. Probes, terminology and individual repairs stay on the primary account. See Tasks and Translation History for per-pool counts and peak concurrency. Parallel Jobs controls PDF count (1–8). Keep it and `layoutConcurrency` at 1 for one PDF. Use only on a trusted single-user desktop. Clear the pool IDs to return to your usual service.
