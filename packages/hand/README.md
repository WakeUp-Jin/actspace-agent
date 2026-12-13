---
description: "手：两个服务通过同一条连接借用工具，出借端直接执行。"
kind: "package-group"
---

# hand

服务器当「手」时提供工具清单、判断、执行、取消和取结果。连接插件按配对代次管理借用开关和权限上限。普通会话看连接开关，Space 协调者只看当前 Space 中切成手的默认成员。反向借用默认关闭。提供工具的一端需要装配手服务。

## 包

| 包 | 角色 | 类别 | 默认 | 职责 |
| --- | --- | --- | --- | --- |
| `hand-service` | 实现 | 全局 | 开 | 提供 `hand.service`：工具清单与摘要、`hand.evaluate`、`hand.call`（按 `callId` 去重）、取消、断线后的等待与作废、手会话的日志；只在 Host 给了 `actspace.host.hand` 端口时工作 |
| `tool-remote-hand` | 实现 | 会话 | 开 | 只注册 `remote_hand`。列服务、分页列工具、执行和分段读输出。按会话模式审批，断线只查原编号 |

## 包之间怎么连

- `hand-service` inject `session.runtime`、`agent.runtime`。执行时通过 `harness.control` 租用主 Harness，借它的 Tool Runtime、沙箱和文件访问规则；调用结束就释放租约，不挡着 Harness 换代。
- Host 端口 `actspace.host.hand` 由 `core/runtime` 的 `bootProfileRuntime` 在传了 `hand` 选项时发布，内容是工作区、基础执行环境、权限上限和不交出去的工具名。服务间调用按配对代次取当前上限。调用方通过连接插件提供的 `actspace.host.tools.remote-hand` 端口查询清单和发送请求。
- 连接插件把服务目录交给 `tool-remote-hand` 的 `availableTools`，只取支持 `agent` 模式的工具，排除 `remote_hand`。成员区、分页总数和工具不可借时的提示共用这份清单。
- `hand.evaluate` 给出判断编号和动作摘要，`hand.call` 复核动作及决定。人工审批和判断编号分别计时 3 小时。编号过期只在摘要相同时沿用及时的允许。重连用 `hand.result`，结果未知时不再执行。
- 完整输出成功保存才返回编号。`hand.readOutput` 核对原配对、调用方会话和调用编号，按 UTF-8 字节读取。
- 线上的方法和类型在 `util/shared` 的 `host-protocol`；`host/agent-host` 把 `hand.*` 方法转给 `hand.service`。

## 入口与测试

- `hand-service/src/plugin.ts`（装配）、`service.ts`（手服务）、`journal.ts`（手会话的记录员）、`port.ts`（Host 端口与权限上限）。
- 测试在 `hand-service/src/test/`：`pnpm --filter @actspace/hand-service test`。
- `tool-remote-hand/src/plugin.ts`（装配）、`actions.ts`（固定定义和动作分派）、`execute.ts`（执行和取回结果）；测试：`pnpm --filter @actspace/tool-remote-hand test`。

## 怎么扩展

不外借的工具，在 `core/runtime/src/plugin-catalog.ts` 对应的行上写 `handExcluded`，不要在这个包里写死工具名。通用步骤见[总地图](../README.md)。
