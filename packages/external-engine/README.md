---
description: "外部引擎：把本机的 Claude Code、Codex 做成名册里的 Agent，包括驱动接口和运行器。"
kind: "package-group"
---

# external-engine

名册里的 Agent 可以由本机的 Claude Code 或 Codex 驱动。设计见[外部引擎 Agent](../../docs/design-docs/多智能体协作/agent-space-外部引擎Agent.md)，执行计划见 `docs/exec-plans/active/20261207-external-engine-agent/`。

## 包

| 包 | 角色 | 类别 | 默认 | 职责 |
| --- | --- | --- | --- | --- |
| `engine-driver` | 实现 | 库 | — | 统一的引擎驱动接口，Claude Code 与 Codex 各一份驱动；目前只有空壳 |
| `engine-runner` | 实现 | 库 | — | 运行器：用驱动跑一轮引擎会话并写会话日志；目前只有空壳 |
