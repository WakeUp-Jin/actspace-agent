# 外部订阅（`subscription`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

把飞书、邮件等外部来源的事件按订阅投进 Space，并管理来源账号

| 项 | 值 |
| --- | --- |
| 条目 id | `subscription`（`patch.yml` 里 `target` 写这个） |
| 分组 | Host |
| 装载位置 | host |
| 插件 id | `actspace.subscription` |
| 版本 | 0.1.0 |
| 源码 | `packages/im/subscription`（包 `@actspace/subscription`） |
| 作用范围 | global |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `im.subscription`

## 依赖的服务

- `space.service`（必需）
- `actspace.host.subscription`（必需）
- `context.texts`（必需）

## 注册的工具

没有。

## 谁依赖它

- [`im-feishu`](im-feishu.md)：`im.subscription`（必需）
- [`im-schedule`](im-schedule.md)：`im.subscription`（必需）
- [`im-github`](im-github.md)：`im.subscription`（必需）
- [`im-email`](im-email.md)：`im.subscription`（必需）
- [`im-webhook`](im-webhook.md)：`im.subscription`（必需）

## 改动何时生效

替换或停用这个插件：重启应用后生效。原因：Host 插件，重启应用后加载。
