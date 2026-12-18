# 插件编写（`plugin-manager`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

让 Agent 查看、新增、修改和删除插件

| 项 | 值 |
| --- | --- |
| 条目 id | `plugin-manager`（`patch.yml` 里 `target` 写这个） |
| 分组 | 工具 |
| 装载位置 | harness |
| 插件 id | `actspace.plugin-manager` |
| 版本 | 2 |
| 源码 | `packages/harness-evolution/plugin-manager`（包 `@actspace/plugin-manager`） |
| 作用范围 | session |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `tools.plugin-manager`

## 依赖的服务

- `context.texts`（必需）
- `tools.runtime`（必需）
- `actspace.host.agent`（必需）
- `actspace.host-writable-roots`（必需）
- `actspace.host-readable-files`（必需）

## 需要的 Host 能力

- `process`（必需）

## 注册的工具

- `harness_inspect`
- `plugin_edit_start`
- `plugin_edit_copy`
- `plugin_edit_submit`
- `plugin_edit_discard`

## 谁依赖它

没有别的插件依赖它提供的服务。

## 改动何时生效

替换或停用这个插件：空闲后生效（没有对话在运行时原地替换）。原因：插件编写插件自己。
