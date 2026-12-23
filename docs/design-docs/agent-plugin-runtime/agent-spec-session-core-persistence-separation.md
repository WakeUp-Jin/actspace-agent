# Session 业务与存储后端边界

本规范描述当前实现。它替代早期新增 `session-core` 包、将 write-behind 放进 JSONL Provider 的方案。接口落地不等于应用验收已完成。

增量运行态重构已落地，整体结构见[数据存储设计](../core-data-storage-design.md)。JSONL 与受管附件为完整会话事实；Agent Loop 执行和会话恢复不依赖 SQLite 会话查询索引，查询索引不拥有独有会话事实。

## 1. 依赖与所有权

| 模块 | 职责 |
| --- | --- |
| `@actspace/session-journal` | 事件、Codec、顺序和关系校验、Surface、语义 replay |
| `@actspace/session-storage` | 存储契约，提供一致快照、写入所有权与持久化屏障。可选物理位置和维护接口见下文 |
| `@actspace/session-persistence` | SessionStore、Handle、Coordinator、write-behind、业务恢复和 fork；显式注入存储 |
| `@actspace/session-persistence-jsonl` | JSONL 生产实现；文件布局、writer、fsync、文件租约和物理修复 |
| `@actspace/session-projection` | 投影注册、fold、checkpoint；不持有存储 |
| `@actspace/session-projection-cache` | 通过存储契约重建冷读投影、分页和工具索引 |
| `runtime/session` | 把 Session 业务接入 Host 的会话列表、观察、导出及生命周期 |

名称暂保留 `session-persistence`，避免仅为命名迁移全部消费者；它是 Session 业务实现，并非 JSONL 的别名。业务包的生产依赖不包含 JSONL。后端实现不反向依赖 SessionStore。

Host Cordis 树装配：`session.journal` → `session.storage` → `session.store` → `session.runtime`。实际 JSONL Service 同时注入 Host 数据根目录与 Journal registry。替换 Harness 不会替换或关闭存储 Provider。

## 2. 公共存储契约

以 `packages/session/session-storage/src/index.ts` 为接口来源：

- [Provider](../../../packages/session/session-storage/src/index.ts) 必备 `identity`、`inspect(sessionId)`、`listSessionIds()`、`create(header)`、`open(sessionId, access)`、`discard(handle)` 和 `close()`。
- 可选 `refresh(sessionId, base)` 返回 `unchanged`、`appended`（从 `fromEvent` 开始是新事件）或 `replaced`。改写、截断或修复后应使用独立新快照。未实现刷新则回到 `inspect`。
- 会话 Handle：`header`、`access`、`read()`、`append(events)`、`flush()`、`assertOwned()`、`close()`。
- 可选 Handle 历史能力：`history.readEvents(start, end)`，按绝对 seq 读取完整范围，end 不含在内。用于 Journal 释放已持久正文后的回读；当前为同步 Host 端口，不依赖 SQLite。缺失此能力时不淘汰唯一历史。
- 快照：`revision`、`header`、`events`、`integrity`、可选 `problem`。
- 可选轻量描述：`querySource` / `querySources` 返回必要 Header 字段、完整前缀 seq 与 Provider 不透明 stamp；Runtime 对打开的 Session 额外以 durableSeq 限定。此能力不返回完整语义 snapshot。Runtime 对调用者返回 `{ sources, failedSessionIds }`，逐会话隔离不可读描述符，并附加独立 codecSetDigest；Provider 未实现查询加速时返回 null，由目录调用者走原 Session 路径。
- 可选查询加速：`readEventBatch(sessionId, { cursor?, throughSeq })`，返回有界 `events`、不透明 `cursor` 与 `done`；不参与恢复、写入或 flush，cursor 只能由同一 Provider/Session 解释。
- 可选版本指纹：`fingerprint(sessionId)` 返回 Journal 当前物理版本的不透明名字，完整快照可带同名的 `fingerprint`。两者相等，当且仅当对该快照 `refresh` 会报告 `unchanged`。判定只读取不随 Journal 增长的有界内容（JSONL 是一次 stat 加末尾 4 KiB）。Journal 不存在、为空、尾行不完整，或本 Provider 的 writer 打开期间文件被别人改过时返回 null。指纹只能在同一 Provider、同一 Session 下比较。
- 可选派生数据存放：`readDerived(name)` / `writeDerived(name, content)` 按名字存取调用者从 Journal 推导出来、可以重新推导的文本。读不到就是 null，Provider 可以随时丢弃。JSONL 放在 `cache/<name>.json`，不 fsync。

`inspect` 一次返回快照和 revision，不另造一次 stat 后再 read 的公共时序。revision 是不透明值，只能在同一 Provider identity、同一 Session 下比较；调用者不得解释为文件偏移或数据库版本号。

`create` 不覆盖已有会话。读 Handle 固定创建时的快照，不阻塞 writer；写 Handle 独占所有权。`discard` 只接受本 Provider 当前持有的写 Handle，用于创建或 fork 失败清理，不是任意会话删除 API。JSONL 在租约内先移走目录，再释放和清理，避免误删同 ID 的后来创建者。

- 可选 `journalPath(sessionId)` 返回物理引用。调用方仍需校验读取权限，不应自行拼路径、修改日志或操作锁文件。
- [编辑重发](../agent-runtime/agent-edit-resend-rewind.md)使用可选 `rewritePrefix` 原子替换已关闭会话的前缀、归档旧日志并增加 `historyGeneration`。写句柄未关闭时失败。可选 `retireInto` 把已关闭的子会话移出目录清单，归档到父会话的恢复区。子会话归档结果单独检查。

锁文件、SQL 和连接由后端管理。通用业务层通过契约读写，不自行模拟物理修复。

## 3. 接纳、持久化与关闭

Journal 接纳的事件不等于已经持久化。Coordinator 持有 write-behind；在需要持久确认时依次等待 Provider `append` 与 `flush`，成功后才推进 durable 水位和发送 flush 通知。JSONL 的 append 已执行 fsync；独立内存测试实现到 flush 才发布可检查快照，验证业务层没有省略屏障。

持久化失败阻断该 Session 的后续写入，不通过吞错推进水位。关闭时即使最后的 checkpoint、flush 或某个资源释放失败，仍尝试关闭该会话的 driver 和其他会话，保留聚合错误。关闭与通知不构成第二套事件事实源。

`session/event`、`session/flush` 使用 Cordis 通知；重要写入与持久屏障通过明确的 await 调用完成，不依赖通知监听器返回值。

### 3.1 增量接纳、背压与正文释放

`SessionEventValidator` 只校验新增事件，并保留关系、去重身份和未完成事务。校验及 Surface 发布失败回退本次变更；接纳后的写入失败保留 blocked 状态。自定义 codec 如声明依赖完整 previous 的关系校验，仍按契约显式读取历史，不能宣称所有扩展都固定成本。

write-behind 默认延迟 200 ms、128 条 / 256 KiB；背压计入 pending 与 active，生产者必须等待 append Promise。定时器不是落盘完成时限；大事件或尚未保存的数据可以突破预算。

Journal 默认近期正文预算为 512 条 / 4 MiB。构造、append 或 flush 时根据 durable 水位释放旧正文；JSONL Provider 用内存字节位置索引回读，不每批复制或重新编码全历史。当前 Surface、业务状态和未完成事务保留，去重 ID 与位置索引仍可能增长；这不是进程总内存上限。

`readEvents` / `eventsAfter` 是显式范围读取，`iterateEvents` 分批迭代，`latestEvent` 使用类型索引；兼容 `events` getter 仍表示完整历史。`journal.project` 首次按批折叠，此后仅处理新后缀。

## 4. 恢复、fork 与附件

物理损坏检测和 JSONL 有效前缀修复归 JSONL；任务中断、未结束轮次和语义恢复事件归 Session 业务层。恢复提交事件是 `recovery/committed`。

SessionStore 读取父快照，计算合法 fork 种子，预留子会话的 writer，再复制必要附件并重写引用，追加种子并 flush。失败时清理本次新建的附件与子会话，不能清理父会话。附件通过独立 artifact port 访问，不要求未来数据库保存二进制内容。

临时 fork Handle 由调用者关闭；应用随后通过 Runtime controller 打开正式 Handle，从而统一观察与退出时的生命周期所有权。

## 5. 冷读与缓存

冷读、列表、分页、导出和 fork 都经过选中的 Provider。缓存以 Provider identity、Session revision、Codec digest、projection stateVersions 判定能否复用。缓存保存逻辑事件索引，不把 JSONL 字节偏移暴露给 Runtime。

[投影缓存](../../../packages/session/session-projection-cache/src/journal-cache.ts)按最近使用顺序保留最多 3 个会话。后端上报的 Journal 物理字节数（缺失按 0 计）合计超过 96 MiB 时继续淘汰最久未用的条目，始终保留最新一项，即使它单独超出预算。该预算不能用作实际内存占用上限。

打开的会话从 Journal 取窗口范围。投影缓存首次读取走 `inspect`。有可复用快照且后端支持 `refresh` 时，未变直接返回，追加时尽量增量折叠，改写或无法延伸时按新快照重建。后端不支持刷新时先取快照，再按版本决定是否复用投影。具体见[渐进加载](../agent-runtime/agent-progressive-session-loading.md)。Usage 查询索引独立使用有界的 `readEventBatch`，物理游标和连续前缀校验归 Provider。

全局列表的摘要跨运行保留（`session-projection-cache` 的 `SessionSummaryStore`），全部经 Provider 完成：摘要用 `writeDerived` 存放（JSONL 是 `cache/session-summaries.json`），每条摘要和折叠它的那个 Journal 版本的指纹配对。重建列表时先向 Provider 取每个 Session 当前的指纹，和存下的相等就直接用摘要，不相等才整份读取；没有单独的失效逻辑。规则有四条：

- 只在摘要确实是从指纹所指的那些字节折叠出来时才配对。冷读时用快照自带的指纹；Session 释放或 Host 正常退出时，在最后一次 flush 之后、close 之前，只有 durable 水位等于最后一条事件、写入没有被阻断，才把内存里的摘要配上 writer 留下的版本。
- 存的是归属解析之前的摘要，即 Session 自己记的所有者。挂在父 Session 下的子 Session 显示父 Session 的所有者，父 Session 变了而子 Session 的 Journal 不变，所以在重建列表时按当时的父 Session 解析，不进摘要。
- 摘要按「摘要版本、Codec 集合摘要、核心投影的 stateVersion」归档，任何一项变了，存下的摘要整份作废。Harness 贡献的投影不参与，它们不影响摘要。改了某个核心投影怎么折叠而没有加它的 stateVersion，升级后的用户会一直看到旧摘要；`packages/core/runtime/src/session/session-summaries.test.ts` 用一份固定的 Journal 钉住折叠结果和这些版本号。
- 摘要不是真源。文件不存在、读不出来、归档键不同，或者 Provider 没有这两项能力（内存实现），都照旧整份读取；这时第一次重建的用时和原来一样。

存下的摘要还有第二个用处：打开一个 Session 之前问它的几件事。Host 每个带 Session 的请求都要先知道它归哪个 Agent（选 Harness），写请求要先知道它归不归 Space、是不是工程师的 Session、工作目录在哪；这些摘要里都有，打开 Session 随后会把 Journal 整份读一遍，不该为它们先读一遍。`RuntimeSessionController.summaryOf`（应用层是 `sessionSummary`）向 Provider 取这个 Session 当前的指纹，和存下的相等就用摘要回答，所有者同样按当时的父 Session 解析；不相等、没有存下的摘要、或者这个 Session 在本进程里开着（内存里的比存下的新），就和 `inspect` 一样读。它回答的每个字段都和 `inspect` 的一致，`packages/core/runtime/src/session/session-summaries.test.ts` 逐项对照。要内容、模型选择这类摘要里没有的东西，仍然用 `inspect`。

`flush` 不再读取冷缓存；已有 live/global 摘要按当前模型更新。Agent 冷打开与显式导出仍可全量加载；除上面的列表摘要外，没有新增 JSON 文件检查点。

## 6. 替换与验证边界

生产后端仍为 JSONL。`session-storage/testing` 提供独立内存后端，共用契约用例覆盖重复创建、writer 冲突、只读快照、连续事件、flush、关闭重开及受控 discard；Runtime 的独立用例验证无文件依赖的列表、分页、导出、fork 和恢复。

内存通过不代表验证了 SQLite/MySQL 的事务或崩溃持久性。更换生产后端采用受控停机、配置变更与重新启动；数据迁移和多 Host 并发执行不在本轮范围。

## 7. 接纳、通知与恢复的不变量

生产者（Loop、TaskLedger、Todo、审批、Subagent）直接 append 事实。append 校验、分配连续 seq、交付唯一持久化端口后发布 `session/event`；该通知表示已接纳，不能据此立即冷读磁盘或宣称 fsync。appendMany 先验证整批；接纳后入队失败保留事实并阻断后续写入/副作用，不自动重放业务。

acceptedSeq 与 durableSeq 分离；空日志前缀为 -1，临时会话的 durableSeq 为 null。flush 固定目标前缀，未知目标拒绝，允许实际写过目标。持久模式缺失或重复权威消费者应在发布前失败，临时模式必须明确选择。

`session/created` 在 live 注册完成后通知，恢复 seed 不逐条重发历史事件；`session/disposed` 报告关闭尝试结果。观察者异常各自诊断，不阻断其他观察者，也不递归写入失败的 Session。

这里的 durability checkpoint 表示持久化屏障，不是写入 `projection-checkpoint.json`。`session.checkpoint.flush` 是必需 awaited Service：LLM dispatch、tool body、下一步和最终 settlement 各自等待检查点；处理器缺失或失败阻断副作用。shutdown 排空 Run、Session 后再释放存储和插件树。JSONL lease 只在实现层检验，业务层不读取锁文件。

创建/恢复失败释放已取得资源；fork 先将继承的前缀改写并写入新会话，再绑定通知，只通知后续新增事件。中断工具的 outcome-unknown 保守保留，不能自动重试。压缩以追加 summary/replacement 改变未来上下文，失败不提交半事务。历史事实不删除，用户数据不因本次清理迁移。
