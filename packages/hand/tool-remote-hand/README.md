# @actspace/tool-remote-hand

借用另一台机器的工具。每个具备连接端口的 Harness 只注册一次 `remote_hand`，定义与在线服务、开关和工具清单无关。见[服务边界 V3-01](../../../docs/design-docs/架构优化/服务边界-V3-01-手.md)。

公开入口：`.`、`./manifest`、`./plugin`。

## 做什么

| 能力 | 入口 |
| --- | --- |
| `list` | 列当前会话能借的服务，含名字、稳定的 `shortId`、系统和在线状态。同名时按短标识选择。 |
| `list` 加 `server` | 返回工作目录和工具参数表。按 `offset` 和 `limit` 分页，默认每页 10 个，最多 50 个。 |
| `call` | 指定 `server`、`tool`、`args`，由对方检查参数、填默认值并评估权限。 |
| `read_output` | 指定 `server`、`id`，按字节 `offset` 和 `length` 读取留在对方的完整输出，下一段用返回的 `nextOffset`。 |

## 规则

- `actions.ts` 从会话身份和当前目录筛出服务。普通会话看本地启用的连接，Space 协调者只看本 Space 中切成手的默认成员。成员、子智能体以及第二跳都不能使用。入口能派发写操作，只在 Agent 模式提供，按互斥调用调度。
- `execute.ts` 用原配对、会话和调用号执行。对方要求审批时，Tool Runtime 仅在「替我审批」下先请模型审核。模型未批准或不可用时转人工，完全权限也必须按对方要求问人。人工期限从发问起算 3 小时。会话许可只提交给对方。
- `hand.call` 带判断编号、摘要和决定。仅编号过期且摘要相同时沿用按时给出的答复。复核发现动作变化就按新判断办理。断线后只用 `hand.result` 查询原调用，重连宽限期 30 秒，查不到就报告结果未知。中止用 `hand.cancel`。
- 借用结果附带来源 `origin`。列服务、列工具和读输出按普通工具行记录。

## Host 端口

`actspace.host.tools.remote-hand` 是可选端口。服务的连接插件提供 `RemoteHandPorts`，按配对代次发送请求，并在重连时通知等待结果的调用。没有端口时不注册工具。

## 测试

`pnpm --filter @actspace/tool-remote-hand test` 覆盖固定定义、作用域、分页、参数、审批日志、判断更新、超时、断线取回和取消。
