# Agent Runtime 的三条事件平面：事实、干预与通知

这次 DSH 风格重构最重要的认识，是不要把“事件”当成一种东西。Agent Runtime 至少需要三条平面：Session Journal 事实流、Agent Loop 干预流、运行时通知流。

## 1. 三条平面分别解决什么问题

| 平面 | 典型事件 | 是否持久化 | 主要消费者 |
| --- | --- | --- | --- |
| 事实流 | `turn/start`、`assistant/message`、`tool/result` | 是 | replay、recovery、projection、CLI artifact |
| 干预流 | `agent/request`、`llm/stream`、`tools/pre-execute` | 否（除非干预结果写入事实流） | Cordis 插件、策略、审计、测试 |
| 通知流 | `agent/status`、`tools/result`、`session/event` | 否 | UI、终端、监控、宿主回调 |

事实流必须可以脱离实时进程重放；干预流允许改变下一步行为，但不能偷偷改变已经提交的历史；通知流可以丢失，丢失后应从事实流重建。

## 2. 通知、接纳与持久化

UI 不能观察一个还没通过 Journal 校验的候选事件。单条事件和事务都要先在内存接纳，进入持久化协调器后再通知观察者。

`session/event` 可以证明内存已经接纳。要知道哪部分能在断电后恢复，还需比较持久化水位并核对检查点结果。通知失败不回滚已经接纳的事件。详见 [SessionStore](../../../packages/session/session-persistence/src/session-store.ts)和[持久化契约](../../design-docs/agent-plugin-runtime/agent-spec-session-core-persistence-separation.md)。

## 3. 干预点为什么用 Waterfall 和 Serial

- `agent/request`、`llm/stream`、`agent/request-error` 和工具执行前后等钩子使用 waterfall。返回值有各自的解释和校验方式。
- `agent/turn-stopping` 使用 serial。Loop 等待处理器完成，不读取继续或停止的决策。
- `llm/chunk` 和 `tools/result` 用于观察。要包裹执行过程，使用 `tools/execute` 的执行入口。不要用结果通知代替干预。完整签名和作用域见[事件 ABI](../../design-docs/agent-plugin-runtime/agent-spec-cordis-event-abi-and-eventhub-retirement.md)。

## 4. 这次重构踩到的陷阱

1. 只改事件字符串不够：relation validator、recovery、projection、测试 fixture 必须同时迁移，否则会出现“能写但不能恢复”的假成功。
2. 同一 Step 内，旧尝试由 `llm/retry` 结算，等待和新请求之间还有 `llm/retry-started`。新请求有自己的 `request/header` 和 `request/context`，不能为旧尝试再造一条助手消息。见[重试终态](../2026-07/20260705-streaming-llm-retry-layer-choice.md)。
3. `session/end-seed` 的 `lastSeq` 指向 seed 之前的最后事件，不能把它自己作为 lastSeq，否则恢复时边界会偏移。
4. `tool/recovery-outcome` 属于 recovery transaction；普通工具失败/拒绝应使用核心 `tool/result` 携带 status，避免破坏事务连续性。

## 5. 自检问题

1. 如果 UI 丢了所有通知，能否仅用 Journal 事件重建最终消息和工具状态？
2. 修改 `agent/request` 后，哪些字段在请求记录里，哪些只能通过测试中的最终发包验证？
3. 一个工具 body 已启动但进程崩溃，恢复逻辑如何区分“未开始”与“结果未知”？
