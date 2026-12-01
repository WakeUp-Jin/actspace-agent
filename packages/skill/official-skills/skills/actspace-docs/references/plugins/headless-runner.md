# 命令行运行（`headless-runner`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

在命令行和脚本里运行 Agent

| 项 | 值 |
| --- | --- |
| 条目 id | `headless-runner`（`patch.yml` 里 `target` 写这个） |
| 分组 | Host |
| 装载位置 | host |
| 插件 id | `actspace.headless` |
| 版本 | 0.1.0 |
| 源码 | `packages/host/headless`（包 `@actspace/headless`） |
| 作用范围 | global |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `headless.runner`

## 依赖的服务

- `actspace.host.headless`（必需）
- `session.runtime`（必需）
- `agent.runtime`（必需）

## 需要的 Host 能力

- `headless`（可选）

## 注册的工具

没有。

## 登记的事件类型

- `headless/started`
- `headless/completed`
- `headless/failed`

## 谁依赖它

没有别的插件依赖它提供的服务。

## 改动何时生效

替换或停用这个插件：重启应用后生效。原因：Host 插件，重启应用后加载。
