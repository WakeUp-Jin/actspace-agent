---
description: "外部引擎：把本机的 Claude Code、Codex 做成名册里的 Agent，包括驱动接口和运行器。"
kind: "package-group"
---

# external-engine

名册里的 Agent 可以由本机的 Claude Code 或 Codex 驱动。设计见[外部引擎 Agent](../../docs/design-docs/多智能体协作/agent-space-外部引擎Agent.md)，分流点在内核插件 `agent-factory`（`packages/core/runtime/src/harness/agent-factory-plugin.ts`）：会话所属的名册 Agent 有 `engine` 就交给运行器，驱动不可用时这一轮失败，不退回 ActSpace 的循环。

## 包

| 包 | 角色 | 类别 | 默认 | 职责 |
| --- | --- | --- | --- | --- |
| `engine-driver` | 实现 | 库 | — | 统一的引擎驱动接口，Claude Code 与 Codex 各一份驱动：找命令、取模型、开进程、事件流、审批、中断 |
| `engine-runner` | 实现 | 库 | — | 运行器：用驱动跑一轮引擎会话，按步写会话日志，处理信箱、插入、审批、停止和口令；也给插件形式的子会话包成四个方法 |
