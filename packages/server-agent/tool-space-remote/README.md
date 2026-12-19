# @actspace/tool-space-remote

服务器上来访的 Space 成员使用的工具。设计见 [服务边界 V2-04 第 5 节](../../../docs/design-docs/架构优化/服务边界-V2-04-Space成员和审批.md)。

公开入口包括 `.`、`./manifest` 和 `./plugin`。

| 能力 | 入口 |
| --- | --- |
| 把 `message_agents`、`board_read`、`board_update` 和 `send_file` 转成 `member.message`、`board.read`、`board.update` 和 `file.send` 请求 | `tools.ts` |
| 核对当前任务、来访 Worker 和 Space 编号。系统段只含固定角色、行为和文件传输规则。当前任务的 Space 名称、说明、成员列表和自身信息写入 `space-info` 补充，看板通知写入 `space-board` 补充 | `context.ts`、`gate.ts` |
| 声明 Host 端口 `actspace.host.space-remote` 的 `online`、`call`、`snapshot` 和运行会话视图 | `port.ts` |

## 规则

- 工具名、说明和参数统一来自 `@actspace/tool-space/definitions`。`tool-space` 负责登记工具名，本机成员优先使用本机服务。未提供 Host 端口时，`tools.space.visitors` 查询不到执行器，上下文源不写入内容。
- 执行时按会话和当前运行编号取得原调用与绑定，核对会话头。排队中的下一条任务不会改变回程。Space 所在服务按认证来路、绑定、原调用和执行会话检查权限。
- 对方离线时发信进入发件箱，返回「对方不在线，已排队」。看板和文件立即失败。请求号由执行会话、原调用、运行和工具调用编号生成。
- 发文件前在执行工作区做快照。只在这次交付期间允许对端分块读该快照。确认丢失时查原交付编号，收到收据后再把库路径报告给模型。

## 测试

`pnpm --filter @actspace/tool-space-remote test` 覆盖执行器、路由、提示词和插件共存。构建相关包后，`node --test scripts/test/v2-member-tools.test.mjs` 用两端回环服务核对四个工具、双向文件、断点续传、丢确认和离线信重投。
