# Session 事实与视图：共享事实，不共享视图

合并自六篇同主题学习记录（token usage 基础、Append-only Journal、Session 投影切换、事件折叠、usage 的 turn 视图、Todo 状态投影）。它们讲的是同一件事：**事实只有一份，视图可以有很多份，且视图必须能被丢弃并重建**。

## 1. 先分两类：事实与视图

- `user/message`、`assistant/message` 等记录会话里发生过的事。事件与展示字段分开维护，见[事件模型](../../design-docs/agent-plugin-runtime/agent-spec-dsh-event-model.md)。
- 视图回答“现在界面该展示什么”：Context 面板、聊天折叠行、轨迹、工具卡片、累计 usage。视图可以覆盖更新，也可以直接删掉重建。
- 只有事实流：历史完整，但每次读当前状态都要 replay，可编辑状态和不可变历史混在一起。只有当前状态：界面好做，但 token 统计、成本追溯、崩溃恢复都失去依据。
- 旧版的 `context-state.json` 已退役。当前 Context 由投影和请求记录解释，恢复依据见[请求记录](../../design-docs/agent-plugin-runtime/agent-spec-request-record.md)和[会话格式](../../design-docs/agent-plugin-runtime/agent-spec-session-format-v1.md)。

## 2. Journal 只接受“已经成立的事实”

Agent Session 容易被做成不断覆盖的 `messages.json`，它无法回答：工具是否已开始产生副作用、重试用了哪份请求、崩溃前提交到哪里、压缩后原始事实还在不在。更稳的三层：

```text
Journal events -> Surface / domain projection -> Desktop / CLI DTO
      |                      |
 journal.jsonl        可删除并重建的 cache
```

- 在同一代历史内，Journal 按连续的 `seq` 追加，写入前校验 codec 和关联关系。编辑重发会切换历史代，比较序号时也要确认 `historyGeneration`。
- 工具副作用前必须先过 durability checkpoint，否则崩溃后分不清“body 尚未开始”与“结果未知”——对文件、网络、Browser 动作，这决定能否安全重试。
- Surface 是模型可见历史，不是第二份真相：Compaction 用 replacement 事件让新摘要遮蔽旧节点，原始事件仍在；replacement 必须携带被遮蔽事件的 provenance；projection cache 丢失不会损坏 Session。
- 物理格式不绑死领域协议：逻辑事件版本、Session 格式版本、存储 backend 版本要分开。把 zstd frame / SQLite row 当领域事件，存储迁移就会污染 Agent Core。
- 打开会话时需要相应的事件 codec。缺少 required codec 会阻止恢复执行，仍可浏览原始记录。仅不影响恢复和模型历史的信息事件可以声明为 ignorable。注册及迁移约束见[会话格式](../../design-docs/agent-plugin-runtime/agent-spec-session-format-v1.md)。

## 3. 同一事实，多个视图，各自转换

- `tool/result` 在聊天里折叠成一行，在轨迹里按 seq 展示请求与结果，在工具卡片里显示文件 diff。三者各自转换同一事件。
- 但 title、todo、累计 usage 这类状态应由 Host 计算，因为需要跨分页、跨重连、跨客户端一致。判断标准：只拿当前窗口算得对吗？加载较早消息会改变累计 usage，说明把全会话事实错放进了窗口投影；切换 Chat/Trajectory 要重新请求 title，说明领域状态被展示组件占有。
- checkpoint 不是第二个事实源：它保存 reducer 内部状态和所消费的 Journal 水位，恢复后继续折叠尾部，结果应等于完整 replay。只存展示 value 不够（usage 去重还需已计入的 requestId）；definition 语义改变必须使旧 checkpoint 失效。
- 两个容易混的水位：全会话 facts 可能到 seq 900，刚取的历史页只覆盖 100–199。历史页可补事件窗口，但不能把最新 title、usage、工具终态回退成旧值。accepted 与 durable 也要分开：进入内存 Journal 不等于完成持久化 barrier。

## 4. usage：事实粒度要细，视图粒度可以粗

- 每次模型尝试分别记账。一个回合可能请求工具、读取结果、再次请求模型，期间还可能重试或发生辅助调用。`llm_usage` 是[聊天投影](../../../packages/client/client/src/sessions/chat.ts)生成的展示项。
- 统计页按请求展示明细，主请求看 `requestId`，辅助调用看 `attemptId`。需要回合视图时可另行分组。详见[请求活动投影](../2026-08/20260831-journal-activity-projection.md)。
- 请求用量可保留计价依据、价格快照和原币金额。统计明细按美元折算，历史未核实与费用未知各有标记，见[费用规范](../../design-docs/model-context/agent-model-catalog-and-usage-cost.md)。
- 不要只存聚合 token：会丢失多模型、多 call、缓存命中的分析能力。不要把 `cacheMissTokens` 改名成 Cache Write——miss 是未缓存输入，write 是 provider 特有指标，需要自己的事实字段。

## 5. 折叠与视图生成要分开

- 早期每个流式片段都写日志，若每片都重估上下文、生成预览和复制视图，恢复成本会随历史放大。旧日志回放时可先折叠事件，最后生成视图，提交前核对序号与待处理的事务。
- 当前新增量通过实时通道传送。`assistant/message` 保存定稿和可用的首 Token 时间、用量等事实，旧 `assistant/chunk` 只读兼容。中途退出时未定稿的实时内容可能丢失，边界见[流式输出](../../design-docs/agent-plugin-runtime/agent-spec-live-assistant-stream.md)。
- 监控也有观察成本：默认关闭、低频、局部状态、清理生命周期；开启组 CPU 更低只说明测量噪声，不证明监控无开销。

## 6. 状态型工具（Todo）：事件需要显式状态投影

旧版曾从最近一次成功写入的整份快照恢复 Todo。当前 [Todo 投影](../../../packages/todo/tool-todo/src/projection.ts)消费插件事件 `plugin/actspace.todo/todo-write`。事件中的 `items` 是增量，读取、预览和失败文案都不能代替这份事实。

| 收到的条目 | 折叠后的结果 |
| --- | --- |
| A 第 1 版、B 第 2 版 | 两项都保留 |
| 只更新 A 到第 3 版 | A 第 3 版、B 第 2 版 |
| B 第 1 版和 A 第 3 版 | 旧版和同版都忽略 |

[合并函数](../../../packages/util/shared/src/runtime-v2/todo.ts)按条目版本判断，忽略事件级版本。检验时比对整段回放和增量折叠，尤其要覆盖同一批既有新条目又有过期条目的情况。展示未闭合的工具参数时，继续保留上一份稳定状态。

## 自检

1. 删除所有 projection cache，能否只靠 Header 与 Journal 重建模型可见历史？
2. 工具 body 崩溃时，日志能否区分 not-started 与 outcome-unknown？
3. 翻历史页会改变累计 token 吗？切换视图会丢消息身份吗？（应为：否、否）
4. required 插件 codec 缺失时是 fail-closed，还是静默丢掉影响恢复的状态？
5. Context 投影丢失时，可以从哪些请求事实重建？哪些实时片段无法恢复？
6. 模型价格变了，历史统计该重算还是读当时落盘的 `cost`？

来源：token usage 基础（2026-05）、v2 cutover（`docs/histories/2026-08/20260823-0958-actspace-v2-cutover.md`）、Todo 工具 V1（`docs/histories/2026-08/20260809-0010-agent-todo-tools.md`）、usage 请求详情（`docs/histories/2026-06/20260604-1954-usage-request-details.md`）、[Session 投影切换 history](../../histories/2026-09/20260921-2230-session-projection-cutover.md)。
