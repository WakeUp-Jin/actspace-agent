# AppContainer（`sandbox-appcontainer`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

在 Windows 上使用 AppContainer 隔离本地命令

| 项 | 值 |
| --- | --- |
| 条目 id | `sandbox-appcontainer`（`patch.yml` 里 `target` 写这个） |
| 分组 | 内核 |
| 装载位置 | harness |
| 插件 id | `actspace.sandbox-appcontainer` |
| 版本 | 0.1.0 |
| 源码 | `packages/sandbox/sandbox-appcontainer`（包 `@actspace/sandbox-appcontainer`） |
| 作用范围 | session |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

没有。

## 依赖的服务

- `sandbox`（必需）
- `actspace.host.sandbox`（必需）

## 需要的 Host 能力

- `process`（必需）

## 注册的工具

没有。

## 谁依赖它

没有别的插件依赖它提供的服务。

## 改动何时生效

替换或停用这个插件：空闲后生效（没有对话在运行时原地替换）。原因：内核插件。
