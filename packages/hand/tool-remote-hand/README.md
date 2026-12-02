# @actspace/tool-remote-hand

桌面端这一边的「手」：把连上的服务器的工具，在本机会话里注册成一组代理工具（设计见 `docs/design-docs/agent-plugin-runtime/agent-core-seed-and-hand.md` 第 7.2、7.3、7.5 节）。

公开入口：`.`、`./manifest`、`./plugin`。

## 做什么

| 能力 | 入口 |
| --- | --- |
| 代理工具的命名：`<前缀>__<原工具名>`；整名超过 64 个字符、或不是合法工具名的，不交给模型 | `naming.ts`（`checkProxyToolName`、`makeServerPrefix`、`splitProxyToolName`） |
| 代理工具的定义：参数格式、效果、并发属性、模式照搬服务器的，说明前面加「在哪台服务器上」 | `descriptor.ts`（`proxyDefinition`） |
| 对齐：服务器上线就注册；清单摘要变了只替换变了的；关掉「给本机会话使用」或连接被删就撤；离线满 60 秒撤，重连后加回 | `sync.ts`（`RemoteHandSync`） |
| 一次调用：`hand.evaluate`，要问就走本机的审批（卡上带 `origin`），通过后 `hand.call`；本机取消转成 `hand.cancel`；断线按 `callId` 用 `hand.result` 接回，30 秒内没接上是 `OUTCOME_UNKNOWN` | `execute.ts`（`executeRemoteCall`） |

## 规则

- **判断在服务器，决定在桌面。** 判断放在执行体里而不是权限契约里：权限契约拿不到会话 id 和调用 id，也带不了服务器给出的资源摘要和授权建议。因此自动审核模式下，远端的询问转人工审批（自动审核插件只接在 Tool Runtime 自己的准入流程上）。
- **子 Agent 没有审批能力。** 需要问的远端调用在子 Agent 里直接失败（`APPROVAL_REQUIRED`），和本机工具一致。
- **结果。** `denied`、`aborted`、`outcome-unknown` 都落成失败（带对应失败码）。服务器上的产物留在服务器，给模型的输出里换成一行文字说明；结果明细末尾带 `origin` 块（`{ serverId, serverName, tool }`），投影据此给工具行加服务器标签。
- **前缀。** 配对时由服务器名字生成（`makeServerPrefix`），之后不变；只含小写字母、数字、`-`，最长 16 个字符。

## Host 端口

`actspace.host.tools.remote-hand`（`REMOTE_HAND_HOST_PORT_ID`，可选注入）：`createPorts()` 返回 `RemoteHandPorts`（服务器列表与工具清单、变化通知、对某台服务器调 `hand.*`），`available()` 为 false 或没有端口时什么也不注册。端口由桌面端主进程提供（`apps/desktop/src/main/runtime-v2/`），背后是 `remote-hosts` 的连接目录；服务器上的 Host 不提供它。

目录里的 catalog 行带 `dynamicTools`：主 Agent 的形态放行它在运行时登记的所有工具。

## 测试

`pnpm --filter @actspace/tool-remote-hand test`：命名与截断、离线移除与重连加回、清单变化刷新、审批卡带 `origin`、断线接回与取消。
