# @actspace/remote-runner

远程运行器：服务器 Agent 在 Space 里当成员时，电脑上这一轮怎么跑。把任务发到服务器、订阅服务器上的会话，把它的事件按本机格式一步一步写进本机成员会话的日志。设计见[服务器上的 Agent 进 Space](../../../docs/design-docs/多智能体协作/agent-space-服务器Agent.md) 第 6、10、11 节。

公开入口：`runRemoteTurn`（一轮）、`buildRemotePrompt`（每轮带过去的 Space 上下文）、`ApprovalMirror`、`remoteSessionOf` / `remoteSessionIdFor` / `isMemberRemoteSessionId`（本机会话对应的服务器会话）、`REMOTE_SERVER_PORT`（Host 服务键，桌面主进程提供 `RemoteServerPort`）。

| 文件 | 内容 |
| --- | --- |
| `turn.ts` | 一轮的主流程包括检查连接、取输入、固定编号 `spm-<本机会话号>` 建服务器会话、`sessions.update` 带权限模式、`sessions.observe` 订阅、`tasks.submit`（`submissionId` 用这一轮编号，带 `spaceContext`）、按本机格式重写事件、两步之间取信箱和插入（提交后 `designate` 给正在跑的那一轮）、停止（`stop` 后等 10 秒，未确认报告失败）、断线后保持等待、连回来补写 |
| `approval.ts` | 服务器上的审批在本机会话里写「等审批」，走现有审批通道（请求带服务器标签，只有同意这一次和拒绝），决定转给服务器；服务器先决定了就撤掉本机的等待并照写「已决定」 |
| `prompt.ts` | `spaceContext.system`：Worker 角色文字、一句固定的话（在服务器上、看不到电脑上的文件、给电脑文件用 `send_file`）、Space 说明和成员名单；看板通知内容变了才给，「给过什么」的记录由调用方持有 |
| `state.ts` | 服务器会话编号写在这一轮 `request/header` 的 `remote` 字段，续接时读回；已写进本机的服务器步骤、消息、调用、审批编号的增量投影，补写按它去重 |
| `format.ts` | 任务内容转文字、助手消息的文字块、断线类错误的判断 |

本机的写法：一轮开始和结束本机自己写；步骤、回复、工具调用和结果、用量照服务器的写，沿用服务器的步骤、请求、消息、调用编号，轮次编号和 Run 编号用本机的；请求头多一个 `remote`；请求详情（上下文快照、系统提示、工具清单）、压缩记录、服务器自己的插件事件不写。去重按服务器日志序号和这些编号，断线补写和重复到达都不会重写。

不在这里的：服务器上的插件（`tool-space-remote`）、桌面主进程里的连接、反向通道和审批路由（`apps/desktop/src/main/remote-hosts`）、跑一轮前的分流（`core/runtime` 的 `agent-factory-plugin`）。

验证：`pnpm --filter @actspace/remote-runner typecheck`、`pnpm --filter @actspace/remote-runner test`。

## 重连和重启

在发出任务前持久化目标会话和提交号。丢失回执只按原提交号查询，确认未接纳后才允许以相同编号发出。重启后接续观察，按原任务和续跑链取结果。已镜像的内容按编号去重。

待观察的提交按本地续跑任务号保留。调序后即使另一轮先开始，取消仍只核对原任务和其插入。重复停止可以在重连扫描前重试。

首发前崩溃时，代理从调度日志中取回原编号和已领取输入。中途插入也先写意图，重连后逐项核对。`stop.ts` 只对属于该次提交、插入及续跑链的远程任务请求取消。持久化停止后禁止补交，超时报告尚未确认，重连时即使本地已暂停也可核对停止结果。

恢复首发时，读取描述、建会话、更新权限和订阅期间的断线都等重连后继续。插入若与主任务共用一轮，跟随该轮的续跑链。观察与停止核对都要看到服务器暂停且三次续跑均中断，才认定自动恢复已用尽。快照不完整时继续核对。
