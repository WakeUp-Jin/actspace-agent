---
description: "手：把一台服务器的工具交给连上来的桌面端调用，不经过模型。"
kind: "package-group"
---

# hand

服务器当「手」时提供工具清单、判断、执行、取消和取结果。连接插件按配对代次管理借用开关和权限上限。发起方的 `tool-remote-hand` 使用正向工具协议，反向请求由同一条连接交到手服务。提供工具的一端需要装配手服务。

## 包

| 包 | 角色 | 类别 | 默认 | 职责 |
| --- | --- | --- | --- | --- |
| `hand-service` | 实现 | 全局 | 开 | 提供 `hand.service`：工具清单与摘要、`hand.evaluate`、`hand.call`（按 `callId` 去重）、取消、断线后的等待与作废、手会话的日志；只在 Host 给了 `actspace.host.hand` 端口时工作 |
| `tool-remote-hand` | 实现 | 会话 | 开 | 桌面端把连上的服务器的工具注册成 `<前缀>__<工具名>` 代理工具：`hand.evaluate`、桌面审批（带 `origin`）、`hand.call`、`hand.cancel`、断线用 `hand.result` 接回；离线满 60 秒撤掉；只在桌面端提供 `actspace.host.tools.remote-hand` 端口时工作 |

## 包之间怎么连

- `hand-service` inject `session.runtime`、`agent.runtime`。执行时通过 `harness.control` 租用主 Harness，借它的 Tool Runtime、沙箱和文件访问规则；调用结束就释放租约，不挡着 Harness 换代。
- Host 端口 `actspace.host.hand` 由 `core/runtime` 的 `bootProfileRuntime` 在传了 `hand` 选项时发布，内容是工作区、基础执行环境、权限上限和不交出去的工具名。桌面端的 Host 不传，所以桌面端不提供手服务。
- 线上的方法和类型在 `util/shared` 的 `host-protocol`；`host/agent-host` 把 `hand.*` 方法转给 `hand.service`。

## 入口与测试

- `hand-service/src/plugin.ts`（装配）、`service.ts`（手服务）、`journal.ts`（手会话的记录员）、`port.ts`（Host 端口与权限上限）。
- 测试在 `hand-service/src/test/`：`pnpm --filter @actspace/hand-service test`。
- `tool-remote-hand/src/plugin.ts`（装配）、`sync.ts`（对齐与离线计时）、`execute.ts`（一次调用）、`naming.ts`、`descriptor.ts`；测试：`pnpm --filter @actspace/tool-remote-hand test`。

## 怎么扩展

不交给桌面端的工具，在 `core/runtime/src/plugin-catalog.ts` 对应的行上写 `handExcluded`，不要在这个包里写死工具名。通用步骤见[总地图](../README.md)。
