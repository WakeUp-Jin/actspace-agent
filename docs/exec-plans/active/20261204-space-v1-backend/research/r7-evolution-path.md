# R7 自进化的写入和生效路径，改成「按 Agent」要动哪里

调查基线：worktree multe-agent-v1，V3 已合入（HEAD 4c5d1fff）。路径都相对 `packages/`。只读调查，没改任何文件。

## 1. harness 仓库的目录和路径定义

- 路径唯一定义：`util/shared/src/home-layout.ts:31-44`（`harness`、`harnessRepo`=harness/repo、`harnessWorktrees`、`harnessState`、`harnessArtifacts`、`harnessStats`、`harnessEvolution*`）。`harness-evolution/harness-repo/src/repo.ts:11-13` 的 `harnessPaths(dataRoot)` 是各处实际用的入口。
- 仓库现状（`repo.ts:34-47` `ensure`）：`git init -b main`，根下 `AGENTS.md`、`harness.yml`（初始 `bundles: []\noverrides: []`，`repo.ts:15`）。
- `bundles/<包>/`：`package.json`、`patch.yml`、`plugins/<插件>/{manifest.json, plugin.ts…}`（`read.ts:132-170` `readBundle`）。
- **V3 的上下文文件不在仓库根，在包里**：`bundles/<包>/context/**`（`harness-repo/src/context-review.ts:8-10, 45`；`composition.ts:321`）。没有「Agent 自己的 context/」这个概念。设计 02 里的 `agents/<id>/context/` 是新东西，要当成「排在它启用的包之后的最后一个包」。
- 产物：`harness/artifacts/<artifactId>`（构建出的包）。`context-files` 插件挂载时从这里读（`context/context-files/src/plugin.ts:12-17`）。
- 状态：`harness/state/`。`edits/<name>.json`、`review.json`（`harness-repo/src/edits.ts:157-219`）、`approved.json`（`boot/src/approved-state.ts:57-60`）、selection 记录（`harness-control/src/selection-store.ts`）。
- 编辑工作树：`harness/worktrees/<修改名>`，分支名由 `editBranch(name)`（`harness-repo/src/edits.ts:53`）生成。
- **硬编码根下 `harness.yml` 和 `bundles/` 的地方**：
  - `read.ts:45-47` `readRepoAt`、`read.ts:106-112` `readRepo`。
  - `read.ts:70-78` `diskSource.list` 只列顶层文件加 `bundles/`，`agents/` 目录不会被读到。
  - `copy-builtin.ts` 的 `enableBundle`、`profile.ts:8` `setProfileBundle`。
  - `plugin-manager/src/edits.ts:356` `setBundleEnabled` 里的 `join(worktree,"harness.yml")`。
  - `composition.ts:149-161` 的报错文案和 `touchedParts`（`composition.ts:315-328`）里的 `path === "harness.yml"`。

## 2. plugin_edit_* 从提交到生效

调用链：
1. 工具定义和入口：`plugin-manager/src/tools.ts:29-103`、`plugin.ts:50-80`，每次调用转给 `PluginEditsPort`。
2. `core/runtime/src/harness/plugin-edits-host.ts:123-132` `createPluginEditsPort` 把 `context.sessionId` 塞进 `start`。Host 只有一个 `PluginEdits` 实例（`createPluginEdits`，`:86-118`）。
3. `start`：`plugin-manager/src/edits.ts:262` → `harness-repo/src/edits.ts:72/112`，从 repo 的 `main` 开 worktree。`EditRecord`（`harness-repo/src/contracts.ts`）有 `sessionId` 和 `trigger`，**没有 agentId**。
4. `submit`：`edits.ts:276` → `#submit :390` → `#prepare :437`：
   - 等待位检查（`:443`，`approved.json` 里的 `pending`，全局只有一个）。
   - commit（`submit.ts` `commitWorktree`）。
   - 同步 main（`syncWithMain`）。
   - `#check :823`：`readRepoAt(branch)` → `resolveComposition` → 类型和 import 检查 → 上下文文件检查（`checkContextFiles`）→ `checkComposition`。
   - 判生效时机 `classifyEffective`，生成审阅内容 `buildReview`。
5. 批准：`edits.ts:398` → `approve` 回调 → `core/runtime/src/harness/evolution-approval.ts:19-59` `requestPluginEdit`。批准请求和决定写进提交修改的会话的 journal，卡片 `agentId` 写成 `main:<sessionId>`（`:27`）。
6. `#build :498`（`buildBundle`）→ `#tail :528`：
   - next-step：直接 `harness.applyInPlace`，即 `HarnessControl.applyInPlace`（`harness-control/src/service.ts:120-`）。
   - idle：先写 `approved.json.pending`（`edits.ts:539`），再 `harness.onIdle(...)`（`service.ts:175-190`，全局唯一的一个空闲任务槽，等 `users()===0`）。
   - restart：只写 `pending`，下次启动由 `finishPendingEdit`（`restart.ts`）收尾。
7. 合并：`mergeEdit`（`harness-repo/src/merge.ts:110-135`）在 repo 的 `main` 上 `git merge --squash`，要求 main 检出目录干净。随后写 `approved.json.approved`（`edits.ts:585`）并 `publishHarnessCommit`。

**批准状态存在哪**：只有一份 `harness/state/approved.json`（`approved-state.ts:37-56`）。字段 `approved`、`lastGood`、`pending`（单槽）、`trying`、`crashed`、`fallbacks`、`notices`。读写点：`edits.ts` 约 12 处、`restart.ts:33-101`、`refresh.ts:54-62`、`core/runtime/src/startup/launch.ts:30,102,124,160`、`launcher.ts`。

**生效改的是哪份 harness.yml**：永远是 repo 根上的那一份，经 squash 合进 `main`。但运行时不重读 yml，用的是提交时算好存进 `approved.json` 的 `StartupSelection`（含 `harnessPatch`、`hostPatch`、各包 artifactId）。启动走 `launcher.ts:30-45` `chooseSelection`（pending → approved → last-good → builtin）→ `HarnessControl.#launchMain`（`service.ts:40-125`）挂成 `"main"`。设置页开关用 `setBundleEnabled`（`edits.ts:352-374`）：Host 自己开一个修改，只改根下 `harness.yml` 的 `bundles`，不问用户直接走完流程。

## 3. 被动自进化（Harness 工程师）

- 调度和运行：`harness-engineer/src/service.ts`。`#begin :172` → `#runEngineer :204`：每次运行只有一个 run，`previousRunStartedAt` 只有一个（`:175`，`state.ts` 的 `lastRun` 也是一份）。它建一个带 `harnessEngineer` 标记的会话（`createMainSession(..., {runId})`，`:215`），在 runDir 里写各输入源的概览，再 `submitTask` 发第一条任务。
- 读什么：`sources.ts` 的四个输入源。
  - 会话：`sessionsSource`（`sources.ts:48-70`）读 `application.listSessions()`，只滤掉工程师自己的会话，**没有按 Agent 过滤**；`RuntimeSessionListItem`（`util/shared/src/runtime-v2/runtime.ts:24`）没有 `ownerAgentId`。
  - 指标：`metricsSource` 走 `queryHarnessStats({filter:{sessionKind:"main"}})`。
  - 历史：`historySource` 读 `evolutionHistory/evolutionEdits`。
  - 上下文：`contextSource`（`:200`）读全局 `context.texts` 登记表快照。
- 改到哪：工程师用 `plugin_edit_*` 改。`triggerOf`（`agent-runtime-plugin.ts:156`）认出工程师标记，修改记成 passive。`#submitPassive`（`edits.ts:414`）→ evaluating（评估见 `plugin-edits-host.ts:52-82`，用 `inspect("main")` 的版本做对比）→ pending-review。输出落点还是根上的 `harness.yml` 和 `bundles/`。
- 用户批准：`PluginEdits.decide`（`edits.ts:303`）→ `#applyApproved`（`:609`）；重试、放弃分别是 `retry :314`、`abandon :319`。
- 「Harness 自进化」页的数据接口：
  - 类型：`util/shared/src/harness-evolution.ts:35-160`（`EvolutionOverview`、`EvolutionEditSummary/Detail`、`EvolutionHistoryEntry`、`HarnessEvolutionService`）。**这些类型都没有 agentId**。
  - IPC 契约：`util/shared/src/desktop-bridge/contract.ts:157-172`。
  - 主进程：`apps/desktop/src/main/harness-evolution/harness-evolution-ipc.ts:24-`，`apps/desktop/src/main/index.ts:284-286`。
  - 服务实现：`harness-engineer/src/service.ts:279-312`（`overview/listEdits/getEdit/decide/retry/abandon/history`）。
  - 页面：`apps/desktop/src/renderer/components/harness-evolution/*`。

## 4. 改成按 Agent，要动的点

### 已经是按 id 的底层（可直接复用）
- `HarnessGenerations` 按 `harnessId` 管理（`boot/src/harness-generations.ts` 的 `#current` Map、`acquire(harnessId)`、`replaceInPlace(harnessId,…)`）；只有 `users()`、`running()` 的默认参数是 `"main"`（`:138-139`）。
- `SelectionStore.latest(id)`、`HarnessControl.inspect(harnessId)`（`service.ts:168`）、`acquire(harnessId)`（`:209`）也按 id。
- 统计的 `observeMount({harnessId, expectedRevision})` 已带 id，`harnessRevisionKey(harnessId, revision)` 也已按 id。

### 要改的点
| # | 位置 | 改什么 |
|---|---|---|
| 1 | `harness-repo/src/repo.ts:11-47`、`home-layout.ts` | `harnessPaths` 加 agents 目录；`ensureRepo` 保持一个仓库、一个 main。home-layout 里没有 agents 这一项，只用 repo 内路径 `agents/<id>/` 即可（设计 §9 说要加 `agents/` 是指桌面目录布局文档，需再确认） |
| 2 | `harness-repo/src/read.ts:45-47, 70-78, 106-112` | `readRepoAt/readRepo/diskSource` 加 `agentId` 参数，读 `agents/<id>/harness.yml`；`list()` 要带上 `agents/<id>/` 下的文件；`bundles/` 仍是公共池 |
| 3 | `read.ts` + `context-review.ts:8-50`、`composition.ts:147-161, 315-328` | `agents/<id>/context/` 要当作该 Agent 的最后一个虚拟包：`contextBundleNamesInRepo`、`checkContextFiles`、`touchedParts` 的路径正则 `^bundles/([^/]+)/` 都要认 `agents/<id>/context/` |
| 4 | `harness-repo/src/contracts.ts` `EditRecord` | 加 `agentId`（以及「预留的新 Agent id」，普通会话长出局部 Agent 用） |
| 5 | `harness-repo/src/edits.ts:53-72, 157-189`、`plugin-manager/src/edits.ts:262` | 修改名全局唯一（分支名、worktree 路径、`edits/<name>.json` 都用 name）。两个 Agent 都叫 `fix-x` 会撞上，`start` 会把别人的修改当成「同名已存在」返回。要么带 agentId 命名空间，要么 `start` 发现属于别的 Agent 就报错 |
| 6 | `plugin-manager/src/edits.ts:262, 276` + `plugin-edits-host.ts:123-132` | `start/submit/discard` 按会话归属解析目标 Agent。入口只有 `context.sessionId`，需要「会话 → ownerAgentId」的解析（设计 §9 的 `session/agent-set`、`ownerAgentId`，现在代码里都不存在）。协调 Agent 会话要直接返回「第一版不自进化」 |
| 7 | `boot/src/approved-state.ts` 全文件 + 调用点（`edits.ts` 约 12 处、`restart.ts:33-101`、`refresh.ts`、`launch.ts`、`launcher.ts`） | `approved.json` 按 Agent 分文件或分键（`approved/lastGood/pending/trying/crashed/fallbacks/notices` 都要按 Agent）。每个 Agent 各一个等待位；`readApprovedState(dataRoot)` 签名加 agentId |
| 8 | `boot/src/harness-commit.ts` | `currentHarnessCommit(dataRoot)` 以 dataRoot 为键，改成 (dataRoot, agentId) |
| 9 | `harness-control/src/service.ts:24, 83, 91, 106, 137, 140, 142, 151`、`harness-generations.ts:138-139` | `"main"` 全换成参数。`onIdle`（`:24`、`:175-190`）只认 `"main"` 且只有一个任务槽，要改成按 Agent 的 Map；`#startup` 报告、`#blocked` 也要按 Agent；`PluginEditsHarness` 接口（`edits.ts:28-37`）的 `running/applyInPlace/users/onIdle/startup` 全加 agentId |
| 10 | `core/runtime/src/harness/managed-runs.ts:39, 48, 61`、`agent-runtime-plugin.ts:182, 219`、`plugin-edits-host.ts:57`、`default-harness.ts` | `acquire("main")` 改成按会话归属取 Agent 的 harness；`writeEvaluationVersions` 的 `inspect("main")`、`harnessRevisionKey` 改按 Agent。注意 `managed-runs.ts:48` 的 `harnessId: session => sessionId` 只是租约键，真正取 harness 的是后面写死的 `"main"` |
| 11 | `harness-control/src/service.ts:#launchMain` + `core/runtime/src/startup/launch.ts` | 启动时只挂底座一个；各 Agent 的 harness 要在第一次用到时再挂（按 `agents/<id>` 的 approved 状态走 pending → approved → last-good → builtin）。启动期的崩溃回退逻辑（`trying/crashed`）现在只对整个 Host，要拆成按 Agent |
| 12 | `plugin-manager/src/edits.ts:128-` 的 `#exclusive` 锁、`mergeEdit`（`merge.ts:110`） | 一把全局锁串行化所有修改，保持不变也能用（squash 合 main 需要串行）；各 Agent 改的是不同目录，同步冲突会少。但 `#prepare` 里的 `approvedCommit`、`#touchedSinceApproved`（`edits.ts:814`）、`buildReview` 的基线要换成「这个 Agent 的 approved 提交」，diff 要限定在 `agents/<id>/` 加被改的 `bundles/<包>/` |
| 13 | `plugin-manager/src/edits.ts:352-374` `setBundleEnabled` + `apps/desktop/src/main/plugins/plugins-ipc.ts:89` | 设置页的「自写插件包」开关现在改根 `harness.yml`，改成要么按 Agent 选，要么这一组开关改成跟随「当前 Agent」。设计 §5 说内置插件开关和「停用所有自定义插件」是全局的，这两个（`customDisabled`，`launch.ts`）保持全局，不用动 |
| 14 | `harness_inspect`（`plugin-manager/src/inspect.ts`、`edits.ts:169-250`） | 所有查询按调用方会话的 Agent；`edits` 的 `harnessUsers` 也按 Agent |
| 15 | `harness-engineer/src/service.ts:172-240, 279-312`、`state.ts`、`sources.ts:48-70` | 每次运行拆成按 Agent 逐个处理：`previousRunStartedAt`、`lastRun` 改成按 Agent；`sessionsSource` 加 `ownerAgentId` 过滤；`metricsSource` 的统计查询加 Agent 维度；`historySource/contextSource` 按 Agent。「普通会话的历史也用」要另走「批准后长出新 Worker Agent」，也就是在批准那一步创建 Agent |
| 16 | `util/shared/src/harness-evolution.ts:35-160`、`desktop-bridge/contract.ts:157-172`、`harness-evolution-ipc.ts`、renderer `harness-evolution/*` | 页面的所有类型（`EvolutionOverview/EditSummary/HistoryEntry`）加 agentId；`listEdits/history` 带 Agent 筛选；`decide` 需要在批准普通会话长出的 Agent 时带名字 |
| 17 | `evolution-approval.ts:27` | 审批卡 `agentId: main:<sessionId>` 保持不变也能用，如需显示是改谁，要往 `review` 里加目标 Agent |
| 18 | `harness-evaluation/*`（Harbor 对比和会话回放，`replay-session.ts`） | 评估对比的两个版本要用这个 Agent 的 current/candidate（见 10） |
| 19 | 升级迁移 | 设计 §8.1：根 `harness.yml` 有内容就搬成「我的 Agent」的 `agents/<id>/harness.yml`。其中 `bundles/` 本来就是池子，不用搬；已有的 `approved.json` 要拆成该 Agent 的那一份 |

### 难点（按严重程度）
1. **`context.texts` 登记表是 Host 全局单例**。`plugin-catalog.ts:109` 里 context-texts 是 host 加载的；`context-files` 在每个 harness 代挂载时 `registerBundles` 往同一个登记表里塞（`context-files/src/plugin.ts:16`、`context-texts/src/registry.ts:38`）。两个 Agent 的 harness 同时在跑，两份包会被合成一份。使用方：`agent-factory-plugin.ts:113`、`tool-runtime/src/runtime.ts:85`，还有 plugin-manager 的检查预览（`edits.ts:834`）和 `harness_inspect context`、`contextSource`。要把登记表改成按 harness 代（或按 Agent）隔离，这是最大的改动，设计 §9 没列到这一项。
2. **Host 侧条目（`hostPatch/hostEntries`）进程里只有一份**。设计 §8.2 要求「继续解耦，让 Agent 的 harness 带上自己的副本」，现在 `hostEntries`（`StartupSelection`）和重启生效都是整个应用级的。这是单独的一块大工作，不在本次调查范围。
3. **启动期崩溃回退是整个 Host 一份**。pending → approved → last-good 的降级逻辑在 launcher 里，Host 启动只挂一个 harness；按 Agent 要在会话打开时才挂载并处理失败，错误要回到会话里。
4. **修改名全局唯一**，见第 5 条。
5. **普通会话长成 Agent**：要先预留 Agent id，`EditRecord` 带上，批准时才创建，拒绝或放弃就什么都不建；放弃路径（`#discardNow`，`edits.ts:794`）要清理预留。「会话归属第一次换 harness」只能下一轮生效，需要在 `#tail` 里单独处理（不能走 `applyInPlace`，因为那个 Agent 的 harness 还不存在）。
6. **合并时的并发**：并行的两个 Agent 提交，同一个 repo main 上 squash 合并，靠现有全局锁保证安全，但 `mergeEdit` 要求 main 检出目录没有未提交改动（`merge.ts:112`），任何一次合并失败不能留下脏状态。

## 5. 「共用的包要先复制」在提交检查里有没有可复用的「被谁引用」判断

**没有现成的「被谁引用」判断。** 现有的都是单一 harness 内的：
- `readRepo` 返回的 `RepoContent.profile.bundles`（启用的包）和 `disabledBundles`（`read.ts:30-33, 126`），这是一个 harness.yml 内的启用列表。要做「别的 Agent 也在用」，需要对每个 `agents/*/harness.yml` 各读一次，自己拼出「包名 → 使用它的 Agent」。读法可复用 `gitSource(repo, ref).list()/read()`（`read.ts:56-65`）。
- `touchedParts`（`composition.ts:315-328`）和 `#touchedSinceApproved`（`edits.ts:814-821`）能给出「这次修改动了哪些 `bundles/<包>/`」，作为检查的输入。
- `#mergeLabel`（`edits.ts:849-862`）里用 `ls-tree` 判断「这个包在已批准版本里存在」，用来区分「新增」和「修改已有的包」，只有后者才需要引用检查。
- `harness-control/src/startup.ts` 的 `withoutBundle/patchUsesBundle` 讲的是包之间的依赖（一个包的 patch 指向另一个包插入的条目），不是「谁启用了它」，不能直接用。
- 复制：`copy-builtin.ts` 的 `copyBuiltin/enableBundle` 是「内置插件 → 新包」，遇到目标文件夹已存在会跳过，不能直接做「包 → 新包」。要新写一个「复制整个包并改名」，加上把本 Agent 的 `harness.yml` 里旧包名换成新包名（可复用 `profile.ts:8` `setProfileBundle` 做启用/停用）。

**建议放的位置**：`plugin-manager/src/edits.ts:#check`（`:823`）里，在 `readRepoAt` 之后、构建之前，加一步「共享包检查」。输入是 `changedPathsBetween(main, branch)`（`review.ts:32`）里被改动的已有 `bundles/<包>/`。扫描 main 上其他 Agent 的 `agents/*/harness.yml`，命中就返回 `EditFailure`，写明原因和做法（复制成新包、改成用新包）。合并那一步（`mergeEdit`，已在全局锁内）再查一次，防止检查之后别的 Agent 刚好启用了这个包。
