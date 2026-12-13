# 远端工具（`remote-hand`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

借用其他服务的工具

| 项 | 值 |
| --- | --- |
| 条目 id | `remote-hand`（`patch.yml` 里 `target` 写这个） |
| 分组 | 工具 |
| 装载位置 | harness |
| 插件 id | `actspace.tool-remote-hand` |
| 版本 | 1.0.0 |
| 源码 | `packages/hand/tool-remote-hand`（包 `@actspace/tool-remote-hand`） |
| 作用范围 | session |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `tools.remote-hand`

## 依赖的服务

- `tools.runtime`（必需）
- `actspace.host.tools.remote-hand`（可选）

## 注册的工具

- `remote_hand`

## 谁依赖它

没有别的插件依赖它提供的服务。

## 改动何时生效

替换或停用这个插件：下一步生效（原地替换）。原因：工具插件，原地替换。
