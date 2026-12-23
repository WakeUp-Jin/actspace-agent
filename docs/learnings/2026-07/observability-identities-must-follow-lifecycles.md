# 观测 ID 必须跟随真实生命周期

来源：Agent 分析观测数据对齐任务，`docs/histories/2026-07/20260729-2324-align-agent-observability-data.md`。原 HTML，已转 md。

页面标签可以随时改名，但关联键必须表达实体何时创建、何时结束、何时重试；否则日志看似完整，却回答不了“这次请求属于哪一步”。

| 关联键 | 追踪对象 | 重试时怎样变化 |
|---|---|---|
| `agentRunId` | 一次运行 | 同一次运行内保持 |
| `turnId` | Loop 的一轮。首个 Step 前就取消时没有 Step | 同一轮保持 |
| `stepId` | 轮内本次推理及后续处理 | 请求重试仍在当前 Step |
| `requestId` | 一次主模型请求尝试 | 下一次尝试新建 ID |
| `attempt` | 本 Step 的尝试序号 | 从 1 递增 |

任务接纳、运行和请求派发各有边界。没有请求发出的运行也可能已有任务记录，见[任务生命周期](../../design-docs/agent-plugin-runtime/agent-task-run-lifecycle.md)。

## 问题从哪来

用户看到的一条回复可能经过多次推理和工具执行。同一 Step 内重试时，旧请求用 `llm/retry` 结束，等待完成后写 `llm/retry-started`，再创建新请求。若等待时取消，没有下一次派发。用这一组事件检验关联键，比按页面分组猜测请求次数可靠。

客户端可能把 `requestId` 映射为 `llmCallId`。检查原始事件时看[事件词汇](../../design-docs/agent-plugin-runtime/agent-spec-dsh-event-model.md)，检查费用时看[计量边界](rendered-message-is-not-a-billing-boundary.md)。

## 恢复事实与分析证据分开

当前会话由[存储契约](../../design-docs/core-storage-and-observability.md)与 Journal 恢复。早期另存完整 Trace 和摘要索引的例子，说明诊断证据需要独立的访问、脱敏、预算和清理策略。不得把诊断文件作为恢复会话的前提，也不能默认请求头就能证明请求已经发给供应商。

## 陷阱

- 只重命名 TypeScript 字段，不改事件生产位置。
- 用数组索引当长期 ID，过滤或排序后关联失效。
- 失败重试覆盖前一次 usage，成本与耗时少算（见[按模型调用计量](rendered-message-is-not-a-billing-boundary.md)）。
- 把 Authorization、data URL、上游错误体原样写入 Trace。
- 让 renderer 直接拼文件路径读本地分析数据。

## 自检

1. 同一 Step 的首次请求失败后又重试三次，四次都创建了请求，应该看到几个 Turn、几个 Step 和几个不同的请求 ID？
2. 删除分析 Trace 后历史会话还能完整恢复吗？
3. 字段名来自 UI 文案还是事件生命周期？
