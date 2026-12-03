---
description: "外部订阅：把飞书、定时、GitHub、邮件、Webhook 的事件按订阅投进 Space，并管理来源账号。"
kind: "package-group"
---

# im

外部世界的消息进入 Space 的入口。`subscription` 管订阅、来源账号、提议和回复，来源包各自实现一种来源并向它登记；订阅不依赖任何来源的实现包。本目录的包现在是骨架，实现按[后端执行计划](../../docs/exec-plans/active/20261204-space-v1-backend/README.md)的 G、H 批填。

## 包

| 包 | 角色 | 类别 | 默认 | 职责 |
| --- | --- | --- | --- | --- |
| `subscription` | 服务 | 全局 | 开 | 订阅服务：订阅与来源账号存取（密钥只进不出）、来源登记、提议、事件落盘与投递、回复外部；提供 `im.subscription`，inject `space.service` |
| `im-feishu` | 来源 | 全局 | 开 | 飞书来源（`@larksuiteoapi/node-sdk`） |
| `im-schedule` | 来源 | 全局 | 开 | 定时来源（`croner` 算五段 cron 的下一次时间） |
| `im-github` | 来源 | 全局 | 开 | GitHub 来源 |
| `im-email` | 来源 | 全局 | 开 | 邮件来源（`imapflow` 收信、`nodemailer` 回信） |
| `im-webhook` | 来源 | 全局 | 开 | Webhook 来源 |

## 包之间怎么连

- 接口（`SubscriptionService`、`SourcePlugin`、`SourceHost` 等）在 `util/shared` 的 `space/subscription.ts`。
- 来源包 inject `im.subscription`，装载时经 `registerSource` 登记自己的 `SourcePlugin`；`subscription` 只认接口，不认来源包。
- `subscription` 把外部事件交给 `space.service` 的 `deliver` 投递（`space/` 目录的 `space` 包），`space` 反过来不依赖订阅。

## 入口与测试

- 各包 `src/plugin.ts`、`src/service.ts`（骨架）、`src/texts.ts`。
- 测试：`pnpm --filter "./packages/im/*" test`。

## 怎么扩展

新增一种来源：建 `packages/im/im-<名>`，实现 `SourcePlugin`（`kind`、`configSchema`、`start(host, signal)`，需要时 `send`、`test`），在 `plugin.ts` 里经 `registerSource` 登记，并按[新增一个插件](../README.md)登记进插件清单。通用步骤见[总地图](../README.md)。
