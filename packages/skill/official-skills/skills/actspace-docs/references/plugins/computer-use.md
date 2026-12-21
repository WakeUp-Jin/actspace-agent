# 操控电脑（`computer-use`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

让视觉模型观察并操控你选定的 Mac 窗口，默认在后台操作

| 项 | 值 |
| --- | --- |
| 条目 id | `computer-use`（`patch.yml` 里 `target` 写这个） |
| 分组 | 工具 |
| 装载位置 | harness |
| 插件 id | `actspace.computer-use` |
| 版本 | 0.1.0 |
| 源码 | `packages/computer-use/tool-computer-use`（包 `@actspace/tool-computer-use`） |
| 作用范围 | session |
| 默认开启 | 否 |
| 用户可停用 | 是 |

## 提供的服务

- `tools.computer-use`

## 依赖的服务

- `tools.runtime`（必需）
- `session.runtime`（必需）
- `context.texts`（必需）

## 需要的 Host 能力

- `computer-use`（必需）
- `approval`（可选）

## 注册的工具

- `computer_use`

## 谁依赖它

没有别的插件依赖它提供的服务。

## 改动何时生效

替换或停用这个插件：下一步生效（原地替换）。原因：工具插件，原地替换。
