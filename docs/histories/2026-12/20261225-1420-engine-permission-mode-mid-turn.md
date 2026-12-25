# 外部引擎一轮中途切换权限模式立即生效

## 用户诉求

Space 里的 Claude Code 成员正在跑一轮时，用户在审批托盘点了「完全权限」，会话已记录新模式，但同一轮之后仍反复弹审批，直到这一轮结束。

## 主要改动

- 引擎运行器不再只在一轮开始时读一次权限模式：引擎每次来问都按当时的模式处理，Claude Code 和 Codex 走同一处。
- 自动审批进行中或等待用户时模式变了，撤销请求并按新模式重来，沿用 ActSpace 自己工具的做法。
- 插件形式的引擎子智能体改读派出它的主会话的模式（子会话只在派出时抄一次）。

## 设计取舍

- 启动参数（沙箱档位）仍按启动时的模式，不重启进程；因此以完全权限启动的一轮，中途收紧到下一轮才生效。
- 成员审批正在等的请求不因切换撤销，与 Tool Runtime 一致。

## 未验证与遗留

- 已用真实的 Claude Code 和 Codex 在应用里各验过一轮：首次审批时切到完全权限，同一轮后面两条命令没有再问。
- `agent-factory-plugin.ts` 里的端口接线（含子会话读主会话模式）只有类型检查，没有运行时测试。

## 关键文件

- `packages/external-engine/engine-runner/src/turn.ts`
- `packages/external-engine/engine-runner/src/approval.ts`
- `packages/core/runtime/src/harness/agent-factory-plugin.ts`
