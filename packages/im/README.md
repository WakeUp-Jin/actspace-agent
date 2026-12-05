---
description: "外部订阅：把飞书、定时、GitHub、邮件、Webhook 的事件按订阅投进 Space，并管理渠道（飞书、邮件、GitHub 接入一次，选默认 Space，可按群、按仓库指定到别的 Space）。"
kind: "package-group"
---

# im

外部世界的消息进入 Space 的入口。`subscription` 管订阅、渠道、提议和回复，来源包各自实现一种来源并向它登记；订阅不依赖任何来源的实现包。已实现（见[后端 history](../../docs/histories/2026-12/20261205-0600-space-v1-backend.md)的 G、H 批），界面在桌面端。

## 包

| 包 | 角色 | 类别 | 默认 | 职责 |
| --- | --- | --- | --- | --- |
| `subscription` | 服务 | 全局 | 开 | 订阅服务：订阅与渠道（来源账号加默认 Space 和按群、按仓库指定）存取（密钥只进不出），渠道背后用托管订阅分流、来源登记、提议、事件落盘与投递、回复外部；提供 `im.subscription`，inject `space.service` |
| `im-feishu` | 来源 | 全局 | 开 | 飞书来源（`@larksuiteoapi/node-sdk`） |
| `im-schedule` | 来源 | 全局 | 开 | 定时来源（`croner` 算五段 cron 的下一次时间） |
| `im-github` | 来源 | 全局 | 开 | GitHub 来源 |
| `im-email` | 来源 | 全局 | 开 | 邮件来源（`imapflow` 收信、`nodemailer` 回信） |
| `im-webhook` | 来源 | 全局 | 开 | Webhook 来源 |

## 存在哪、谁调用

| 包 | 数据存在哪 | 谁调用 |
| --- | --- | --- |
| `subscription` | 订阅在 `<主目录>/spaces/<spaceId>/subscriptions.json`；渠道（无密钥）、各来源的游标和迁移标记在 `<主目录>/plugins/subscription/state.json`；收到的事件、投递和回复状态在 `events.jsonl`（只追加）；密钥不落在这些文件里，经 Host 端口 `actspace.host.subscription` 存进 `secrets.json` | 来源包（`registerSource`、`receive`）、`tool-space` 的 `reply_external`、`propose_subscription`、`space`（归档、恢复、删除时通知订阅）、桌面的订阅密钥适配（`settings/facades/subscription-secrets.ts`） |
| `im-feishu`、`im-email`、`im-github`、`im-schedule`、`im-webhook` | 来源自己的游标、端口等状态经 `SourceHost.state` 存，由订阅模块落盘 | 只有 `subscription`，按来源种类启动，每种一个运行实例 |

## 包之间怎么连

- 接口（`SubscriptionService`、`SourcePlugin`、`SourceHost` 等）在 `util/shared` 的 `space/subscription.ts`。
- 来源包 inject `im.subscription`，装载时经 `registerSource` 登记自己的 `SourcePlugin`；`subscription` 只认接口，不认来源包。
- `subscription` 把外部事件交给 `space.service` 的 `deliver` 投递（`space/` 目录的 `space` 包），`space` 反过来不依赖订阅。

## 入口与测试

- 各包 `src/plugin.ts`、`src/service.ts`、`src/texts.ts`（订阅模块把给模型看的文字登记到 `context.texts`）。每个包自己的 README 写各自的字段、限制和测试。
- 测试：`pnpm --filter "./packages/im/*" test`。

## 怎么扩展

新增一种来源：建 `packages/im/im-<名>`，实现 `SourcePlugin`（`kind`、`configSchema`、`start(host, signal)`，需要时 `send`、`test`），在 `plugin.ts` 里经 `registerSource` 登记，并按[新增一个插件](../README.md)登记进插件清单。通用步骤见[总地图](../README.md)。
