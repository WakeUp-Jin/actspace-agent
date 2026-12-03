# Q9 前端：V3 各界面位置的文件与数据来源（只读调查）

路径缩写：`R/`=apps/desktop/src/renderer/，`M/`=apps/desktop/src/main/，`S/`=packages/util/shared/src/。
前提：front-新功能开发清单.md 要求组件只 import `R/api/<域>`、新 IPC 走 7 步、字号/颜色只用 token（清单 §1、§10，第 62–63、25–28 行）。

## 1. 「Harness 自进化」页
**组件目录**：`R/components/harness-evolution/`（11 个文件）
- 页面壳：`HarnessEvolutionPage.tsx`（总 142 行）。页头 h1+「历史」按钮+「更多」菜单在 L65–95；`todo`/`history` 两个视图用 `view` 状态切（L22,L28）。
- 运行卡片：`EvolutionRunCard.tsx`（只读 `EvolutionOverview`，视图规则在 `evolution-model.ts:94 runCardView`）。
- 待审核列表：`EvolutionPending.tsx`（149 行）；处理中：`EvolutionProcessing.tsx`；历史：`EvolutionHistory.tsx`（70 行，按天分组，`groupHistory`）。
- 详情/标签页：`EvolutionDetail.tsx`（218 行）。`DetailTab` 三个标签「依据/评估/改了什么」（常量 TABS 在文件头部，`SegmentedControl semantics="tabs"` L67 附近）。三个子组件：`BasisPane`(L77)、`EvaluationPane`(L95，读 `evaluationView(review.evaluation)`)、`ChangesPane`(L168，读 `review.summary / effective / files`，每文件 `UnifiedDiffLines`)。
  - V3 的「上下文改动一组」放 `ChangesPane`；「回放结果」放 `EvaluationPane`（或新标签，要改 `TABS`）。
- 纯函数/视图模型：`evolution-model.ts`（257 行：`evaluationView` L200、`splitEdits` L119、`historySource` L232、`HISTORY_RESULT_TEXT` L226、`EFFECTIVE_TEXT` L19）。
- 通用小件：`evolution-ui.tsx`（`LinkButton/DisclosureButton/RowGroup/GroupLabel/TONE_TEXT_CLASS`）。
- hooks：`use-harness-evolution.ts`（`useEvolutionFeed` L13–35 拉 overview+listEdits，监听 `eventsApi.harnessEvolutionChanged`；`useEvolutionHistory` L50–64）；`use-decision-queue.ts`（批准/拒绝队列）。
- 其他：`EvolutionSettingsDialog.tsx`（运行设置）。

**读的数据类型**（全在 `S/harness-evolution.ts`）：
- `EvolutionOverview`(L31)：state/lastRunAt/lastRunError/nextRunAt/pendingReviewCount/processingCount。V3「常驻用量、提醒」要在这里加字段（方案 V3-03 §8 也这么写）。
- `EvolutionEditSummary`(L57)：id/title/reason/status/statusNote/effective——**无改动种类**，列表加「种类」要加字段。
- `EvolutionEditDetail`(L70) = Summary + `runId` + `review?: PluginEditReview`；上下文改动一组、回放结果最自然挂在 `PluginEditReview`（见 §2）。
- `EvolutionHistoryEntry`(L102)：id/title/at/result/source——**无改动种类**。
- `EvolutionHistorySource`(L92)、`HarnessEvolutionService`(L127)。

**IPC 接线**：
- renderer：`R/api/harness-evolution.ts`（4 行，`domainApi("harnessEvolution")`）。
- 契约：`@actspace/shared/desktop-bridge` 的 `desktopBridgeContract.harnessEvolution.*`（overview/listEdits/getEdit/decide/retry/abandon/history/runNow/stop/lastRunSession/getSettings/setSettings/checkEnvironment）。
- main：`M/harness-evolution/harness-evolution-ipc.ts`（44 行，每个成员转发到 Host 的 `HarnessEvolutionService` 同名方法，L23–35；变化通知 `notify` 走 `RUNTIME_FIXED_RENDERER_CHANNELS.harnessEvolutionChanged`）。**只加字段不改契约成员时 IPC 不用动**；若要新增「打开回放轨迹」等新方法才需 7 步。
- 实际数据生产：`packages/harness-evolution/harness-repo/src/review.ts`（审阅内容）、`evolution-history.ts`（历史）、`harness-engineer`（服务）。mock：`R/mock/harness-evolution-fixture.ts`（173 行）、`mock/handlers.ts`。

**diff 展示组件**：
- 现成的只有 `UnifiedDiffLines({diff, keyPrefix})`（`R/components/messages/FileDiffBlock.tsx:63`），输入是 unified diff 文本，`+`/`-` 行着色（CSS 类 `diff-line is-add/is-remove`），`FileDiffBlock`(L141) 是写文件审批的整块。自进化 `ChangesPane` 与审批卡 `PluginEditApproval` 都复用它（EvolutionDetail.tsx:6,L198）。
- **没有「默认文本 vs 最终文本」的左右/双栏对比组件**。办法：后端给每个文本条目一段 unified diff 文本（沿用 `PluginEditReviewFile.diff` 同样的形态），直接用 `UnifiedDiffLines`；若要双栏则需新写组件（演示稿里先定）。`+N −M` 计数函数 `diffCounts` 是 EvolutionDetail.tsx:158 的私有函数，`plugin-edit-model.ts:~20 countDiff` 另有一份，可合并。

## 2. 插件修改审批卡（D3 一行卡）
- 组件：`R/components/messages/PluginEditApproval.tsx`（242 行）；模型函数：`R/components/messages/plugin-edit-model.ts`（193 行）；结果文案 `usePluginEditOutcome`（`plugin-edit-outcome-context`）。
- 类型：`PluginEditReview`、`PluginEditReviewFile`、`PluginEditReviewChanges`（`S/runtime-v2/permission.ts:114–152`），校验/截断 `truncatePluginEditReview`(L158)、`pluginEditReviewProblem`(L186)、限额 `PLUGIN_EDIT_REVIEW_LIMITS`(L155：单文件 2000 行、整体 400KB)。
- 读的字段：
  - 一行摘要 `headlineText(review)`（plugin-edit-model.ts:37）：读 `changes.tools.added/changed/removed`，缺则取 `summary[0]` 冒号前。**V3 在这里加「追加文本 `tool/read_file/description`」分支**，数据放 `changes` 里新增的上下文改动一组（`PluginEditReviewChanges` 现在只有 tools、builtins）。
  - 行尾关键事实 `keyFactText`（L58）：读 `effective/hostPlugins/hostCapabilities/kernelPlugins/changes.builtins`。
  - 展开区（PluginEditApproval.tsx:90–107）：`purpose`、`effective`、`kernelPlugins`、`hostPlugins`、`hostCapabilities`、`summary`、`files`（每个 `path/status/baseline/diff/truncated`，`FileRow` 内用 `UnifiedDiffLines`）。
  - 展开后「文本对比」：可复用 `files` 里 `context/...` 文件的 diff；或新增字段放默认文本。注意：审阅内容有大小限额，文本条目多时要受 `PLUGIN_EDIT_REVIEW_LIMITS` 约束。
- 数据来源：Host 在 `plugin_edit_submit` 时生成 review（`packages/harness-evolution/harness-repo/src/review.ts`、`plugin-manager/src/edits.ts`），随 `PermissionRequest.review`（permission.ts:109）进审批；`M/runtime-v2/host-ports.ts` 与 `packages/core/runtime/src/harness/evolution-approval.ts` 也引用它。
- 测试：`R/test/plugin-edit-approval.test.tsx`；mock：`R/mock/scenarios/plugin-edit.ts`；demo：`docs/design-docs/frontend/plugin-edit-approval-demo.html`（394 行）。
- 规范文档：front-中间消息区规范「插件修改审批卡」。

## 3. 设置页插件包列表
- 组件：`R/components/extensions/PluginBundlesGroup.tsx`（255 行），`BundleRow` L119–158；模型：`plugin-bundles-model.ts`（81 行）；宿主页 `PluginsSection.tsx` / `ExtensionsPage.tsx`。
- 现在一行显示：包名、`bundle.plugins[].folder`（等宽）、tools chip（`bundle.plugins.flatMap(p => p.tools)`）、`替换内置 X`、状态文本、开关（L134–141）。**V3 要加「改了 N 个文本条目、带了 M 个 Skill」，放在 L137 行的灰色小字行里**。
- 数据来源：`pluginsApi.getBundles()` → `PluginBundlesState.bundles: PluginBundleItem[]`（`S/ipc/plugins.ts:67` `PluginBundleItem`：name/enabled/status/plugins/failure/effective；L112 `bundles`）；main 侧 `M/plugins/plugin-bundles.ts` 的 `bundleOf()`（L129）从 plugins view 组出来。**要在 `PluginBundleItem` 加 `textEntries`/`skills` 数量**，并在 `plugin-bundles.ts` 里统计（只有 `context/` 的包目前没有 plugin 条目，行里没东西可写）。mock：`R/mock/plugins-fixture.ts`。
- 测试：`R/test/plugins-section-bundles.test.tsx`、`plugins-section.test.tsx`。
- 文案规范提醒：清单 §1 第 4、5 条（说明小字默认不写；同一信息只出现一次）。

## 4. 上下文面板
- 组件目录：`R/components/right-panel/context/`：`ContextPanel.tsx`（壳）、`ContextOverview.tsx`（当前上下文）、`ContextBrowser.tsx`（明细）、`ContextEntryList.tsx`（非会话分类的条目清单，点条目展开预览，L94 已有 `entry.source` 的等宽 chip）、`ContextEntryText.tsx`（全文）、`context-panel-model.ts`（分类/对比，L12 `systemPrompt: "systemPrompt"`）、`use-context-panel.ts`、`ContextPaths*`、`ContextBash*`、`ContextStats/Trend/Events`。
- 数据流：`use-context-panel.ts:L34 sessionsApi.describeContextPanel` → main `M/runtime-v2/fixed-renderer-ipc.ts:668` → `ContextPanelService.describe`（`M/runtime-v2/context-panel-service.ts:20`；`#currentEntries` L91 用 `ContextEstimateView.entries` + 引擎 manifest 的 preview/fullTextAvailable）。后端没返回时用 `buildInterimPanelView` 拼临时视图。条目类型 `ContextPanelEntry`（`S/context-panel.ts:68`：key/bucket/title/estimatedTokens/kind/**source**/path/preview/fullTextAvailable/trajectoryRef）。
- 系统提示按段展示：是。`S/context-entries.ts:describeSystemEntries`（L66–93）对每个 section 生成条目：`key=contextEntryKey("section", owner, id)`、`title=section.id`（规则则是文件路径）、`source=section.owner`、bucket 按 owner 分 rules/skills/systemPrompt；工具是 `contextEntryKey("tool", pluginId, name)`（L96）。即**有 section id，但 key 里没有 V3 的文本条目 id**（如 `tool/read_file/description`）。
- 「被哪个包改过」的标记从哪拿：现在条目不带这类信息。需要两步：(a) 引擎应用文本条目覆盖/追加时，把「条目 id → 包名 + 方式」写进 `request/context` 的系统提示 provenance（`request-snapshot.ts:8` 已有 `contributorProvenance`，`context-source-support.ts:28` 的 section 已能带 `provenance`；规则段用 `provenance.path` 的做法见 `ruleFileOf` context-entries.ts:58）；(b) `ContextPanelEntry` 增加如 `modifiedBy?: {bundle, mode}`，`ContextEntryList.tsx:94` 附近加一个标记 chip。注意 `S/context-panel.ts` 字段加上后要同步 `context-panel-model.ts`、mock（`mock/scenarios/context-pagination.ts`）、契约规范 front-Context面板规范.md。
- 测试：`R/test/context-panel.test.tsx`、`context-panel-model.test.ts`、`context-panel-refresh.test.tsx`、`context-bash.test.tsx`、`panel-polling-quiet.test.tsx`；main 侧 `M/test/ipc-guards.test.ts`。

## 5. demo、检查命令、测试位置
- 已有 demo（`docs/design-docs/frontend/`）：`harness-self-evolve-demo.html`（503 行，标题「Harness 自进化」，V2 的页面）、`plugin-edit-approval-demo.html`（394 行）、`context-panel-polish-demo.html`。没有 V3 的 demo。README 第 66 行规则：demo 只用于选方向，选定后结论写进区域规范、demo 删除。AGENTS 与记忆「先做 HTML demo 变体、用户看图选」——V3 页面按 V3-03 §7.4「实现前先做演示稿确认」，应先出 demo（建议在现有两份 demo 上扩：详情页、审批卡展开、插件包行、上下文面板标记）。
- 区域规范：`docs/design-docs/frontend/front-Context面板规范.md`、`front-设置页规范.md`、`front-中间消息区规范.md`（含插件修改审批卡）、`front-组件与交互模式规范.md`；规范路由表见 frontend/README.md。
- 检查命令（清单 §10，L92–106）：`pnpm --filter @actspace/desktop typecheck`、`pnpm --filter @actspace/desktop test`、`pnpm check:frontend-tokens`（package.json:80，字号/圆角/间距/图标/原生按钮/弹层）、`pnpm check:frontend-theme`（颜色）、`pnpm check:renderer-bridge`、`pnpm check:ipc-channels`（改 IPC/契约/preload 时） ； ； ；`pnpm check:current-docs`（改 docs 时）。另 `pnpm check:hot-path-reads`/`check:scale-tests`（高频路径，面板轮询、审批相关）。
- 前端测试：renderer 在 `R/test/`：`harness-evolution-page.test.tsx`、`harness-evolution-model.test.ts`、`harness-evolution-entry.test.tsx`、`plugin-edit-approval.test.tsx`、`plugins-section-bundles.test.tsx`、`context-panel*.test.ts(x)`；main 在 `M/test/harness-evolution-ipc.test.ts`；共享类型 `S/test/plugin-edit-review.test.ts`。mock 在 `R/mock/`（`harness-evolution-fixture.ts`、`plugins-fixture.ts`、`scenarios/plugin-edit.ts`），新字段要同步这些 fixture。

## 6. apps/web
- 确认没有自进化界面：`apps/web/src/pages` 只有 connect/session/sessions/settings，`apps/web` 下 grep「evolution」无任何命中。V3-03 §7.4 末行也写「apps/web 没有自进化页」。web 的会话页若显示审批卡/上下文面板，需另查（本次调查未涉及，不是 V3 范围）。
