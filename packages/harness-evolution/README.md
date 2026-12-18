---
description: "Harness 的演进：Host 级的选择与原地替换、评估、运行时统计、自进化调度，以及让 Agent 新增、修改、删除插件的仓库、检查构建、工具和 SDK。"
kind: "package-group"
---

# harness-evolution

Harness 是装配好的一组会话插件，每个名册 Agent 各有一份，没有归属 Agent 的会话用底座 `main`。这里的包让它能被安全地修改：`harness-repo` 是 Agent 改插件用的 git 仓库和共享契约，`plugin-manager` 把修改流程（开始、检查、审批、构建、应用、合并）接成五个工具，`harness-control` 管各份 Harness 的挂载（第一次用到时装，非底座的空闲 10 分钟后卸掉）、原地替换和空闲后生效，`harness-evaluation` 用 Harbor 对比当前版本和候选版本，`harness-engineer` 调度 Harness 工程师并提供「Harness 自进化」页用的服务，`harness-stats` 记录插件的运行时使用情况（给「Harness 统计」页和自进化用）。修改不一定要写代码：插件包可以只带 `context/`（对提示词、工具说明、Skill、规则等文本条目的追加或覆盖，也可以带 Skill），走同一条流程。生效时机有三种：工具插件的修改马上生效（当前这一轮的下一步），其它 Harness 插件和所有上下文文件的修改在没有对话运行时生效，Host 插件重启后生效；替换只有一种做法，原地替换。授权始终由 Host 掌握：一次修改只有用户批准后才会应用，没有 Agent 能自己启用修改的入口。

## 包

| 包 | 角色 | 类别 | 默认 | 职责 |
| --- | --- | --- | --- | --- |
| `harness-control` | 库 | 不在默认组合 | — | Host 级 Harness 挂载与替换服务：按启动器的选择挂载 `main`、原地替换（`applyInPlace`）、等空闲后替换（`onIdle`、`users`）、版本日志；Agent 运行时直接调用，提供 `harness.control` |
| `harness-engineer` | 实现 | 全局+会话 | 开 | Harness 工程师的调度、输入源（会话、统计、改进历史、上下文现状等）、提示词，以及「Harness 自进化」页用的服务；提供 `harness.evolution`（接口在 `shared` 的 `harness-evolution.ts`） |
| `harness-evaluation` | 实现 | 全局 | 开 | 用 Harbor 在容器里评估候选 Harness：当前版本和候选版本跑同一批题，判定通过、变差、未评估或评估不到；被动修改带 `replay` 时，在评估之后对挑出的历史会话各做一次单独的 Harbor 回放，由模型匿名比较两版轨迹，结果只作参考（`replay*.ts`）；提供 `harness.evaluation`（接口在 `shared` 的 `harness-evaluation.ts`） |
| `harness-repo` | 库 | 库 | — | 自写插件底座的共享契约（生效时机、失败、插件包、修改记录及其状态和触发、提交结果）、自进化设置文件的读写（`readEvolutionSettings`、`updateEvolutionSettings`）和插件包文件（`package.json`、`patch.yml`、`manifest.json`、`harness.yml`）的校验，错误带文件和行号；用 `yaml` 解析。还有上下文文件的提交检查（`context-review.ts`：路径对得上文本条目、`mode` 和 `base`、变量、覆盖冲突、常驻上限，用登记表的只读预览，不自己合并文本）和审阅内容里的上下文改动与改动种类 |
| `harness-stats` | 库 | 库 | — | Host 级运行时统计：通过挂载层观察口记录服务调用、监听、依赖与插件加载，按小时写入 `<dataRoot>/harness/stats/YYYY-MM.jsonl`；`core/runtime` 启动时直接创建，`ACTSPACE_HARNESS_STATS=0` 关闭 |
| `plugin-manager` | 工具 | 会话 | 开 | `harness_inspect`、`plugin_edit_start`、`plugin_edit_copy`、`plugin_edit_submit`、`plugin_edit_discard`：Agent 查看和修改插件；`harness_inspect` 的 `context` 查询返回文本登记表；`plugin_edit_submit` 的 `replay` 指定被动修改要回放的会话；`PluginEdits` 是 Host 一侧的修改流程（检查、构建、审批后应用并合并、等空闲或重启后收尾），只带 `context/` 的包也有产物、也走这条流程；提供 `tools.plugin-manager` |
| `plugin-sdk` | 库 | 库 | — | 自写插件用的 SDK：只转发现有包的服务键和类型（工具、工具钩子、循环钩子、通知、上下文来源、服务），没有模块级状态 |

## 包之间怎么连

```
会话 Harness 里：plugin-manager 插件（五个工具）
                        │ actspace.host.agent 的 pluginEdits 端口
Host 里：agent-runtime 懒打开 PluginEdits ──→ harness-repo（仓库、worktree、检查、合并）
                        └──────────────────→ harness-control（applyInPlace / onIdle）
harness-engineer（harness.evolution）──→ PluginEdits、stats-read-model、harness-evaluation
harness-evaluation ──→ harness-repo（设置），可选 Host 端口 actspace.host.model-connection
```

- `core/runtime` 的 `agent-runtime` 创建 `HarnessControl`，提供 `harness.control`；`PluginEdits` 在第一次用到时才打开（`pluginEdits()`），审批通过 `evolution-approval.ts` 的 `requestPluginEdit` 回到 Host；`harness-control` 自己的插件入口只在需要独立装配时使用。
- `plugin-manager` 插件是每个 Harness 里的代理：inject `tools.runtime`、`actspace.host.agent`，注册五个工具，调用转给 Host 的 `pluginEdits` 端口；Host 能力 `process`。包依赖 `harness-control`、`harness-repo`、`boot`、`bundle`。
- `harness-evaluation` 和 `harness-engineer` 是全局插件，都没有 Host 能力要求；两个包提供的服务接口、请求和结果类型都在 `@actspace/shared`，包里的 `./types` 只建服务键。
- `harness-stats` 只依赖 `cordis-adapter`（`HarnessMountObserver`）和 `shared`；`core/runtime` 的 `boot.ts` 创建 `HarnessStats`，把 `observeMount` 经 `actspace.host.agent` 交给 `harness-control`，每次挂载 Harness 时包装插件 ctx。Harness 插件拿不到它，自进化也改不到它。
- `harness-control` 依赖 `boot`（Harness 组合生命周期）、`composition`、`bundle`、`session-persistence-jsonl`。

## 入口与测试

- 插件开关保留完整包名，仅按修改名上限缩短临时名称的前缀。准备修改时明确拒绝，设置恢复原版本和禁用清单。进入应用、合并阶段后结果不明，保留已持久化的目标，启动时按目标重放。
- `harness-control/src/service.ts`、`selection-store.ts`、`startup.ts`；`plugin-manager/src/edits.ts`（修改流程）、`tools.ts`（五个工具）、`build.ts`（检查和构建）。包 README 见 [harness-control](harness-control/README.md)。
- 测试在各包 `src/test/`：`pnpm --filter @actspace/harness-control test`，其他包同理。

## 怎么扩展

- 新增一种 Agent 可用的演进工具：放进 `plugin-manager`（或新建 `harness-evolution/tool-<名>`），授权必须走 `PluginEdits` 的审批（`evolution-approval.ts` 的 `requestPluginEdit`），不要绕过。
- 想让某个包不在默认组合里单独装配：登记到 `PLUGIN_PACKAGES_OUTSIDE_DEFAULT` 并写明原因。通用步骤见[总地图](../README.md)。
