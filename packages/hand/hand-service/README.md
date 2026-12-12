# @actspace/hand-service

服务器当「手」的服务端：桌面端连上来之后，调用这台服务器上主 Harness 里的工具，不经过模型（设计见 `docs/design-docs/agent-plugin-runtime/agent-core-seed-and-hand.md` 第 7、8 节）。

## 做什么

| 能力 | 入口 |
| --- | --- |
| 工具清单：Harness 里注册了什么就交出什么，去掉 catalog 里 `handExcluded` 的；带整份清单的摘要、沙箱可用与否、工作区 | `HandService.tools()` |
| 工具清单变了通知 Host（Host 发 `hand-tools-changed`） | `HandService.onToolsChanged()` |
| 判断要不要问：走 Tool Runtime 自己的准入，只判断不执行 | `HandService.evaluate()` |
| 执行：桌面端已批准的调用，写手会话的日志；同一个 `callId` 只执行一次 | `HandService.call()` |
| 取消 | `HandService.cancel()`，结果是 `aborted` |
| 取回结果，或接上还在执行的那一次 | `HandService.result()` |
| 断线：执行中的调用等 30 秒，超过就作废成 `outcome-unknown` | `deviceDisconnected()` / `deviceConnected()` |

## 规则

- **权限上限先压后交。** 两个服务之间按本机为这代配对设置的 `permissionCeiling` 执行，初值为 `default`。判断和执行各读一次。派发前再核对开关和生效权限。直连设备沿用 Host 的上限。双方均为 `full-access` 时才以完全权限执行，其余情况由出借方按 `default` 判断。
- **反向借用。** 用户在拨号一端打开借用开关后，对端可以反向申请工具。对端不能以用户身份批准或授予会话权限。开关关闭后拒绝新请求，原调用仍可按配对、会话和调用编号取消。
- **桌面端的「已批准」当作审批结果。** `approved: true` 是一次性批准，带 `sessionGrant` 是「本会话允许」，服务器把这次选中的授权建议记在手会话里。
- **手会话。** 「设备 + 桌面会话」对应一个手会话（`hand_<32 位十六进制>`），不出现在会话列表里。同一回合同一步的并发调用共用一段 Turn 和 Step，结果按 `tool/call` 的顺序写。
- **执行环境。** 在主 Harness 的租约里执行，用它的 Tool Runtime、沙箱和文件访问规则；工作区用服务器配置里的那个。

## Host 端口

`actspace.host.hand`（`HandHostPort`）：工作区、基础执行环境、权限上限、不交出去的工具名。Host 没有给这个端口时，插件什么也不提供。

## 测试

`pnpm --filter @actspace/hand-service test`。用假的 Tool Runtime 覆盖清单、权限上限、判断、去重、取消、断线和手会话日志的顺序；对真实工具的覆盖在 `core/runtime` 的 `hand-seed.test.ts`。
