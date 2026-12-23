# Harness 统计设计

本文解释 Harness 统计的采集、重放和归档。页面与指标定义见[统计页规范](../frontend/front-统计页规范.md)，使用统计的请求口径见[数据存储结构与职责](../core-data-storage-design.md)第 15 节。

## 1. 为什么做

自进化要修改 Harness，修改要有依据。比如要删掉 todo 工具，依据应该是“它的定义每次请求都占 770 token，30 天只被调用 30 次”，而不是感觉。人优化 Harness 也一样。

使用统计回答资源花在哪。Harness 统计把工具、插件、上下文来源、Skill、渐进式披露和压缩的开销与实际使用放在一起，供改版前后对比。

使用者分两类，共用同一层数据：

- **人**在设置的「活动 → Harness 统计」里查看卡片。
- **Agent** 在加载 `actspace.stats-query` 后可用只读工具 `harness_stats`。`kind` 选卡片组，`filter` 必填 `range` 和 `sessionKind`，可按模式、模型、版本、`agentId` 筛选，`main` 指底座。`compare` 可传 `from / to`。返回 `sync.phase = syncing` 时，历史还在补齐，稍后重查。完整入参见 `packages/stats/stats-read-model/src/tools.ts`。

## 2. 已确认的决策

| # | 决策 | 原因 |
|---|---|---|
| D1 | 面板和 Agent 查询共用一层数据 | 人和 Agent 看到同一个事实 |
| D2 | 会话事件以 `journal.jsonl` 为准，运行时计数与归档另存（D8、D15） | SQLite 可从这些来源重建 |
| D3 | 核心视角是“成本 vs 使用”：可用次数、调用次数、占用 token 一起看 | 只看调用次数不足以判断删不删 |
| D4 | Agent 工具仅在 Agent 模式提供，只查数据 | 卸载工具不关闭读取服务 |
| D5 | 会话指标按时间、会话类型、模式、模型、版本和 Agent 筛选 | 工作区是目录元数据，工具没有工作区筛选项 |
| D6 | 所有数据带 Harness 版本，支持两个版本对比 | 自进化改完要能验证效果 |
| D7 | 设置「活动」分组新增「Harness 统计」页，视觉方向 A（与「使用统计」同构） | 已选定 |
| D8 | 会话日志里没有的运行时数据，另存到 `<dataRoot>/harness/stats/YYYY-MM.jsonl`（方案 C），不写进会话日志，也不直接写 SQLite | 会话日志只放会话事实；原始文件保证新指标能补算历史 |
| D9 | 会话删除后保留可归档的汇总和明细 | 统计仍含路径、工具、服务标识等元数据，详见 §4.1 |
| D10 | 服务调用按插件、服务和方法汇总次数、耗时与报错 | 控制采集成本，运行时数据只按时间和版本筛选 |
| D11 | 与使用统计共用 Worker 增量重放，按卡片查询和缓存 | 避免每个指标重读日志 |
| D12 | 首次补历史时显示部分结果和进度，增量刷新见 §5 | 区分未同步与确实无数据 |
| D13 | Runtime 启动时创建 `@actspace/harness-stats` 采集器，挂载层提供观察口 | 采集器的寿命独立于被替换的 Harness 插件 |
| D14 | 「压缩拿掉的工具输出」与「查睡眠索引 / 索引转化」从现有日志算出 | 保留这两项 |
| D15 | 会话从目录移除时把已投影的可归档行写入归档文件 | 重建时已删除会话的原始日志可能已不可用 |

## 3. 数据从哪来

### 3.1 会话日志里已经有的（不新增日志事件）

统计 Worker 按事件序列增量重放。字段取舍见 `harness-stats-projection.ts`，下表只列实际使用的来源。

| 指标 | 来源事件与字段 |
|---|---|
| 工具可用次数 | 每次请求时最近一条 `request/tools` 的 `tools[].name` |
| 工具定义 token | `contextEstimate` 折叠出的工具项 `estimatedTokens`（key `["tool", pluginId, name]`） |
| 调用、结果、失败原因 | `tool/call` 记一次调用，`tool/result` 中 `failed` 计失败，`failed / denied` 都记错误码。`tool/recovery-outcome` 为 `not-started` 时撤销调用计数，`outcome-unknown` 保留次数，两者均不记失败或执行耗时 |
| 执行耗时 | `tool-workflow/run-start` 到 `tool/result` 的时间差。缺少开始事件时回退到调用时间，可能包含等待。`denied` 不计时 |
| 输出 token | `tool/result.modelOutput` 按统一估算（`ceil(字数/4)`，与上下文估算同一口径） |
| 输出被截断 | `modelOutput` 文本中的截断标记：Bash `[Output truncated;`、read_file `[Showing lines`（单行被截短是 `[line truncated`）、list_directory `[Showing first`、write_file / edit_file 的 diff 和 tool-runtime 兜底 `[Output truncated`、grep/glob 方括号后缀、web_fetch `[Content truncated]`。调用参数里带 `offset` / `limit` 的读取是主动分段，不算截断 |
| 审批等待 | `permission/asked` 与 `permission/decided` 按请求 ID 匹配，再关联调用 |
| Bash 程序 | 解析本机命令，同一管道中的各程序共享命令结果和耗时。拒绝执行的不计入程序表 |
| 同参数重复 | 同一 Turn 内按工具名和参数摘要判重，至多保留前 500 个摘要。借手调用的参数已脱敏，不参与判重或命令拆分 |
| 模式、模型 | `request/header.agentMode`、`request/header.model`（每一步） |
| 上下文 6 类、来源、条目 | 每个 `request/context` 时 `applyContextEstimate` 折叠状态的分类与非对话明细（2026-11-06 起日志里不再存估算明细） |
| 窗口、输入与缓存 | `request/header.contextWindow`、折叠状态的 `totalEstimatedTokens`、`assistant/message.usage`（`inputTokens, cacheReadTokens, cacheWriteTokens`） |
| Skills | 列表：`request/system-prompt.modelFacts` 里 `core/skills-catalog` 的 `{id, location, source}`；选中：按本轮用户消息随附的 Skill id 统计，重试和后续 Step 不重复计入，旧记录仍识别 `core/selected-skills` 系统段；读取：`read_file` 结果 `detail[label="actspace.context.file"].value.path` 等于某个 skill 的 `location`，或位于其目录下（附属文件） |
| 活跃 / 睡眠路径 | `plugin/actspace.context/state`（`fact / candidate / applied / index / fork`）。按 `applyStateEvent` 重放，读取发生时路径是活跃还是睡眠由重放状态判断（按 `fact.sourceSeq` 排序） |
| 压缩 | `compaction/start / summary / end`（`trigger, durationMs, beforeTokens, afterTokens`）；失败 = `llm/auxiliary-end` 中 `purpose="compaction"` 且 `status` 为 `failed / aborted` |
| 压缩拿掉的工具输出 | 同一压缩事务里的 `surface/replaced.data.sourceEventSeqs` 列出被摘要替换的原始事件编号；其中是 `tool/result` 的，按工具名累计条数和输出 token |
| 查睡眠索引 | 睡眠索引是一个文件，路径记在 `plugin/actspace.context/state` 的 `index / applied` 事件 `indexPaths` 里；`read_file` 结果的 `actspace.context.file.path` 属于当时的 `indexPaths` 即算查了一次。查完后 5 步内读了索引里列出的睡眠路径，算一次“索引转化”。用 bash `cat` 看索引不计入 |
| 运行轮次 | `plugin/actspace.agent-service/run` 的开始、结束及重启恢复信息，供 Space 汇总时长和结局 |
| 子 Agent | `subagent/spawned`、`subagent/activation`（父会话，`start` 到 `settle` 的时间差为耗时）；老会话是 `delegation/requested / completed`（父会话）、`delegation/child-terminal`（子会话：`durationMs, toolUseCount, usage, text, status`） |
| 侧边对话 | 会话头 `lineage.origin="side-chat"`（目录已有 `side_chat_parent_id`） |
| Harness 版本 | `plugin/actspace.agent-service/run` 的 `start.harness.revision`，按 `runId`（= `agentRunId`）关联到 turn；没有 run 事件的会话（子 Agent、侧边对话）取父会话发起调用时的版本，仍取不到记为“未知版本” |
| 自进化操作 | `tool/call.name` 为 `plugin_edit_start`、`plugin_edit_submit`、`plugin_edit_discard` 的调用与对应 `tool/result.status`；提交的结果看结果文本里的 `application` |

`compaction/prune` 事件只注册、没有生产者，不使用；“压缩拿掉的工具输出”以 `surface/replaced` 为准。

### 3.2 运行时才有的（新增统计文件）

| 指标 | 采集点 |
|---|---|
| 服务调用：插件 × 服务 × 方法的次数、耗时、报错 | 插件挂载层包装每个插件拿到的服务对象 |
| 监听与拦截：插件 × 事件的触发次数、耗时、报错 | 插件挂载层包装 `ctx.on / ctx.once` 注册的回调 |
| 插件生命周期：加载成功 / 失败、失败原因、加载耗时 | 插件挂载层包装 `apply` |
| 插件清单：每个版本有哪些插件、来源、提供的服务、注册的工具 | 挂载时写一条清单；工具归属由插件调用 `tools.runtime.register` 时的 `definition.pluginId / name` 得出。清单里同时记加载器的插件 ID（`plugin`，如 `filesystem-read`）和工具自报的 `toolPluginId`（如 `actspace.filesystem-read`），两者可以不同；查询时工具一律归到加载器 ID（先按工具名查归属表，再按 `toolPluginId` 反查），插件行、插件规则和工具 tab 的插件列用同一个 ID |

**采集器在 Harness 之外。** `packages/core/runtime/src/startup/boot.ts` 创建 `HarnessStats` 实例，传入 `observeHarnessMount`，退出时释放。采集器能观察多个插件，原地替换条目时继续计数。它和暴露 `harness_stats` 的查询插件各自管理生命周期。

**挂载层**在 `packages/composition/cordis-adapter/src/cordis-tree.ts` 中把受观察的插件上下文交给观察者包装。没有观察者时照常挂载。

包装规则：

- 启动选项 `harnessStats: false` 或环境变量 `ACTSPACE_HARNESS_STATS=0` 关闭运行时采集。已有会话日志仍可重放。
- 服务对象用 Proxy 包装，**只包函数属性**，调用时用 `Reflect.apply(fn, 原对象, args)`，保证使用 JS 私有字段 `#x` 的服务不报错；同一个插件对同一个服务对象拿到的是同一个 Proxy（WeakMap 缓存），避免同一插件内 `===` 比较失效。
- 返回 Promise 的方法在 Promise 结束时记耗时和是否报错。
- 计数只在内存里累加（Map 键：小时 + 版本 + 插件 + 类型 + 名称 + 方法），耗时记成固定 16 档对数直方图，不存每一次调用。

**写文件**：每 60 秒（有新数据时）以及 Host 退出时，把内存累加值追加成若干行写进 `<dataRoot>/harness/stats/YYYY-MM.jsonl`，然后清零。每行一个“小时 × 版本 × 插件 × 类型 × 名称 × 方法”的累计值。内存键数量上限 20,000，超过时立即写一次文件。`HarnessStatsSink` 按月分组追加，失败的组返回给采集器重试。`writeFailures` 只在内存中计数，进程退出时仍未写出的数据可能丢失。

**筛选边界**见 D10。服务、监听、加载没有会话归属，调整 Agent、会话类型、模式或模型时，不能把它们解读为所选会话的活动。

### 3.3 版本列表

读取端 `harness-stats-runtime-ingest.ts` 把 `<dataRoot>/harness/state/selections.jsonl` 中的 `harnessId` 和 `revision` 组合成版本键，根据 `source` 显示初始版本、内置升级、启动选择或插件修改，再结合统计数据中的版本。选择日志的写入和启动回退见[分层与版本选择](../agent-plugin-runtime/agent-spec-profile-bundle-patch-layering.md)。

**原地替换之后的版本号。** 自写插件的修改生效时做原地替换，版本号加一。`HarnessGenerations.replaceInPlace` 成功后通知挂载观察口 `activated(新版本号, 清单)`：之后的计数记在新版本号下，同时写一份新版本的插件清单和工具归属（`inventory`、`tool-owner` 行）。所以改完之后统计页的版本对比里出现新版本，插件统计记在新版本号下。

## 4. 汇总与存储

使用统计和 Harness 统计共用 `<dataRoot>/cache/usage-read-model.sqlite`（schema 20）及其 Worker。表与归档标志以 `packages/stats/stats-read-model/src/harness-stats-schema.ts` 为准，页面消费哪些列见[统计页规范](../frontend/front-统计页规范.md) §5。

### 4.1 会话级表（从会话日志汇总，随会话增量同步）

会话级表都以 `session_id` 为首列，加入 `read-model-sync.ts` 的同步表清单，重建时走现有的 `building_*` 暂存再整体发布。汇总在使用统计的同一个日志事务里完成，跨批次的重放状态存在 `harness_session_state`（`last_seq` + 状态 JSON），同一批事件重放不会重复计数。

维度：汇总表的主键是 `session_id × hour × revision × mode × model × 对象`（`hour` 为 UTC 整点），任意时间段、版本、模式、模型的筛选都由小时行相加得出。按编号存的明细表（调用来源、请求、压缩、披露周期、子 Agent、运行轮次）把这四个维度存成普通列。工作区和会话类型存在 `harness_session_meta`（每次查询前从 `session_catalog` 刷新，会话删除后标记 `deleted` 保留），不在每行重复存。

**会话删除后保留（D9）**。Worker 从可归档表收集已投影的行，连同工作区、会话类型和父会话等元数据追加到 `<dataRoot>/harness/stats/archived-sessions.jsonl`。SQLite 保留这些行，`harness_session_meta` 标记已删除，清理 `harness_tool_output` 和重放状态。重建时按列名读回归档。Agent 归属筛选另依赖 `session_catalog`，不能仅凭归档承诺仍能按原 Agent 找到所有已删会话。

“维度”= 小时 × 版本 × 模式 × 模型。

| 表 | 粒度 | 主要列 |
|---|---|---|
| `harness_tool_rollup` | 会话 × 维度 × 工具 | 所属插件、可用次数、调用、失败、失败码分布（JSON）、定义 token、等待审批毫秒和与次数、执行耗时和与次数、执行耗时直方图、输出 token 和与直方图、截断、同参数重复 |
| `harness_tool_origin` | 会话 × 调用事件序号 | 调用 ID、工具、执行服务名和 ID，随会话归档。本机服务字段留空。`remote_hand` 的 `call` 动作 记内层工具，结果可回填服务信息，列举和读输出仍记 `remote_hand` |
| `harness_bash_rollup` | 会话 × 维度 × 程序 × 子命令 | 调用、失败、耗时和与次数；子命令只对 git / pnpm / npm / yarn / cargo / go / gh / docker 记，其他为空串 |
| `harness_tool_output` | 每条工具结果（会话 × 事件编号） | 输出 token；只供压缩事务按编号找回被拿掉的工具输出，不归档 |
| `harness_entry_rollup` | 会话 × 维度 × manifest 条目 | 条目 key、类别（tool / skill / section / supplement / model-facts）、6 类中的哪一类、owner、出现次数、token 和、token 最大值、变化次数（与同一会话上一次请求的同一条目 token 数不同即算一次）、可比次数 |
| `harness_request` | 每次模型请求 | 维度、时间、估算 token、6 类 token、窗口大小、实际输入 / 缓存读 / 缓存写、manifest 是否可比、Harness 内容是否和上一次请求不同（`harness_changed`，缓存被打断） |
| `harness_skill_rollup` | 会话 × 维度 × Skill | 来源、列出次数、读 SKILL.md 次数、读附属文件次数、最后读取时间 |
| `harness_skill_file` | 会话 × 维度 × Skill × 文件 | 读取次数、最后读取时间（文件为相对 Skill 目录的路径） |
| `harness_compaction` | 每次压缩 | 维度、时间、触发方式、成功与否、失败码、耗时、前后 token、距上次压缩的步数、触发时窗口占用、拿掉的工具输出条数与 token、压缩后 5 步内重读的文件数 |
| `harness_disclosure_cycle` | 每个披露周期 | 维度、周期号、活跃数、是否碰到 100 上限、活跃路径中下个周期被读的数量 |
| `harness_disclosure_rollup` | 会话 × 维度 | 误睡次数（睡下后下一个周期就被读）、睡下的路径数、查索引次数、索引转化次数、唤醒前睡眠周期直方图 |
| `harness_path_reads` | 会话 × 维度 × 路径 | 读取次数、最后读取时间（只给“最常被读的路径”用，取前 50） |
| `harness_delegation` | 每次子 Agent 调用 | 维度、时间、类型（presetId）、状态、子会话、耗时（老会话的终止状态与耗时来自子会话侧事件，查询时按 invocation 合并） |
| `harness_run` | 会话 × 运行 ID | 维度、时间、时长、结局。未结束时结局为空，重启恢复可记为中断 |

v18 删除的表：`harness_turn`、`harness_session_rollup`、`harness_aux_rollup`、`harness_owner_rollup`、`harness_background_task`、`harness_evolution_op`、`harness_stats_health`。辅助模型调用改由使用统计的 `usage_activity.purpose` 提供。

**继承前缀只在父会话记账。** `inheritedThroughSeq` 指明分叉、侧边对话和继承前缀的委派会话从父会话复制到哪里。Harness 投影对前缀只推进重放状态，不写统计行，跨过边界时清掉父会话遗留的压缩后重读跟踪。使用统计的投影和回退查询也跳过前缀。普通新建的子会话没有这段历史。验收要对照分支自己执行的轮、请求和工具，两个查询结果相等也可能是一起重复计数。

辅助表：`harness_session_state`（每个会话的重放游标和状态）、`harness_session_meta`（工作区、会话类型、父会话、是否已删除）。

### 4.2 运行时表（从统计文件汇总）

| 表 | 粒度 | 列 |
|---|---|---|
| `harness_runtime_hourly` | 小时 × 版本 × 插件 × 类型（service / listener）× 名称 × 方法 | 次数、报错、耗时和、耗时直方图（v18 起不再记 dependency，旧文件里的 dependency 行读取时忽略） |
| `harness_plugin_inventory` | 版本 × 插件 | 插件 ID、来源（内置 / 用户安装 / 自进化 / 未知）、提供的服务、加载次数、失败次数、最近失败原因、加载耗时直方图、首次 / 最后出现时间 |
| `harness_tool_owner` | 版本 × 工具 | 注册该工具的插件、工具定义里的 pluginId、最后出现时间（用于把工具归到插件） |
| `harness_revision_info` | 版本 | Harness ID、版本号、说明（由 `source` 得出）、选择时间（来自 `selections.jsonl`） |

v18 起统计文件不再写 `health` 行，旧文件里的 health 行读取时忽略。统计文件按“文件名 → 已读字节偏移”的游标增量读取（存在 `index_state`，键 `harness-stats-file:<文件名>`），只处理以换行结尾的完整行；文件变小或游标失效时整表重建。

### 4.3 分位数

耗时和输出 token 用固定 16 档对数直方图（耗时：1ms 起每档 ×2；token：16 起每档 ×2），P50 / P95 取所在档的上界，面板文案写“约”。这样任意时间段的分位数都能由按小时汇总的直方图相加得出。

## 5. 增量与按需计算

1. **采集和查询分离**。观察器按 §3.2 累积并写入运行时数据。页面、Agent 和其他共用读取服务的消费者都可能触发查询或同步。
2. **打开页面**：先用 SQLite 现有内容立刻出结果；同时启动一次增量同步（复用使用统计的同步任务和进度，会话日志只读一遍，同时喂给使用统计和 Harness 统计；再读统计文件的新增部分）。同步进行中页面顶部显示“正在补齐历史 · 已读 120 / 480 个会话”，同步完成后自动刷新当前 tab。
   - **数据版本**：服务里的统计插件对汇总库取一个指纹（会话重放游标之和、会话目录行数与删除数、统计文件游标之和、版本记录数）。同步中每 3 秒和结束时各比一次，只有指纹变了 `dataVersion` 才加一；页面同步中每秒查一次 `getStatus`，版本变了才重查当前 tab。`dataVersion` 从 0 开始，0 是合法版本（空库首次补历史前）；页面用“还没收到版本”而不是 0 表示未知，所以首次补历史 0→1 也会自动重查。没有新数据就不重查，避免“查询触发同步、同步又触发查询”的循环。
3. **按卡片查询**：页面打开时按卡片需要的 kind 并行查询，结果按“kind + 筛选条件 + 数据版本”缓存，重复打开不重算（v18 前是按 tab 查询）。
4. **改筛选**：用新的筛选条件重查，旧缓存不再命中。
5. **页面开着时**：收到会话日志更新（流式文本增量除外），2 秒防抖后刷新当前页面的查询。
6. **查询本身**：全部是 SQL 聚合，Worker 里执行，不占主线程。

## 6. 「值得关注」规则

统计页和 Harness 工程师共用以下 7 条提醒规则。Worker 根据当前筛选范围的汇总结果逐条判断，不调用模型。样本不足时不提醒。阈值统一放在 `packages/util/shared/src/harness-stats.ts` 的 `HARNESS_FLAG_RULES` 里。Skill 读取次数、误睡率和上下文来源变化率仍可查询。点击后跳到哪张卡片见 [统计页规范](../frontend/front-统计页规范.md) §3.2。

| 规则 | 等级 | 条件（最小样本） |
|---|---|---|
| 工具占用高、使用少 | 关注 | 调用率 < 1%，定义 ≥ 300 token（可用次数 ≥ 200） |
| 插件占用高、使用少 | 关注 | 插件所有工具合计调用率 < 1%，合计定义 ≥ 500 token（可用次数 ≥ 200） |
| 工具失败率高 | 异常 | 失败率 > 5%（调用 ≥ 30） |
| 插件加载失败 | 异常 | 失败次数 > 0 |
| 监听器报错 | 异常 | 报错 > 0 |
| 服务从未被调用 | 提示 | 范围内 0 次调用（范围 ≥ 7 天） |
| 压缩后重读率高 | 关注 | > 20%（压缩 ≥ 10 次） |

## 7. 页面

页面结构、筛选交互和卡片跳转由[统计页规范](../frontend/front-统计页规范.md) §3 维护。查询种类以 `packages/util/shared/src/harness-stats.ts` 的 `HARNESS_STATS_QUERY_KINDS` 为准。

## 8. 不做什么

- 不新增会话日志事件，不改任何工具或插件的行为。
- 不把运行时数据归属到会话、模式、模型、工作区。
- 不在统计页里提供“删除插件 / 工具”之类的操作。
- 汇总不保存原始对话、工具参数或文件正文。路径、程序和子命令、插件加载错误、Skill 文件名、借手服务等仍可出现在统计或归档中。
- 不为 Harness 统计做“从会话日志直接读”的降级查询：SQLite 不可用时显示错误和重试。

## 9. 风险

| 风险 | 缓解 |
|---|---|
| Proxy 包装让某些服务对象行为变化（`===` 比较、`#private`、Cordis 自带代理） | 只包函数、`Reflect.apply` 回原对象、同插件同对象缓存同一 Proxy；跑默认 Harness 启动、挂载和真实 Host 端到端测试；环境变量一键关闭 |
| 首次补历史耗时长 | 复用现有同步的进度、取消和失败隔离；先显示已有结果 |
| 读取成本 | 只在 Worker 里折叠；`request/context` 已是小字段，提示词与工具只在变化时出现；与使用统计共用同一次读取 |
| 旧会话缺少 `request/system-prompt` / `request/tools`，折叠不出明细 | 对照请求数与具备明细的样本数，不把缺失当成零开销 |
| 统计文件增长 | 运行时文件按月追加，归档另存。排查占用时同时检查两者，删除归档会影响重建 |
