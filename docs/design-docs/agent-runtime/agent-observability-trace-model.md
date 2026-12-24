# Agent Journal 观测数据模型

公共 Journal、Context、Usage 与 Trajectory 的数据和安全边界。没有独立的 Trace 文件、Trace 摘要或专用的分析投影：公共投影与 Session 共用同一份 Journal 事实。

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

公共投影只消费 `sessions/<sessionId>/journal.jsonl`。事件词汇见[事件模型](../agent-plugin-runtime/agent-spec-dsh-event-model.md)，请求保存了什么见[请求记录规范](../agent-plugin-runtime/agent-spec-request-record.md)，流式片段只走实时通道、不进 Journal（[流式输出规范](../agent-plugin-runtime/agent-spec-live-assistant-stream.md)）。

没有持久化的 `llm/dispatch-started` 事件。Loop 在请求事实 checkpoint 后才调用 PreparedCall；仅凭已有请求快照，不能证明 Provider 已收到请求。崩溃后按未结束 Turn/Step 与 Run 恢复规则结算，不自动重放未知外部副作用。

## Usage 与 retry

- 每个 `requestId` 对应自己的 usage；retry 保留父请求、失败分类和新请求身份。
- Agent Run / Turn 汇总只能通过事件关联计算，不能覆盖单次 request 事实。
- provider 未返回的 token 或成本保持 unknown，不能补成伪精确值。
- Context token estimate 与 provider usage 分开显示。

## Tool 观测

工具投影状态按[Runtime 投影](../agent-plugin-runtime/agent-spec-runtime-projection.md)第 4、5 节区分 `running`、`completed`、`failed`、`denied`、`aborted`、`not-started` 和 `outcome-unknown`。等待审批、执行、收尾等是 `running` 下的阶段。恢复时保留未分发与结果未知的区别，避免错误重试。

公共投影通过 `callId` 关联 definition、args、dispatch、result、artifact 与 failure。模型输出、renderer detail 和 artifact 必须经过 Tool Runtime redaction 与 Projection allowlist，不能直接把 executor 原始对象透传到 UI。

## Projection

Host 使用 `packages/core/runtime/src/projection/durable-session.ts` 注册事实、Surface、工具和 request context；Client 在 `packages/client/client/src/sessions/` 分别生成 Chat、Trajectory、Tool Card 与 Usage 展示投影。

投影属于固定 renderer adapter，不属于插件前端。插件只能通过 manifest、service、event 和结构化 renderer hint 提供数据，不能向 renderer 注入任意 HTML / JS / CSS。

## 安全边界

- request snapshot 在写入前拒绝 secret-like 字段；
- Runtime Projection 对文本、错误、artifact 和 tool detail 执行白名单与截断；
- renderer 不接收 Journal 文件路径或任意文件读取权限；
- API Key、Authorization、Cookie、proxy credential、长 Base64 和签名 URL 不得进入 Journal；

## 缺口

- Journal 损坏会同时影响 Session 恢复和公共投影重建，所以 writer lease、repair 与 forensic copy 是可靠性重点。
- 不保存 provider 原始 HTTP wire request / response。
- duration 与部分旧 UI 字段可能由 projection 近似或填默认值，UI 不能把它们显示成 provider 精确事实。
