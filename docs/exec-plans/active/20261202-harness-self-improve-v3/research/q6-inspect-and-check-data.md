# Q6：harness_inspect 的 context 查询项与提交检查的数据通道

只读调查。路径均相对仓库根；`PM` = `packages/harness-evolution/plugin-manager/src`，`RT` = `packages/core/runtime/src`。

## 1. harness_inspect 现在的实现链

调用链（从模型到数据）：

1. 模型调用 `harness_inspect`。工具定义在 `PM/tools.ts:24-34`，说明和 inputSchema 都写在这里；查询项清单是 `PM/tools.ts:20` 的 `QUERIES`（5 项）。
2. `PM/tools.ts:88-94` 的 `parseInspectInput` 校验入参。第 91 行校验 query 是否在 QUERIES 里；第 92 行限制 `plugin` 只能和 `query:"plugins"` 一起用。
3. `PM/plugin.ts:66-72` 的 `run()` 调 `port.inspect(parseInspectInput(args), context)`。`port` 来自 `PM/plugin.ts:34-35`：`getService(ctx, PLUGIN_EDITS_HOST_VIEW).pluginEdits`。该视图是 `serviceView(ACTSPACE_SERVICE_IDS.hostAgent)`（`PM/plugin.ts:23`），也就是 `actspace.host.agent`。
4. 端口类型 `PluginEditsPort` 在 `PM/plugin.ts:13-19`。`inspect(input, context)` 返回 `InspectResult`。
5. Host 侧：`AgentRuntimeHostPort.pluginEdits`（`RT/harness/agent-host-port.ts:55-57`）由 `RT/startup/boot.ts:206-211` 用 `createPluginEditsPort(...)` 填入。
6. `createPluginEditsPort`（`RT/harness/plugin-edits-host.ts:120-127`）里 `inspect: async input => (await edits()).inspect(input)`。**这里丢掉了 context，只传 input**。
7. `edits()` 是 `getService(runtimeContext, AGENT_RUNTIME_SERVICE).pluginEdits()`（`boot.ts:207-210`）。它指向 `AgentRuntimeService.pluginEdits()`（`RT/harness/agent-runtime-plugin.ts:52-56`），首次使用才 `open()`。
8. 实际执行在 `PluginEdits.inspect`（`PM/edits.ts:168-205`）：
   - 169 行：`plugin` 只能配 `plugins`。
   - 175-195 行：概览。
   - 196 行：`entries` 返回 `harness.running()?.entries`。
   - 203 行：default 分支的报错文案，里面列了五个查询项，需要同步加 `context`。
9. 返回类型：`PM/inspect-types.ts:8-9`（`InspectQuery` 和 `InspectInput`）和 110 行的 `InspectResult` 联合类型。该文件头部注释（第 5-6 行）要求保持"只有类型"，因为插件副本不能拉 Host 模块。`context` 视图的类型也要放这里，不能 import 登记表的实现包。
10. `PM/tools.ts:212-214` 的 `inspectOutput` 原样输出，不做裁剪。

`PluginEdits` 由谁创建、能拿到什么：

- 创建：`createPluginEdits(runtime, options)`（`RT/harness/plugin-edits-host.ts:84-114`）。
- 调用点：`RT/harness/agent-runtime-plugin.ts:140-165` 的 `#openPluginEdits`，在 `initialize(ctx)` 里定义。**这里的 `ctx` 是 Host 的 cordis 上下文。**
- `PluginEditsOptions`（`PM/edits.ts:43-77`）给了 PluginEdits 的东西：
  - `harness: { running, applyInPlace, users, onIdle, startup }`，对应 `harnesses.*`（`plugin-edits-host.ts:96-102`）。
  - `running()` 返回的是 `HarnessControl.running()`（`harness-control/src/service.ts:169`），即 `main` 的 `ResolvedComposition`。里面有 `entries`、`manifests` 等组合数据，**没有任何服务实例**。
  - `base()`（内置组合加产物）、`compatibility`（Host 服务、共享模块）、`timing`、`builtin`（插件源码目录和内置清单）、`sharedModules`、`evaluation`（见第 2 节）。
- 结论：`PluginEdits` 现在拿不到运行中 Harness 的"服务实例"，只拿到组合描述。登记表数据必须由 Host 新增一个入口传进来。

## 2. Host 取运行中全局插件服务的先例

最近的先例是评估服务 `harness.evaluation`，它在**同一个创建点**注入 PluginEdits：

- `RT/harness/agent-runtime-plugin.ts:149-156`：`evaluationService: async () => { for(;;){ const service = getService(ctx, HARNESS_EVALUATION); ... } }`。这是惰性取法：每次调用时才 `getService`，找不到就轮询等待（最多 `EVALUATION_STARTUP_WAIT_MS`），因为全局插件的加载顺序晚于 Runtime。
- `HARNESS_EVALUATION` 键定义在 `agent-runtime-plugin.ts:27`。
- 经 `CreatePluginEditsOptions.evaluationService`（`plugin-edits-host.ts:42-43`）传入，再装进 `PluginEditsOptions.evaluation.service`（`PM/edits.ts:79-85`，使用处在 `edits.ts:691-693`）。

其他先例：

- 桌面端按 id 取 Profile 服务：`apps/desktop/src/main/runtime-v2/profile-service.ts`（`profileService(profile, id)`），用法在 `runtime-registry.ts:170`（`stats.read-model`）和 `:529`（`harness.evolution`）。可取的 id 白名单是 `RT/startup/profile-services.ts:19-30` 的 `ProfileServices`。`context.texts` 要在桌面端或 CLI 直接取时，才需要加进这张表。
- Host 全局插件内部取：`harness-engineer/src/plugin.ts:34-41` 用 `getService(ctx, STATS_READ_MODEL_SERVICE)`、`getService(ctx, HARNESS_EVALUATION_SERVICE)`、`runtime.pluginEdits()`。
- Harness（会话）插件取 Host 全局服务：靠共享服务名单加 manifest `injects`。
  - 名单：`RT/harness/default-harness.ts:38-43` 的 `DEFAULT_HARNESS_SHARED_SERVICES`，里面已有 `stats.read-model`、`session.runtime`、`agent.registry`。
  - 使用：`packages/stats/stats-read-model/src/tools.ts:24-27`（`inject = ["tools.runtime","stats.read-model"]`，`getService(ctx, STATS_READ_MODEL_SERVICE)`）。
  - 另有 `RT/manifests.ts:40` 里 Runtime 自己的 injects 列表。

对 `context.texts` 的含义：

- 它是全局插件（V3-02 第 8.1 节）。Host 侧取用走评估服务的写法最顺：给 `CreatePluginEditsOptions` 加一个 `contextTexts?: () => ContextTextsService | undefined`，在 `agent-runtime-plugin.ts:141-160` 里用 `getService(ctx, CONTEXT_TEXTS)` 填，惰性取。
- 登记工具说明的 `tool-runtime` 是 Harness 侧插件，要往全局登记表写，所以 `context.texts` 要加进 `DEFAULT_HARNESS_SHARED_SERVICES`，并在 tool-runtime 的 manifest 里 inject。这与 `stats.read-model` 同类。
- 上面这几处都要把 `context.texts` 的服务键和类型放进一个轻量类型包。PluginEdits 所在的 plugin-manager 不应依赖 context-texts 的实现（`inspect-types.ts` 的约束）。

## 3. 提交检查时的数据来源

先看检查现在对候选做了什么。`PluginEdits.#submit`（`PM/edits.ts:377-395`）的顺序是 prepare（commit、sync、check、算生效时机、做审阅）→ 批准 → build → apply → merge。**检查发生在批准和构建之前，候选没有挂载，也没有构建产物。**

`#check`（`PM/edits.ts:800-815`）依次做：

1. `readRepoAt(branch)`：读目录结构。
2. `resolveComposition`（不带 artifacts）：对每个插入或替换的插件用 `previewArtifact` 当占位产物。`previewArtifact` 在 `packages/harness-evolution/harness-repo/src/composition.ts:99-100` 附近，注释写明"Holds only the manifest"，`artifactId` 是 `preview:<name>`，`files` 为空。
3. 对每个有插件操作的包，`checkImports`（TS AST 静态检查，`PM/build.ts:48`）和 `checkTypes`（`build.ts:102`）。
4. `checkComposition`（`harness-repo/src/composition.ts:191-`）：把补丁应用到内置组合上，检查服务有无提供者、工具名冲突（工具名取自清单，`composition.ts:235-242`）、契约和能力兼容。

结论：**检查阶段对候选只做静态检查和清单级组合计算，不加载任何插件代码，也不挂载。** 真正的 `buildBundle`（`build.ts:143`，`ts.transpileModule`）在批准之后的 `#build`（`edits.ts:481-`），同样不执行代码。

另有一个限制：`previewBundles`（`edits.ts:874-876`）只检查有 insert 或 replace 的包。V3-03 第 8 节已把"只有 `context/` 的包也要检查、构建"列为改动项。

两种来源的对比：

| | (a) 运行中的 `context.texts` | (b) 对候选做 dry-run 预览 |
|---|---|---|
| 默认文本、摘要 | 有，且与包无关（默认文本不随包变） | 现有流程没有这一步，要新写 |
| 条目是否存在 | 对当前版本成立 | 需要在预览里重建一份登记表 |
| 可用变量 | 登记时声明，直接读 | 同上 |
| 常驻用量 | 读当前用量，再加候选新文件的长度 | 需要算候选全部上下文文件 |
| 候选里新增的工具说明 | 没有 | 只能从候选源码里取，见下 |
| 实现代价 | 小：加一个 Host 端口，同步读 | 大：要新建一套不挂载的登记流程 |

**判断：(a) 更现实。** (b) 与现有检查"不运行插件代码"的原则相冲突，工作量大，收益只在"候选新增工具说明"这一小块。

"候选里新增的工具"的说明怎么拿：

- 清单 `CustomPluginManifest.contributions.tools` 只是 `string[]`（`harness-repo/src/contracts.ts:38`）；内置清单同样是工具名列表（例如 `packages/fs/tool-fs-read/src/manifest.ts:14`）。**清单里没有 description，也没有参数说明。**
- 说明只存在于插件代码的 `tools.register({definition:{description,...}})` 调用里（例如 `PM/plugin.ts:38-45`），只有挂载后 `tool-runtime` 才会登记（V3-02 第 8.1 节）。
- 因此对候选里新增的工具，检查阶段能做的只有：从候选清单的 `contributions.tools` 得到工具名，认定 `tool/<名>/description` 这个条目存在；默认文本和参数条目取不到，对应的 `base` 检查、"覆盖是否少了变量"检查和"参数条目是否存在"检查只能跳过。
- 若要精确，可以用 `ts` 在源码里静态抽取 `description:` 字符串字面量（`checkImports` 已经在解析 AST）。这种做法对非字面量会失效，不建议作为第一版。
- 更自然的做法：新增工具和它的说明覆盖是同一个包里的事，作者自己写的说明是代码本身，不需要用覆盖去改。检查可以明确告诉作者"新增工具的说明请直接写在代码里"。

## 4. 子智能体的禁用名单

`packages/subagent/subagent/src/preset.ts:28` 的 `BLOCKED` 集合包含 `harness_inspect`、`plugin_edit_start`、`plugin_edit_submit`、`plugin_edit_discard`。`isSubagentBlockedTool`（30-35 行）按工具名判断。

第六个查询项只是 `harness_inspect` 这一个工具里的新 query，工具名不变，所以**这里不需要改**。

## 5. 建议的数据通道

1. 新增类型包（或 context-texts 的 `types` 导出）：服务键 `CONTEXT_TEXTS`、服务类型 `ContextTextsService`、两个只读方法，`snapshot()` 返回全部条目（带默认文本长度、常驻、追加、覆盖、提醒）和用量，`entry(id)` 返回单条详情（默认文本、摘要、变量、各包追加和覆盖、最终文本、提醒）。
2. `CreatePluginEditsOptions` 加 `contextTexts?: () => ContextTextsService | undefined`（`plugin-edits-host.ts:36-47`）。在 `agent-runtime-plugin.ts:141-160` 用 `getService(ctx, CONTEXT_TEXTS)` 惰性填入，写法同 `evaluationService`（149-156 行）。
3. `PluginEditsOptions` 加同名字段。`PluginEdits.inspect` 的 `case "context"` 调它，找不到服务时抛 `EditInputError`，说明"登记表没有启动"。
4. 查询类型：
   - `PM/tools.ts:20` 的 `QUERIES` 加 `context`，输入加可选 `entry`，并在 91-92 行加校验规则（`entry` 只能配 `context`）。
   - `PM/inspect-types.ts:8-9` 和 110 行加类型。
   - `PM/edits.ts:169` 和 203 行同步文案。
   - 工具说明（`tools.ts:25`）和 `actspace-docs` 同步。
5. 概览里的"改过的文本条目数量、常驻用量"（V3-03 第 7.1 节）在 `edits.ts:175-186` 的概览分支里读同一个服务，找不到服务时省略这一行。
6. 提交检查：`#check`（`edits.ts:800`）在现有步骤之后新增"上下文文件检查"，用同一个服务提供默认文本、摘要、条目是否存在、可用变量、当前常驻用量，再叠加候选包里新增或变更的文件。
   - 检查范围扩大到只有 `context/` 的包：改 `previewBundles`（`edits.ts:874`）。
   - 候选新增工具的条目：用候选清单的 `contributions.tools` 判存在，其余检查跳过（第 3 节）。
7. 离线检查器：`createOfflinePluginInspector`（`plugin-edits-host.ts:140-152`）不传 `contextTexts`，`context` 查询在 Host 没启动时返回明确的错误。
8. 共享服务：`DEFAULT_HARNESS_SHARED_SERVICES`（`default-harness.ts:38`）加 `context.texts`，让 Harness 侧的 tool-runtime 能登记。

## 6. 没查清的

- `context-texts` 包现在不存在（`packages/context/` 下没有），所以它的服务类型、同步或异步、能不能读到各包追加和覆盖，都只有设计文档（V3-02 第 8.1 节）可依据。
- 工具说明是"全局登记还是每个会话登记"（V3-03 第 9 节第三条）没验证。Harness 换代（`applyInPlace`）时，旧一代登记的工具说明怎样撤销、怎样与新一代并存，会影响 `context` 查询在换代瞬间的结果。
- 全局插件的加载顺序：`context.texts` 相对 Runtime 插件、`plugin-manager` 的启动先后没有核对。第 2 节的惰性取法能容忍晚于 Runtime，但 `PluginEdits.open()`（`agent-runtime-plugin.ts:164`、`:178`）在启动器拉起时就会运行，那时登记表可能还空。
- "候选里新增工具的说明"在检查时拿不到，是否接受"这部分检查跳过"，需要你确认。
- `ProfileServices`（`profile-services.ts:19-30`）要不要加 `context.texts`，取决于桌面端或命令行是否要直接读登记表。自进化页要显示"常驻用量"（V3-03 第 8 节）时才需要，这一点没有核对页面的取数路径。
- 没有运行任何测试或类型检查，以上都是读代码得出的。
