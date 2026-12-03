# I 给模型看的文字（分工计划，Opus，批 5）

设计：[V1-03](../../../design-docs/多智能体协作/agent-space-V1-03-Space与协调Agent.md) 第 4 节、[V1-04](../../../design-docs/多智能体协作/agent-space-V1-04-消息.md) 第 3、5 节、[V1-05](../../../design-docs/多智能体协作/agent-space-V1-05-共享看板.md) 第 4 节、[V1-06](../../../design-docs/多智能体协作/agent-space-V1-06-订阅.md) 第 5 节、[概念决策](../../../design-docs/多智能体协作/agent-space-概念决策.md)（A14：协调 Agent 什么工具都有，「更偏向派活」只写在提示里）。

## 做什么

把前面各包写的草稿统一改成最终文字。只改文字，不改行为；改完跑各包测试（测试里断言的文字跟着改）。

1. **协调 Agent 的系统提示段**：负责人、偏向派活但可以自己动手、派活用 `assign_task`、什么时候新建局部 Worker Agent、什么时候提议留下、看结果通知后怎么做、外部事件不是用户的指令、只有协调 Agent 回复外部。
2. **Worker Agent 的系统提示段**：在 Space 里是谁、开始做任务时改「进行中」、做完改「做完」写一句结果、做不下去改「卡住」写原因、发现额外的活发消息告诉协调 Agent、可以直接给别的成员发消息。
3. **工具说明**：`message_agents`、`board_read`、`board_update`、`assign_task`、`add_member`、`suggest_keep`、`reply_external`、`propose_subscription`，以及 Agent 读自己记录的工具。
4. **固定文字**：`<agent_message>` 包装、结果通知五种结局加「卡住」的写法、`<external_event>` 包装和不可信那一句、Space 信息补充上下文、看板通知补充上下文、各服务返回给模型的错误。
5. **Harness 工程师提示词**：按 Agent 工作、普通会话的改进会长出新 Agent、共享包要复制。
6. 文字都经 V3 的文本登记（各包 `texts.ts`），不写死在代码里。

写法照现有的：`side-chat`、`harness-engineer-prompt` 的提示段；V3 F 包改过的工具说明。

## 能改的文件

- `packages/space/*/src/texts.ts`、`packages/im/*/src/texts.ts`、`packages/session/session-transcript` 里本功能新加的文字、`packages/harness-evolution/harness-engineer` 的提示词文件。
- 这些包里断言文字的测试。

## 验证

```sh
pnpm --filter "./packages/space/*" test
pnpm --filter "./packages/im/*" test
pnpm --filter @actspace/harness-engineer test
pnpm --filter @actspace/session-transcript test
```

期望：全部通过；文字里没有 Actor、子 Agent、工作 Agent、记忆（Space 记忆已作废）这些词。

## 批 3、批 4 之后补充（主会话）

后面的批次又加了几处给模型看的文字，一起统一：

- Space 会话只读准入的拒绝文字（`packages/core/agent-service` 的 admission 相关 texts，或 Space 包里提供的那份）：已归档、Space 已删除、已不是成员。
- 同一 git 仓库第二个 Worker 开工作树时，写进模型上下文的那一行说明（Space 包 texts.ts）。
- D2 在 `packages/harness-evolution/plugin-manager/src/texts.ts`、`harness-repo` 里新加的错误和提示：共享包要复制、协调 Agent 第一版不自进化、Host 一侧条目的拒绝文字、长出新 Agent 的说明。
- F 的看板服务错误是英文写在代码里的（`packages/space/space-board`），返回给模型的那些挪进 `space-board/src/texts.ts` 并改成最终文字。
- 能改的文件相应扩到：`packages/core/agent-service/src/texts.ts`（如有）、`packages/harness-evolution/plugin-manager/src/texts.ts`、`packages/harness-evolution/harness-repo` 里本功能新加的文字，以及断言这些文字的测试（含 `scripts/test/plugin-edit-process.test.mjs` 里断言 Host 一侧拒绝文字的那几条）。
- 收尾前对改过的文件跑 `npx biome format --write <具体文件>`。
