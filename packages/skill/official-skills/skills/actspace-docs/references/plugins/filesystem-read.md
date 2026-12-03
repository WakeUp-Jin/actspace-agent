# 读文件（`filesystem-read`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

读取工作区里的文件

| 项 | 值 |
| --- | --- |
| 条目 id | `filesystem-read`（`patch.yml` 里 `target` 写这个） |
| 分组 | 工具 |
| 装载位置 | harness |
| 插件 id | `actspace.filesystem-read` |
| 版本 | 2.0.0 |
| 源码 | `packages/fs/tool-fs-read`（包 `@actspace/tool-fs-read`） |
| 作用范围 | session |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `tools.filesystem-read`

## 依赖的服务

- `context.texts`（必需）
- `tools.runtime`（必需）
- `actspace.host.filesystem`（可选）

## 需要的 Host 能力

- `filesystem.read`（必需）

## 注册的工具

- `read_file`
- `list_directory`
- `present`

## 谁依赖它

没有别的插件依赖它提供的服务。

## 改动何时生效

替换或停用这个插件：下一步生效（原地替换）。原因：工具插件，原地替换。
