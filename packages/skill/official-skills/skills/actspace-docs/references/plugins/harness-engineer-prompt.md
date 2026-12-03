# 工程师提示词（`harness-engineer-prompt`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

只给 Harness 工程师的会话加系统提示词

| 项 | 值 |
| --- | --- |
| 条目 id | `harness-engineer-prompt`（`patch.yml` 里 `target` 写这个） |
| 分组 | 内核 |
| 装载位置 | harness |
| 插件 id | `actspace.harness-engineer-prompt` |
| 版本 | 0.1.0 |
| 源码 | `packages/harness-evolution/harness-engineer`（包 `@actspace/harness-engineer`） |
| 作用范围 | session |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `harness-engineer-prompt`

## 依赖的服务

- `context.texts`（必需）
- `session.runtime`（必需）
- `actspace.host.prompt`（必需）

## 注册的工具

没有。

## 谁依赖它

没有别的插件依赖它提供的服务。

## 改动何时生效

替换或停用这个插件：空闲后生效（没有对话在运行时原地替换）。原因：内核插件。
