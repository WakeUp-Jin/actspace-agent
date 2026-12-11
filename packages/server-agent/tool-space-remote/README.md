# @actspace/tool-space-remote

服务器上的 Space 成员工具（设计见 `docs/design-docs/多智能体协作/agent-space-服务器Agent.md` 第 7、8、9 节）。

公开入口：`.`、`./manifest`、`./plugin`。

## 做什么

| 能力 | 入口 |
| --- | --- |
| 四个工具：`message_agents`、`board_read`、`board_update`（经电脑的 `space.message`、`space.board`、`space.boardUpdate`）和 `send_file`（先在工作区里做快照，再电脑调用 `space.receiveFile`，等待时间按文件大小放宽：60 秒加每 MiB 5 秒） | `tools.ts` |
| 上下文源：文件头带 `space`（角色 `worker`）的会话才有这四个工具，别的会话把同名工具滤掉；把这一轮 `spaceContext.system` 接在系统提示后，`notices` 作为补充 | `context.ts`、`gate.ts` |
| Host 端口 `actspace.host.space-remote`（`SPACE_REMOTE_HOST_PORT_ID`）的形状：`online`、`call`、`snapshot`、`turnContext` | `port.ts` |

## 规则

- 名字、说明、参数不在这里写，取自 `@actspace/tool-space/definitions`，和本机 Worker 同一份；这里只替换执行。
- 权限在电脑那头检查（成员只能改自己任务的状态、归档的 Space 不能操作）；这里只核对会话文件头，不信模型传来的身份。这些工具不要审批。
- 电脑不在线、没有回应用固定句子（`SEND_FILE_RESULTS`）回给模型；电脑回的错误原样转给模型。
- 没有这个 Host 端口（桌面端）什么也不登记，本机成员用 `tool-space`。服务器的种子照常装 `tool-space`（`space-tools`）：看到同一个 Host 端口时它只登记 `session_history`，四个 Space 工具归这里，两边不重名。
- 电脑回 `space.receiveFile` 的结果可以是库里的路径字符串，或带 `path` 的对象；工具把它接在「已发到电脑，在库里。」后面。

## 测试

`pnpm --filter @actspace/tool-space-remote test`：工具名与定义一致、转发的方法和会话、非成员会话拒绝、不在线和超时的固定句子、`send_file` 的快照与等待时间、上下文源按会话给工具和系统段；与 `tool-space` 同装时四个工具各一份、`session_history` 在（`seed-coexistence.test.ts`）。
