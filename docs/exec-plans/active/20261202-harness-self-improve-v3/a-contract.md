# A 契约和跨包接线（分工计划，Codex xhigh，批 0）

设计：[V3-02](../../../design-docs/自进化的方案设计/V3-02-上下文自进化-文本条目与上下文文件.md) 第 2、3、5、8 节，[V3-03](../../../design-docs/自进化的方案设计/V3-03-上下文自进化-修改流程-评估与页面.md) 第 3、4、6、7 节。调查：research/q2、q3、q4、q6 第 6 节、q7、q8 第 3、6、7 条、q9。

## 做什么

批 1 的四个包只改自己包的内部。所有跨包的东西在这里一次做完：类型、服务接口、inject、接线。做完以后整个仓库行为不变：登记表只返回默认文本，没有任何地方的文本被改写。

1. **新包 `packages/context/context-texts`。** 全局插件（`loaders: host`），提供服务 `context.texts`。
   - 接口：登记默认文本（id、模板文本、变量名、是否常驻、归属：内置还是用户文件）并返回撤销函数；按 id 和变量同步取最终文本；列出全部条目；取单个条目的详情；放入各个包的上下文文件并返回撤销函数；内容变化的订阅。接口要够 D 的 `harness_inspect`、提交检查和 G 的页面用（research/q6 第 6 节）。
   - 纯函数也放在这个包里，供 B、D 共用：上下文文件的解析（开头的 `mode`、`base`）、文本摘要（sha256 前 12 位）、条目 id 和文件路径的互转、`{{名字}}` 模板渲染、变量检查。
   - 最小实现：登记和按默认文本取值能用。上下文文件的合并、常驻上限、提醒留给 B，接口先定好，返回空。
   - 取值必须是同步的、查已经算好的表，因为工具结果的截断提示在热路径上。
2. **共用类型（`packages/util/shared`）。**
   - 改动种类：上下文、工具插件、辅助插件。
   - `PluginEditReview`：上下文改动一组（条目 id、方式、默认文本、最终文本、默认文本和最终文本的 unified diff、常驻长度变化）、改动种类、回放结果；同步改校验和截断函数（`pluginEditReviewProblem` 等）以及 `session-journal` 的 `core-codecs.ts`。diff 用 unified 格式，前端现有的 `UnifiedDiffLines` 能直接显示（research/q9 第 2 条）。
   - 评估：`EvaluationOutcome` 加可选的回放结果（每个会话：id、判定、理由、两条轨迹的位置、跳过原因）；评估入参加回放会话列表；`ModelConnectionPort` 加按模型取连接（research/q8 第 3、7 条）。同步改 `evaluationOutcomeProblem`。
   - 自进化页：`EvolutionEditSummary`、`EvolutionEditDetail`、`EvolutionHistoryEntry` 加改动种类；`EvolutionOverview` 加常驻用量和提醒列表。
   - 设置页：`PluginBundleItem` 加文本条目数、Skill 数。
   - 上下文面板：`ContextPanelEntry` 加"被哪个包、用什么方式改过"。
3. **引擎、循环和工具运行时的接口。**
   - `context-engine` 的 `types.ts`：`SystemSection` 加可选的条目信息（条目 id 和变量）；`ContextEngineOptions` 加登记表，并在 `toLlmInput` 里把它传给 `convertMessages`（多一个参数，C 用）。
   - `agent-loop`：`AgentLoopOptions` 加取文本的函数，`testing.ts` 的测试装配给默认值。
   - `tool-runtime`：运行时的构造选项加登记表；把它传到工具登记处（B 用）和输出截断处（C 用）。没传时用库自己的默认文本。
   - `background-tasks`：`BackgroundTaskRegistry` 的选项加取文本的函数。
4. **inject 和接线。**
   - 登记表加进 `DEFAULT_HARNESS_SHARED_SERVICES`（`core/runtime/src/harness/default-harness.ts`），同步改 `core/runtime/src/manifests.ts` 里 agent-runtime 的 injects（手写的第二份清单，research/q3 第 3 条）。
   - `plugin-catalog.ts` 加两行：`context-texts`（host，排在 `agent-runtime`、`desktop-app` 之前）和 `context-files`（harness，B 实现；这里只建包骨架：manifest、默认配置 `{ bundles: [] }`、空的 `apply`）。
   - 下面这些插件的 manifest 加 inject `context.texts`：`context-engine`、`prompt`、`context-rules`、`context-skills`、`context-runtime`、`context-background-tasks`、`context-disclosure`、`context-compaction`、`tools.runtime`、`auto-review`、`deep-search`、`image-inspection`、`subagent`、`tool-subagent`、`session-transcript`、`side-chat`、`english-learning`、`harness-engineer`、`harness-engineer-prompt`、`plugin-manager`、`harness-evaluation`、`desktop-app`、`tool-shell`、`tool-fs-read`、`tool-document`、`tool-background-tasks`。
   - `agent-factory-plugin.ts`：把登记表传给 `engine.create` 和 `AgentLoop`。
   - `agent-runtime-plugin.ts`：把取文本的函数传给 `BackgroundTaskRegistry`；`createPluginEdits` 加登记表的惰性取值，写法照评估服务（research/q6 第 2 条）。`plugin-edits-host.ts` 和 `PluginEditsOptions` 的字段一起加。
   - 评估插件 manifest 加 `llm.service`（回放判定用，research/q8 第 6 条）。

## 分两步交付

1. **先交接口。** 只写 `context-texts` 的类型、服务接口、纯函数和它们的测试，加上第 2 条的共用类型（不改校验）。写完停下，用 `hc send` 告诉主会话，等主会话看过回复再往下做。主会话会对照 V3-02 第 3、5 节和 research/q6 第 6 节检查接口够不够 B、D、G 用。
2. **再做其余的。** 校验、引擎和循环的接口、inject 和接线、装载测试。

写法照现有代码：全局插件照 `packages/context/context-engine` 的 manifest 和 `apply`；共享服务照 `DEFAULT_HARNESS_SHARED_SERVICES` 里已有的 `llm.service`；惰性取服务照 `plugin-edits-host.ts` 里评估服务的取法。

## 能改

- `packages/context/context-texts/`（新）、`packages/context/context-files/`（新，只建骨架）
- `packages/util/shared/src/`
- `packages/session/session-journal/src/core-codecs.ts`
- `packages/context/context-engine/src/types.ts`、`engine.ts` 里 `toLlmInput` 传参那一处
- `packages/core/agent-loop/src/` 的 options 类型和 `testing.ts`
- `packages/core/tool-runtime/src/` 的构造选项和传参（不改 `output-limits.ts` 的文本、不改登记逻辑）
- `packages/background-tasks/background-tasks/src/` 的选项类型
- `packages/core/runtime/src/`：`plugin-catalog.ts`、`manifests.ts`、`harness/default-harness.ts`、`harness/agent-factory-plugin.ts`、`harness/agent-runtime-plugin.ts`、`harness/plugin-edits-host.ts`
- `packages/harness-evolution/plugin-manager/src/edits.ts` 里 `PluginEditsOptions` 的字段声明（只加字段）
- 上面列出的各插件的 `manifest.ts`
- 以上的测试

## 不做

- 登记表的合并、常驻上限、提醒（B）。
- 任何默认文本的登记，任何文本常量的改动（B、C）。
- 只加字段、没有填值的类型，填值都在批 1。

## 验证

```sh
pnpm --filter @actspace/context-texts test
pnpm --filter @actspace/shared test
pnpm --filter @actspace/runtime test
pnpm --filter @actspace/agent-loop test
pnpm --filter @actspace/context-engine test
pnpm check:packages && pnpm check:plugin-catalog && pnpm check:service-access
pnpm typecheck
```

预期全部通过。新测试至少有：
- 模板渲染、变量检查、上下文文件解析（缺 `mode`、未知的 `mode`、覆盖缺 `base`）、摘要的单元测试。
- 一个装载测试：Host 启动后 `agent-runtime` 和 `desktop-app` 都拿到了 `context.texts`；会话里的引擎也拿到了。
- 现有的请求快照测试全部不变（行为不变的证据）。
