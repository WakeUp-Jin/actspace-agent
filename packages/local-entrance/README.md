---
description: "本机入口：外部引擎里的命令行回调 ActSpace 用的本机服务、口令和命令行。"
kind: "package-group"
---

# local-entrance

外部引擎（Claude Code、Codex）在自己的进程里通过 `actspace` 命令行回调 ActSpace。设计见[外部引擎 Agent](../../docs/design-docs/多智能体协作/agent-space-外部引擎Agent.md)。

## 包

| 包 | 角色 | 类别 | 默认 | 职责 |
| --- | --- | --- | --- | --- |
| `local-entrance` | 实现 | 库 | — | 本机入口服务与口令；目前只有空壳 |
| `actspace-cli` | 实现 | 库 | — | `actspace` 命令行；目前只有空壳 |
