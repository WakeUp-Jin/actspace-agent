# R1：生产代码里选定 harness 的地方

范围：只读，worktree multe-agent-v1（含 V3 合入后的代码）。路径相对仓库根。

## 1. 结论一句话

「按会话取 harness」要改的核心只有 **一处写死**：`ManagedRuns` 里 4 次 `acquire("main")`（含 `harnessId` 端口被浪费）。但 `HarnessControl` 本身从启动、选择记录、自进化、空闲回调到 CLI/评估都是"只有 main 一套"的结构，改多套要同时动这一层，不只是换个 id。`HarnessGenerations` 已经能按 id 管多套（有 a/b 测试），可以直接用。

## 2. 写死 "main" 或隐含单套的地方

### A. 运行/读取路径（必须改）

| # | 文件:行 | 这里拿 harness 做什么 | 改成按归属取需要的输入 | 拿得到吗 |
|---|---|---|---|---|
| A1 | `packages/core/runtime/src/harness/managed-runs.ts:48` | `AgentService` 端口：`harnessId: session => session.header.sessionId`（**取成了 sessionId，不是 harness id**，下游 `acquire` 忽略它）；`acquire: (_id, signal) => harnesses.acquire("main", signal)`。每轮运行真正选 harness 的地方 | 端口已经带 `session`（`SessionHandle`）。`harnessId(session)` 改成读 `session/agent-set` 投影出的 `ownerAgentId` -> harnessId，`acquire` 用传入的 id | 能。`SessionRunManager`（`run-manager.ts:212`）已经调 `options.harnessId()` 再 `acquire(id)`，**调用链不用改**，只改这两个 lambda。需要的输入：session（journal 里的 `ownerAgentId`） |
| A2 | `managed-runs.ts:39` | `operationForTask`：手动压缩（`compact` 任务）里 `harnesses.acquire("main", signal)`，取 CONTEXT_ENGINE 的 compaction | 同 A1，用 `session` 取归属 | 能。`operationForTask(session, task)` 已带 session（`service.ts:199`）。设计第 4 节"压缩要改"就是这一处 |
| A3 | `managed-runs.ts:61`（`inspectCapability` 的 `selected`） | 应用层读 harness 服务（上下文面板 `getProjection`/`readEntry`、rewind 时 `instances.evict`、`browserAvailable`）。有正在跑的 run 时按 run 的 `harness.harnessId + generationId` 拿（已经是"按 run"），没有则回落 `acquire("main")` | 要 `sessionId`->归属。`sessionId` 参数已存在（可选） | 大部分能：`application.ts:242/329/333` 都传了 sessionId。**`application.ts:181 browserAvailable` 没传 sessionId**，浏览器工具是不是可用本来就跟 harness 有关，要决定：按"当前打开的会话"传，还是只看 main。 |
| A4 | `agent-runtime-plugin.ts:219` | `reportSandboxStatus`：启动后 `acquire("main")` 取 SANDBOX_SERVICE 报沙箱状态 | 没有会话。沙箱状态是 Host 级的东西 | 不需要按会话改；保持 main，或沙箱状态应从 Host 层而不是 harness 取（见 §4 风险） |
| A5 | `agent-runtime-plugin.ts:73` | `new ManagedRuns(sessions, { acquire: (id, signal) => this.harnesses.acquire(id, signal), acquireVersion: ... })` | 这里把 id 原样透传，**没写死**。ManagedRuns 一改就能生效 | 是 |
| A6 | `agent-runtime-plugin.ts:89`（子智能体 `acquireForScope`）+ `harness-generations.ts:141 identityForScope` | 子智能体沿父 Run 的 scope 找到父 lease 的 `harnessId+generationId` 再 acquire | 不写死，已经"跟父一样"。设计第 4 节"子智能体跟所在会话"已满足 | 是，无需改 |

### B. HarnessControl 内部（多套要一起改）

| # | 文件:行 | 作用 | 要点 |
|---|---|---|---|
| B1 | `packages/harness-evolution/harness-control/src/service.ts:24` | `onIdle: id => { if (id === "main") this.#enqueueIdle(); }`，空闲才应用待应用的插件修改 | 只认 main。其它 Agent 的 lease 归零不会触发 |
| B2 | `service.ts:32,83,91,106,111` | `initialize` -> `#launchMain`：只启动 `main`（built-in + 启动器选择的 bundles），`store.latest("main")`、`prepare("main", revision, ...)`、`restore` | 没有"首次有会话要跑时再装别的 Agent 的 harness"的入口。要新增 `ensure(harnessId, request)`：`prepare(id, rev, request)` + `restore`，请求来自该 Agent 的配置 |
| B3 | `service.ts:136-151` | `#applyPrepared`/`applyInPlace`：`running()`、`store.latest("main")`、`replaceInPlace("main", ...)`、`this.#blocked.delete("main")`，记录 `harnessId: "main"` | 插件修改只能改 main。设计第 5 节"自进化只改自己"要加 `harnessId` 参数 |
| B4 | `service.ts:168` | `inspect(harnessId = "main")` 已按 id 参数化，但 `instances` 返回全部 | 已半参数化 |
| B5 | `service.ts:172-173` | `running()` / `users()` 无参，走 `HarnessGenerations` 默认 `"main"`（`harness-generations.ts:138,139`） | 隐含单套。`PluginEditsHarness`（`plugin-manager/src/edits.ts:30-33`）用的就是这两个无参接口 |
| B6 | `service.ts:209-231` | `acquire(harnessId, signal, generationId)` 已按 id；`#blocked.get("*") ?? #blocked.get(harnessId)` 已按 id | 已支持 |
| B7 | `HarnessControlOptions.builtin`（`agent-runtime-plugin.ts:175`）+ `launch.selection` | 一个 builtin 工厂 + 一份启动选择 = 一套 harness 来源 | 多套需要每个 Agent 一份来源（其配置目录下的插件包），见 V1-02 第 3 节 |
| B8 | `harness-control/src/selection-store.ts:82-86` | 选择记录 `latest(id)`、`revision` 按 `harnessId` 分链 | 已支持多个 id（每个 id 独立 revision 链） |

### C. 插件修改流程 / 评估 / Harness 工程师（V3 新代码）

| # | 文件:行 | 作用 | 按归属取需要的输入 / 备注 |
|---|---|---|---|
| C1 | `packages/core/runtime/src/harness/plugin-edits-host.ts:57` | `writeEvaluationVersions`：`runtime.harnesses.inspect("main").current` 当作"当前运行版本"，评估 key 用 `harnessRevisionKey(running.harnessId, running.revision)`，candidate = revision+1 | 要 `harnessId`（来自哪个 Agent 在改）。评估基线、`builtin()` 基底也只有一套（`inputs.builtin`），自进化只改自己时要用该 Agent 的基底 |
| C2 | `plugin-edits-host.ts:100-105` | `PluginEdits` 的 `harness` 端口：`running() / applyInPlace / users() / onIdle / startup` 全是无参 -> 隐含 main | 要给 `PluginEdits` 传 `harnessId` 或每个 Agent 一个 `PluginEdits`。`PluginEdits.#pendingCompletion`（`edits.ts:549`）按"main 的 users 为 0"决定是否马上应用 |
| C3 | `agent-runtime-plugin.ts:48-57,188` | `pluginEdits()` 整个 Host 只开一个 `PluginEdits`，`plugin-sources/`、`approved.json`、`plugin-types/` 都在主数据目录 | 自进化放到每个 Agent 名下（V1-02 §3/§5）时要按 Agent 开 |
| C4 | `agent-runtime-plugin.ts:155` `triggerOf: sessionId => sessions.getOpen(sessionId)?.header.harnessEngineer` | 靠会话 header 的 `harnessEngineer` 标记判断被动修改 | 能拿到 sessionId。但"这个修改改的是哪个 Agent 的 harness"现在没有来源，要从会话归属取（`ownerAgentId`）。Harness 工程师会话自己的 harness 是 main（协调/官方配置，设计 §8.3 另定） |
| C5 | `packages/harness-evolution/harness-engineer/src/service.ts:~219` | `app.createMainSession(undefined, runDir, "agent", undefined, { runId })` 建会话，再 `submitTask`；没有任何 harness 选择 | 它的会话走 ManagedRuns 的 A1，归属为空 -> main，行为不变。要"按 Agent 工作"（§8.3）要在这里给会话写 `ownerAgentId` |
| C6 | `harness-engineer/src/sources.ts:86,127` | `queryHarnessStats({ filter: { sessionKind: "main" } })` | 这里的 `"main"` 是**会话类型**（主会话 vs 子/侧边/工程师），不是 harness id。统计按 Agent 拆要另加 filter |
| C7 | `harness-engineer/src/prompt-plugin.ts` | 只注册 Harness 工程师系统提示词，靠会话标记 | 不涉及 harness 选择 |
| C8 | context texts：`packages/core/runtime/src/harness/agent-factory-plugin.ts:113` + `agent-runtime-plugin.ts:65-68` + `context-engine/src/apply-texts.ts` | `context.texts` 是 **Host 级单例服务**（`profile-services.ts:34`），文案覆盖（custom context bundle）直接作用在它上面，不挂在某个 harness 上。agent-factory 每次 run 创建 loop 时 `texts.get(...)` 读同一个注册表 | **隐含单套**：context 自进化改文案是全局生效，不是某 Agent 的 harness 独有。V1-02 要"自进化只改自己"，文案覆盖就要变成按 harness（或按 Agent）解析，`ContextTextsService` 当前没有 harness/Agent 维度。这是比 A1 更深的一个点，建议单列 |

### D. 其它调用者

| # | 文件:行 | 说明 |
|---|---|---|
| D1 | `apps/cli/src/runtime-v2/run.ts:128` `inspect("main").current` | CLI 输出 `harness` 字段，只给固定 Harness（`--harness`）模式用，CLI 本身是单套，可保持 |
| D2 | `apps/cli/src/runtime-v2/host.ts:67` `recovery: () => agentRuntime.harnesses.inspect()` | 默认参数 -> main。给 CLI 恢复信息用，可保持 |
| D3 | `agent-runtime-plugin.ts:182` `assertPinned(this.harnesses.inspect("main"), pinned)` | 固定 Harness 模式，启动时断言 main 与固定选择一致，可保持 |
| D4 | `agent-runtime-plugin.ts:175` 注释："A pinned selection ... mounted as "main"" | 固定模式沿用 main |
| D5 | `packages/hand/hand-service` | 没有 harness 选择代码（只注入 `agent.runtime`）；不需要改 |
| D6 | `packages/stats/*`、`harness-stats/src/stats.ts` | 统计 key 是 `harnessId@revision`，已带 id；`harness_revision_info` 按 `harness_id` 存。多个 id 不冲突，页面是否按 Agent 展示另说 |
| D7 | `packages/core/agent/src/main-preset.ts:15-16` `id: "actspace.main"` | 这是 Agent descriptor（preset），不是 harness id，别混 |
| D8 | `apps/cli/src/runtime-v2/seed-home.ts:28` `workspaces: [{ id: "main" ...}]` | workspace id，无关 |

## 3. 一轮运行从 submit 到用上 harness 的调用链

```
桌面 IPC / renderer  tasksApi.submit
  -> AgentApplication.submitTask             core/agent-service/src/application.ts:196
  -> AgentService.submit(sessionId, submissionId, content)   core/agent-service/src/service.ts:55
  -> SessionRunManager.submit(...)           core/agent-service/src/run-manager.ts:90
       (ledger.submit，排队，必要时 #start)
  -> SessionRunManager 内部运行方法            run-manager.ts:195-240
       readConfiguration()  -> ManagedRuns.#settings + 会话 agentMode        (managed-runs.ts:49)
       harnessId()          -> ports.harnessId(session)                      (service.ts:199 -> managed-runs.ts:48)   [当前返回 sessionId，值被忽略]
       acquire(id, signal)  -> ports.acquire(id, signal)                     (service.ts:199 -> managed-runs.ts:48)   [写死 "main"]
  -> AgentRuntimeService 的 harnesses.acquire = HarnessControl.acquire(harnessId, signal, generationId?)   (harness-control/src/service.ts:209)
       #exclusive 闸门 -> retryLockedStartup -> #blocked 检查 -> store.assertOwned
  -> HarnessGenerations.acquire(harnessId, generationId?)                    (boot/src/harness-generations.ts:114)
       #current.get(harnessId) -> record.users++ -> 新建 lease scope
  -> run-manager.ts:223  getLeasedService(lease, RUN_FACTORY)；ledger.start(...harness: {harnessId, generationId, revision})
  -> factory.create({ session, scope: lease.scope, context: lease.context, ... })   (agent-factory-plugin.ts:254 创建 AgentLoop)
  -> 运行；结束时 lease.release() -> users-- -> onIdle(harnessId)           (generations:130 -> control service.ts:24 只认 main)
```

分支：
- 手动压缩：`SessionRunManager` 走 `operationForTask` -> `managed-runs.ts:39 acquire("main")`（A2）。
- 子智能体：`agent-runtime-plugin.ts:89 acquireForScope(scope)` -> `identityForScope` 沿 scope 往上找父 lease -> `acquire(parent.harnessId, signal, parent.generationId)`，**天然跟着父会话**。
- 应用层读 harness 服务：`ManagedRuns.inspectCapability`，有 running run 就按 run 记的 `harnessId+generationId`（`acquireVersion`），否则 `acquire("main")`（A3）。

## 4. HarnessGenerations 现在怎么支持多个 id

- `#current: Map<string, {record, revision}>`（`harness-generations.ts:48`），按 harnessId 分别记"当前代"和 revision。
- `prepare(harnessId, expectedRevision, request)` 对任意 id 单独挂载（`mountHarness`），`restore(candidate, revision)` 把它设为该 id 的当前；`acquire(harnessId, generationId?)`、`replaceInPlace(harnessId, ...)`、`running(id)`、`users(id)` 都带 id（后两者默认 `"main"`）。
- `#records` 是全体代的集合；`identityForScope` 在全部代里按 scope 反查所属 id。
- 测试覆盖：`packages/composition/boot/tests/harness-generations.spec.ts:50-57` 同时 prepare + restore `"a"` 和 `"b"` 并分别 acquire，能互不影响。
- **缺的**：没有按需装/空闲卸；`onIdle` 回调只通知不卸载（`#collect` 只回收被替换、已无人用的旧代）；`close()` 才统一卸。设计"没有会话在用、空闲一段时间后卸掉"需要新增 `unload(harnessId)` 或在 HarnessControl 里加计时器。
- **缺的**：mount 需要的 `HarnessMountRequest` 来自 `HarnessControl.options.builtin`（一份）；多套需要"按 Agent 配置生成 request"的入口（B2/B7）。

## 5. 风险 / 要决策的点（给调用方）

1. **C8 context texts 是 Host 单例**：自进化改文案现在是全局的，与"只改自己"冲突。需要决定文案覆盖挂到 harness（mount 内）还是按 Agent 解析。
2. **`harnessId` 端口当前返回 sessionId** 是历史遗留（值未被使用），改 A1 时顺手改正，别把它当"已经按会话取"的证据。
3. **A3 `browserAvailable` 无 sessionId**、**A4 沙箱状态**：这两处是 Host 级询问，要决定保持 main 还是接受 sessionId。
4. **B1 空闲应用只认 main**：多套后，别的 Agent 的待应用修改需要各自的 idle 触发，否则永远不会应用。
5. **`HarnessControl.initialize` 失败会把 `"*"` 设为 blocked**，一旦 main 起不来，所有 Agent 的 acquire 都被拦（`service.ts:214`）。多套要决定一个 Agent 的 harness 起不来是否影响其他。
6. 固定 Harness 模式（CLI `--harness`、评估）全部以 main 为准，可保持不变，但评估 key 要带 harnessId（已带）。
