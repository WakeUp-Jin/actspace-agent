# Agent Journal 观测数据模型

> 当前 v2 Journal 观测边界。分析观测页面及专用 Analysis / Trace 投影和 IPC 已删除；本文保留公共 Journal、Context、Usage 与 Trajectory 的数据和安全边界。

## 目标

Journal 与公共投影需要稳定回答：

- 一次用户请求对应哪个 Agent Run；
- Agent Loop 内发生了多少 Turn 和 Step；
- 每次模型请求使用了什么 snapshot、route 和 model；
- 是否发生 retry、tool call、abort 或 recovery；
- usage、耗时和错误如何归属；
- 当前视图能否只凭 Session Journal 重建。

## 身份层级

```text
sessionId
└── agentRunId
    └── turnId
        └── stepId
            ├── requestId
            └── callId
```

- `sessionId`：持久 Session 身份；
- `agentRunId`：一次用户触发的主 Agent 运行；
- `turnId`：一次 `runTurn()` 的执行回合，可包含多次模型与工具迭代；
- `stepId`：该 Turn 中一次模型请求与其工具处理步骤；同一步的 retry 使用新的 requestId；
- `requestId` 标识一次模型请求尝试。重试重新分配 ID。`llm/stream` 钩子可以在实际分发前短路或抛错，因此单凭 ID 无法证明供应商已收到请求。
- `callId`：一次工具调用。

聊天兼容 DTO 仍可能把 `requestId` 映射为 `llmCallId` 展示。该名称只是 Host projection 兼容层，不能反向改变 Journal 的 request 身份。

## 数据来源

公共投影消费当前 Session 的：

```text
sessions/<sessionId>/journal.jsonl
```

关键事件：

- `turn/start`、`turn/end`；
- `step/start`、`step/end`；
- `request/header`、`request/system-prompt`、`request/tools`、`request/context`；
- `assistant/message` 与 `llm/retry-started`、`llm/retry`；流式片段只走实时通道，不进 Journal（旧会话的 `assistant/chunk` 只读兼容，见 [流式输出规范](../agent-plugin-runtime/agent-spec-live-assistant-stream.md)）；
- `tool/call`、[工具分发标记](../agent-plugin-runtime/agent-spec-dsh-event-model.md)（默认 `tool-workflow/run-start`）、`tool/result` 和 `tool/recovery-outcome`。
- `permission/asked`、`permission/decided` 等权限事实；
- `compaction/start`、`compaction/summary`、`surface/replaced`、`compaction/end`；
- `plugin/actspace.agent-service/task`、`run`、`queue` 记录接纳、调度和 Run 终态。

当前实现没有：

- `<session>/traces/<agentRunId>.jsonl`；
- Trace summary sidecar；
- 独立 Trace retention worker；
- 可删除而不影响分析重建的完整 request/response 副本。

因此“Session 是恢复事实、Trace 是可删除证据”的 v1 说法不适用于当前 v2。当前公共投影与 Session 共用同一 Journal 事实。

## Request 观测

逻辑请求在 dispatch 前冻结（[请求记录规范](../agent-plugin-runtime/agent-spec-request-record.md)）：`request/header` 与 `request/context` 每次写；`request/system-prompt`、`request/tools` 只在内容变化时写，某次请求生效的是 seq 不大于其 `request/context` 的最近一条。对话不再随请求复制，从对话事件重新拼出。合起来记录：

- system sections 与 model facts（渲染文本由它们推出）；
- tool definitions；
- contributor provenance；
- route、model、registration 和 adapter version；
- retry policy 与 request options；
- composition 与 host capability digest。

当前没有持久化 `llm/dispatch-started` 事件。Loop 在请求事实 checkpoint 后才调用 PreparedCall；仅凭已有请求快照，不能证明 Provider 已收到请求。崩溃后按未结束 Turn/Step 与 Run 恢复规则结算，不自动重放未知外部副作用。

## Usage 与 retry

- 每个 `requestId` 对应自己的 usage；
- retry 必须保留父请求、失败分类和新请求身份；
- Agent Run / Turn 汇总只能通过事件关联计算，不能覆盖单次 request 事实；
- provider 未返回的 token 或成本保持 unknown，不能补成伪精确值；
- Context token estimate 与 provider usage 分开显示。

## Tool 观测

工具投影状态按[Runtime 投影](../agent-plugin-runtime/agent-spec-runtime-projection.md)第 4、5 节区分 `running`、`completed`、`failed`、`denied`、`aborted`、`not-started` 和 `outcome-unknown`。等待审批、执行、收尾等是 `running` 下的阶段。恢复时保留未分发与结果未知的区别，避免错误重试。

公共投影通过 `callId` 关联 definition、args、dispatch、result、artifact 与 failure。模型输出、renderer detail 和 artifact 必须经过 Tool Runtime redaction 与 Projection allowlist，不能直接把 executor 原始对象透传到 UI。

## Projection

Host 使用 `packages/core/runtime/src/projection/durable-session.ts` 注册事实、Surface、工具和 request context；Client 在 `packages/client/client/src/sessions/` 分别生成 Chat、Trajectory、Tool Card 与 Usage 展示投影。专用 Agent Run / Turn 分析汇总与 Trace 读取投影已删除。

投影属于固定 renderer adapter，不属于插件前端。插件只能通过 manifest、service、event 和结构化 renderer hint 提供数据，不能向 renderer 注入任意 HTML / JS / CSS。

## 安全边界

- request snapshot 在写入前拒绝 secret-like 字段；
- Runtime Projection 对文本、错误、artifact 和 tool detail 执行白名单与截断；
- renderer 不接收 Journal 文件路径或任意文件读取权限；
- API Key、Authorization、Cookie、proxy credential、长 Base64 和签名 URL 不得进入 Journal；

## 失败与缺口

- Journal 损坏会同时影响 Session 恢复和 公共投影重建，因此 writer lease、repair 与 forensic copy 是当前可靠性重点；
- 当前不会保存 provider 原始 HTTP wire request / response；
- duration 与部分旧 UI 字段仍可能由 projection 近似或填默认值，必须在 UI 中避免伪装为 provider 精确事实；
- 长会话、真实 Electron 滚动和跨 provider 展示仍需要人工验收。

## 验收

- 给定同一份 Journal，Session、Context、Usage 与 Trajectory 投影结果确定；
- 同一 Agent Run 的 Turn、request、tool 和 retry 能通过 ID 完整关联；
- 进程中断后的已 dispatch request / tool 不会被误判为未执行；
- renderer 无需直接读取本地文件即可展示投影数据；
- 删除任何可再生 UI cache 不影响 Journal 与 公共投影重建；
- Journal 和 projection 中不出现明文凭据或未经限制的外部响应正文。
