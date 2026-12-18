# PowerShell（`pwsh-tools`）

什么时候读：想知道这个内置插件做什么、提供和依赖哪些服务、谁依赖它、改它何时生效时。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

在 Windows 上运行 PowerShell 命令

| 项 | 值 |
| --- | --- |
| 条目 id | `pwsh-tools`（`patch.yml` 里 `target` 写这个） |
| 分组 | 工具 |
| 装载位置 | harness |
| 插件 id | `actspace.pwsh-tools` |
| 版本 | 2.0.0 |
| 源码 | `packages/shell/tool-pwsh`（包 `@actspace/tool-pwsh`） |
| 作用范围 | session |
| 默认开启 | 是 |
| 用户可停用 | 否 |

## 提供的服务

- `tools.pwsh-tools`

## 依赖的服务

- `tools.runtime`（必需）
- `actspace.host.background-tasks`（必需）
- `actspace.host.session`（必需）
- `sandbox`（可选）
- `actspace.host.process`（可选）

## 需要的 Host 能力

- `process`（必需）

## 注册的工具

- `pwsh`

## AppContainer 写回

在 AppContainer 中，`pwsh` 只有正常以 0 退出才回写副本中新增和修改的普通文件。非零退出、超时或取消时，结果会说明副本改动已丢弃，工作区未改变。

删除和重命名不会同步，原路径保留，改名目标不会写回。生成目录（如 node_modules、dist、coverage）整棵跳过并报告。其他新增和修改通过冲突检查后照常写回。写入失败时尝试回滚，无法恢复的路径会列在错误中。结果最多列出 10 个跳过项，改名显示为「原路径 → 新路径」。

## 谁依赖它

没有别的插件依赖它提供的服务。

## 改动何时生效

替换或停用这个插件：下一步生效（原地替换）。原因：工具插件，原地替换。
