---
description: "服务器 Agent：服务器当 Space 成员时，服务器这一边的 Space 工具，和电脑这一边跑它一轮的远程运行器。"
kind: "package-group"
---

# server-agent

服务器 Agent 是名册里「住在服务器上」的 Agent：电脑上的 Space 把任务发给它，它在服务器上用服务器的模型和工具做事，Space 的消息、看板和发文件经电脑执行（设计见 `docs/design-docs/多智能体协作/agent-space-服务器Agent.md`）。这个目录放它在服务器和电脑两边用到的包。

## 包

| 包 | 角色 | 类别 | 默认 | 职责 |
| --- | --- | --- | --- | --- |
| `tool-space-remote` | 实现 | 会话 | 开 | 服务器上的 Space 成员工具：`message_agents`、`board_read`、`board_update`、`send_file`，名字、说明、参数取自 `@actspace/tool-space/definitions`，执行经反向通道交给电脑；只在服务器的 Host 提供 `actspace.host.space-remote` 端口时登记；上下文源按会话文件头的 `space` 给工具，并把每轮的 `spaceContext` 接进系统提示和补充 |
| `remote-runner` | 实现 | 库 | — | 电脑这一边跑服务器成员的一轮：看连接、`sessions.create`、`tasks.submit`、`sessions.observe`，把服务器的事件按本机格式写进成员会话（断线按序号补抄、去重）、两步之间插入信箱的信、停止时取消远端那一轮、审批写成本机的等审批；电脑退出时不取消远端，重启后按记下的编号接着观察；`buildRemotePrompt` 给每轮的 `spaceContext`。服务器端口 `REMOTE_SERVER_PORT` 由桌面主进程提供 |

## 包之间怎么连

- 反向通道、文件快照和每轮 Space 上下文由 `host/agent-host` 提供：`HostDesk`（挂起、等电脑回答、60 秒超时、电脑不在线立即失败）、`HostArtifacts`（`files.reference` 的同一套检查）；`createSpaceRemoteHostPort` 把它们包成端口，由命令行的 Host 装配（`apps/cli/src/runtime-v2/host.ts`）按 `SPACE_REMOTE_HOST_PORT_ID` 登记。
- 线上的方法和类型（`desk.reply`、`desk.pending`、`files.place`、`desk-calls` 事件、`sessions.create` 的 `spaceMember`、`tasks.submit` 的 `spaceContext`）在 `util/shared` 的 `host-protocol`。
- 种子默认装 `space-remote`，同时不装本机的 `space-tools`（两者的工具重名）。

## 入口与测试

- `remote-runner/src/turn.ts`（一轮的执行，含重启接着观察）、`state.ts`（远程会话编号、已抄编号、被打断的轮）、`approval.ts`（审批镜像）、`prompt.ts`（`spaceContext`）；测试：`pnpm --filter @actspace/remote-runner test`。
- `tool-space-remote/src/plugin.ts`（装配）、`tools.ts`（四个工具的执行）、`context.ts`（上下文源）、`port.ts`（Host 端口的形状）、`gate.ts`（会话判断）；测试：`pnpm --filter @actspace/tool-space-remote test`。
