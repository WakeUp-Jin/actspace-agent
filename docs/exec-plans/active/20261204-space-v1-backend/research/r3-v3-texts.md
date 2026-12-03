# R3：V3 文本登记表的作用域（调查于 multe-agent-v1，main 4c5d1fff）

## 结论
- 登记表是**每个 Host/Profile 一份**，不是每套 harness、不是每会话，也不是模块级单例。同一个 Host 里所有会话、所有 Agent 共用这一份。
- 一份登记表里同一时间只有**一批**上下文文件生效（后注册的整批顶替前一批），所以现在的结构天然不支持「同时有多套互不影响的文本」。

## 1. 创建点和作用域
- 创建：`packages/context/context-texts/src/plugin.ts:5-7`，`apply(ctx)` 里 `provideService(ctx, CONTEXT_TEXTS_SERVICE, new ContextTextRegistry())`。每次插件挂载 new 一个，不是模块级变量。
- 挂在 Host 层：`packages/core/runtime/src/plugin-catalog.ts:109`，`context-texts` 的 `loaders: host`。Host 进程通过 `ProfileServices["context.texts"]` 取它（`packages/core/runtime/src/startup/profile-services.ts:35,52`）。
- 消费方（都是 `requireService` 取同一份）：agent-runtime-plugin.ts:65、agent-factory-plugin.ts:113、context-engine/plugin.ts:27、tool-runtime/runtime.ts:85、context-disclosure、context-compaction、context-runtime、context-background-tasks、harness-engineer、harness-evaluation。
- 默认文本：各插件 `ctx.effect(() => texts.register(entry))`（如 context-engine/plugin.ts:29、tool-runtime/runtime.ts:86、agent-runtime-plugin.ts:69），插件卸载时撤销。同 id 后注册的默认顶替前一个（`registry.ts:#defaults` 取 `.at(-1)`）。
- 登记表内部状态全在实例里：`#registrations/#batches/#view/#version`（registry.ts:11-17），没有模块级缓存。

## 2. 两条会话用不同 harness 能不能拿到不同文本
- 现在**不能**。一个 Host 同一时间只有一套 harness 生效（`agent-runtime-plugin.ts:130-142` 里 `pinnedHarness`/`launch` 选一套；改完 harness 是「空闲后重启 harness」，不是并存）。所有会话读同一个视图。
- 不是因为串了缓存，而是因为**根本只有一份**：
  - `registerBundles` 存进 `#batches`，`#refresh` 只取 `[...#batches.values()].at(-1)`（registry.ts:42-46,64）。第二个 context-files 实例注册会**整批顶替**第一个，不是合并；先注册的撤销时又会换回另一批。
  - 文本取用 `texts.get(id, variables)` 不带任何 agent/会话参数（registry.ts:104-107），调用方无法指定「我是哪个 Agent」。
  - 默认文本 `register` 也是按 id 全局唯一，两个 Agent 同 id 的默认（如 `tool/bash/description`）会互相顶替。
- 无模块级变量串扰：我扫了 context/* 和 tool-runtime，模块级只有常量集合（context-disclosure/paths.ts:14 的 OPAQUE_KEYS）和 `WeakMap<ContextSession,…>`（context-engine/supplements.ts:31，按会话对象，不串）。

## 3. 「上下文文件」从哪读
- 不是读仓库根目录。读的是**产物目录**：`homePath(dataRoot,"harnessArtifacts")` = `<dataRoot>/harness/artifacts/<artifactId>/context/...`（context-files/plugin.ts:15、32；路径常量 util/shared/src/home-layout.ts:35）。
- 产物来源：harness 仓库里 `bundles/<包名>/context/...`，提交后由 harness-repo 构建成产物，`composition.ts:152-167` 把「含 context/ 的包」写成 `context-files` 的 config `{bundles:[{name, artifactId}]}`（Host 写入，包不能自选路径）。
- 文件名到条目 id：`context-texts/src/files.ts:contextFilePathToEntryId`（路径必须以 `context/` 开头：`context/system.md`、`context/system/<段>.md`、`context/tool/<工具>/description.md`、`context/skills/<id>/SKILL.md`）。
- Skill 和全局规则**不在**登记表的文件读取路径里，是另一套：全局规则 `<dataRoot>/rules` 和 `~/.agents/AGENTS.md`（prompt/src/host-context.ts:92-93）、工作区 AGENTS.md（同文件 117）；Skill 扫 `<dataRoot>/skills`（skill/skill/src/discovery.ts:26-27）。它们按 Host 的 dataRoot/工作区读，与 harness 无关。包里的 `context/skills/` 才走登记表。

## 4. 改成按 Agent 子目录（agents/<agentId>/context/）要动的地方
1. 登记表加作用域：条目/批次按 agentId 分（registry.ts 的 `#registrations/#batches/#view`，`get/list/entry/snapshot/registerBundles/preview` 都要带 agentId；类型在 `@actspace/shared` 的 `ContextTextsService`）。或者每个 Agent 一个 `ContextTextRegistry` 实例，在 Agent scope 里 provide（当前只在 Host 提供一次）。
2. 所有调用方改成取「当前 Agent 的」登记表/视图：agent-factory-plugin.ts:113（createAgentFactory 一次性取 texts，要改成按 Agent 取）、context-engine/plugin.ts:27、tool-runtime/runtime.ts:85（工具说明、参数说明按 Agent）、context-disclosure/compaction/runtime/background-tasks、subagent 文本（agent-factory:136 附近 `createSubagentMessages`）。
3. context-files 插件：config 里 bundle 的定位改成 `agents/<agentId>/context`（plugin.ts:15、`readContextBundles` 的 `join(root, path)`），且每个 Agent 一份 config/一次挂载；`validate.ts` 的 config 形状要加 agentId。
4. harness-repo：composition.ts:152-167 按 Agent 生成 context-files 的 config；context-review.ts（提交检查）、`harness_inspect` 的 context 查询（harness-engineer）、harness-control/startup.ts 的 `operationBundle`/`context-files#host` 判断都假设「每个 harness 一个 context-files、按包名」。
5. 默认文本的 `register` 如果各 Agent 默认不同（例如 Worker 的提示词），要么每 Agent 重新注册一遍，要么视图层做「Agent 层覆盖全局默认」。
6. 注意：这个 harness 的重启模型是「整套 harness 换代」；每 Agent 独立生效意味着要决定改某个 Agent 的 context 是否只重建该 Agent（现在会重启整套 harness）。
