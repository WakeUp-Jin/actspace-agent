---
description: "来访 Agent 在执行服务使用的 Space 工具和提示。"
kind: "package-group"
---

# server-agent

Space 在另一台服务上时，执行服务按会话绑定和当前任务确认身份。完整会话只存执行服务，Space 所在服务按调用号收结果和用量。见 [V2-04](../../docs/design-docs/架构优化/服务边界-V2-04-Space成员和审批.md)。

## 包

| 包 | 角色 | 类别 | 默认 | 职责 |
| --- | --- | --- | --- | --- |
| `tool-space-remote` | 实现 | 会话 | 开 | 给来访成员提供发信、读看板、改看板和发送文件的执行器，任务上下文生成每轮提示 |

## 包之间怎么连

- `tool-space` 统一登记工具名，本机成员按本机 Space 执行，来访成员通过 `actspace.host.space-remote` 发回所属服务。发送消息可以离线排队，其他工具离线直接报告失败。
- `session.runtime` 从正在运行的任务取出调用，续跑沿用原任务的调用上下文。上下文源用所属 Space 的成员名单和通知摘要生成提示，排队的下一次调用不会覆盖这一轮。

## 入口与测试

- `tool-space-remote/src/plugin.ts`（装配）、`tools.ts`（四个工具的执行）、`context.ts`（上下文源）、`port.ts`（Host 端口的形状）、`gate.ts`（会话判断）；测试：`pnpm --filter @actspace/tool-space-remote test`。
