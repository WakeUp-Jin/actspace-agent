# Q7 提交信息 / 审阅内容 / 改进历史 / 运行记录：现状与要改的点

路径前缀：H=packages/harness-evolution，S=packages/util/shared/src。行号是当前工作树的。

## 1. harness-repo/src/merge.ts（H/harness-repo/src/merge.ts）

现状
- `FIELD_LABELS` :30-36，五项固定：目的、触发、变更、验证、会话（`as const`）。
- 标题 `<kind>(<bundle>): <summary>`，`formatCommitMessage` :51-58；正文按 FIELD_LABELS 顺序逐行 `标签: 值`，列表用 `；` 连接。
- `parseCommitMessage` :61-84：正则 `/^(目的|触发|变更|验证|会话): ?(.*)$/` :68；`FIELD_LABELS.some(缺字段) -> return undefined` :72。所以旧提交（没有依据/评估）必须继续通过：新增两项不能进这个「缺一个就不认」的检查。
- `MergeInput` :87 = `Pick<CommitFields,"kind"|"bundle"|"summary"|"changes"|"verification"> & {trigger?}`。`CommitFields` :14-27。
- `mergeEdit` :102-128：squash 合并后 :122 `formatCommitMessage({...input, trigger, purpose: edit.purpose, session: edit.sessionId})`，提交，然后 :125 `removeEditGit`、:126 `removeEdit(dataRoot, edit.name)`。`removeEdit`（H/harness-repo/src/edits.ts:189-193）同时删 `<名>.json` 和 `<名>.review.json`。
- `discardEdit` :146-165：归档提交 :150-158，标题 `放弃 <名>: <reason>`，正文 `目的`、`会话`，再跟 `extra`：触发（被动才有）、结果、用户理由、原因类型。:162 `removeEdit` 同样删 review。
- 归档读取：`ArchivedDetail` :168、`parseArchiveBody` :189-204，正则 `/^(目的|会话|触发|结果|用户理由|原因类型): ?(.*)$/`；`history()` :173 读 main 提交（带 `fields?`）和 refs/archive。

审阅文件在哪写、在哪删
- 路径 `<dataRoot>/harness/state/edits/<名>.review.json`：`reviewFile` H/harness-repo/src/edits.ts:201；`StoredReview = {schemaVersion:1, commitSummary, review}` :199；`readReview` :205，`writeReview` :219（原子写）。
- 写：被动提交 plugin-manager/src/edits.ts:410（`#submitPassive`，含 reason/evidence）；批准时重写 :611（`#applyApproved`，保留 reason/evidence/evaluation）；评估结束写入 evaluation :717（`#finishEvaluation`）。
- 删：只在 `removeEdit`（merge :126、discard :162）。

谁调用 merge、手里有没有审阅文件内容
- 调用点 1：plugin-manager/src/edits.ts:561（`#tail` 第 7 步，空闲/下一步立即生效路径）：`mergeEdit(dataRoot, record, {...merge, summary, changes: review.summary, verification})`。这里 `review`（PluginEditReview，含内存里的 reason/evidence/evaluation，被动时）就在手上；主动修改的 review 没有 reason/evidence。
- 调用点 2：plugin-manager/src/restart.ts:68（`finishPendingEdit`，重启或空闲后合并）：只有 `record.pendingMerge`（EditRecord 字段，contracts.ts:101，类型 `Omit<MergeInput,"trigger">`；写入处 edits.ts:521）。此时 review 不在手里，但被动修改的 `<名>.review.json` 仍在磁盘（removeEdit 在 mergeEdit 内才删）。
- 调用点 3（归档）：`discardEdit` 调用 edits.ts:349/354/357（提交失败的清理，没有 review 要带）、:779（`#discardNow`，被动拒绝/放弃时 review.json 在磁盘上）。
- 结论：「Host 在合并时从审阅文件抄」最稳的做法是让 `mergeEdit/discardEdit` 在 `removeEdit` 之前自己 `readReview(dataRoot, edit.name)`（同包 harness-repo，不用改调用点），取出 reason/evidence/evaluation 写进消息；或者在 :561 和 edits.ts:521 的 pendingMerge 里预先算好。前者对三个调用点一次覆盖，也覆盖重启后的 restart.ts。注意 merge.ts 目前 import 的是 `./edits.js` 的 `removeEdit`，加 `readReview` 同文件。
- 「变更」写到文本条目：`changes: review.summary`（:561、:521）。summarize 加上下文条目的行后自然进去，merge.ts 无需改。

要改的点
1. `CommitFields` 加 `rationale?: string`（依据）、`evaluation?: string`（评估）；`FIELD_LABELS` 不动（五项必须），另加 `OPTIONAL_LABELS = [["rationale","依据"],["evaluation","评估"]]`，顺序在「变更」后、「验证」前（设计 V3-03 3.1 示例）。注意设计示例用全角冒号 `：`，现有代码用半角 `: `，要统一成现有写法。
2. `formatCommitMessage`：必填五项之间插入可选两项（有值才写；主动修改按 3.2 也总有值）。`parseCommitMessage`：正则加 `依据|评估`；缺这两项不 return undefined。
3. `MergeInput` 的 Pick 加这两个可选字段；`pendingMerge` 的类型随之变（旧 record 没有，可选兼容）。
4. `discardEdit` 的 `extra`（:150）和 `ArchivedDetail`/`parseArchiveBody` 正则（:168、:189-197）加依据、评估；归档正文是逐行解析，值用 `oneLine`。
5. 评估文本如何生成（结论+数字+报告位置，或「未评估：原因」）：已有 `evaluationVerification`/`notEvaluated`（plugin-manager/src/passive.ts，被 edits.ts:22 引入、:613 使用）可复用；这是 plugin-manager 的函数，harness-repo 不能反向依赖，所以由 mergeEdit 读到 review 后只做「EvaluationOutcome -> 文本」需要把格式化函数下沉到 harness-repo 或让调用方传入文本。**没查清**：见末尾。

## 2. plugin-manager/src/edits.ts submit（约 262-268）

现状
- `submit(name, summary, context, extra: PassiveSubmitExtra = {})` :263-269；`PassiveSubmitExtra = {reason?, evidence?}` :88。:267 主动分支 `this.#submit(record, summary, {approval:{context}})` 不传 extra，被忽略。
- 入口：`PluginEditSubmitInput` plugin-manager/src/tools.ts:8（已有 reason/evidence，注释说主动忽略）；tools.ts:108-111 已解析并校验；plugin.ts:81 `port.submit(input, context)`；工具描述 tools.ts:51-63 写的是「被动必填」，主动也要带时描述要改。
- `EditRecord`（H/harness-repo/src/contracts.ts:81-102）存 `<dataRoot>/harness/state/edits/<名>.json`（`writeEdit` edits.ts:~167，原子写）。有 `purpose`、`sessionId`、`trigger?`、`pendingMerge?`，没有 reason/evidence。
- 主动流程的 review 来自 `#prepare` 的 `buildReview`（edits.ts:~470），主动时不写 review.json；pending-idle/restart 时 review 不在手里。

最小改法（两种，选一）
- A（推荐，复用已有机制）：主动 submit 时也 `writeReview(dataRoot, name, {schemaVersion:1, commitSummary, review:{...prepared.review, reason, evidence}})`——但主动流程的 prepare 在 `#submit` 内部，要把 extra 传进 `#submit`/`#tail`，在第 7 步前写入；`readReview` 要求 `review.kind==="plugin-edit"`（edits.ts(repo):209）已满足。优点：merge/discard 统一从 review.json 抄，restart.ts 路径也自然带上。注意 `#storedReview`（edits.ts:729）只对被动 record 读，不影响页面。
- B：把 reason/evidence 放进 `pendingMerge`/`Tail`，不新建文件；但 restart 路径与 discard 路径各需再传一遍，改动点更多。
- 无论哪种：主动没带 reason 时「依据」写「用户要求：<purpose>」，「评估」写「未评估：主动修改，用户当场验证」（设计 3.2）；这个兜底最好放在 mergeEdit 的格式化里（读不到 review 时）。evidence 的 sessionId 需要同样截断（`truncatePluginEditReview` 已处理）。

## 3. review.ts 与 PluginEditReview

- `buildReview` H/harness-repo/src/review.ts:42-73：算 `changedPaths`（:`changedPathsBetween` :30）、`reviewFiles`、`summarize`（:82-112，一句话一变化，只认插件包/插件/patch/工具）、`reviewChanges`（:164-169 -> `{tools:{added,changed,removed}, builtins:{replaced,disabled}}`），返回 `truncatePluginEditReview({...})` :63-76。
- 非插件文件改动（如 `bundles/<b>/context/...`）：summarize :104-106 只会落到「修改插件包 X」（还要排除 patch.yml 和插件目录）。要加：从 `changedPaths` 里挑 `bundles/<b>/context/` 前缀，算文本条目 id、方式、默认文本、最终文本、常驻长度变化。默认文本/最终文本需要文本登记表（V3-02）；在 review.ts 这个纯仓库函数里拿不到登记表，要传入（BuildReviewInput 加字段，plugin-manager/src/edits.ts:~473 调用处传）。
- 改动种类：Host 从 `changedPaths` 推断（上下文=有 `bundles/*/context/`；工具插件=改动插件 manifest.contributions.tools 非空；辅助插件=其他插件目录；只改 harness.yml/开关包=无）。历史提交：`changedPathsBetween(dataRoot, hash^, hash)`（review.ts:30，已存在，可直接用于历史提交）+ `readRepoAt` 读该 commit 的 manifest 判断是否提供工具。
- 类型 `PluginEditReview` S/runtime-v2/permission.ts:133-153（含 `PluginEditReviewChanges` :125）。`PLUGIN_EDIT_REVIEW_LIMITS` :155 与 `truncatePluginEditReview` :157+（`truncatePassiveFields` 只截 reason/evidence）。`pluginEditReviewProblem` :186-215，`pluginEditReviewChangesProblem` :231。新字段要同时加到：类型、problem 校验（否则被拒）、truncate（上下文 diff 文本会很长，需要字数上限）、400KB 总限（:155）。新字段全部可选，老审阅内容照常通过。
- 谁消费（加字段牵动）
  - 校验/落盘：session-journal/src/core-codecs.ts:271（`permission/asked` 的 `pluginEditReviewProblem`，journal codec，严格校验：未识别字段不报错但类型错会让整条事件失败）；packages/core/runtime/src/harness/evolution-approval.ts:4,17,25（`requestPluginEdit` 再次 truncate）；S/ipc/approvals.ts:3,47（IPC `review?`）；apps/desktop/src/main/runtime-v2/host-ports.ts:29。
  - 前端：apps/desktop/src/renderer/components/messages/PluginEditApproval.tsx（ReviewLine/ReviewDetails/FileRow）、plugin-edit-model.ts（headlineText/keyFactText 用 summary+changes）、harness-evolution/EvolutionDetail.tsx（BasisPane :86、EvaluationPane :102、ChangesPane :181）。
  - mock/测试：renderer/mock/harness-evolution-fixture.ts、mock/handlers.ts、mock/scenarios/plugin-edit.ts、renderer/test/plugin-edit-approval.test.tsx；S/test/plugin-edit-review.test.ts；harness-repo/src/test/evolution-history.test.ts；plugin-manager/src/test/edits-fixture.ts；core/runtime/src/harness/evolution-approval.test.ts。
  - 生产方：review.ts（buildReview）、plugin-manager/src/edits.ts（:409 被动补 reason/evidence；:605-611 批准后重建 review 时要把新增的「回放结果」像 evaluation 一样从 stored 里带回，否则丢；:717 评估写入处，回放结果同路径）。
- 提示：approval-card 的 journal 里存的是完整 review，新字段进 journal 会让每次审批事件变大（上限 400KB 已是兜底）。

## 4. history 查询与改进历史输入源

- `harness_inspect history`：tools.ts:20 QUERIES；`InspectHistoryView = {query:"history"} & HarnessHistory`（plugin-manager/src/inspect-types.ts:101）；数据来自 `history(dataRoot, limit|"all")`（merge.ts:173），输出 `HistoryCommit {commit,date,title,fields?}` 和 `ArchivedEdit {ref,name,commit,date,title,detail}`。即：提交带解析后的五字段，归档带 detail；没有文件清单、没有改动种类。加可选两字段后 `fields` 自动带出；改动种类需在 `history()` 里再对每个提交跑一次 `git diff --name-only hash^ hash`（O(提交数) 次 git 调用，"all" 时要注意 perf-memory 规范，建议懒算或限 N）。
- 页面用的结构：`evolutionHistory`（H/harness-repo/src/evolution-history.ts:11-37）从 `history(...,"all")` 映射成 `EvolutionHistoryEntry`：id（commit 或 ref）、title（`fields.purpose||summary`）、at、result、source。**不带** 依据/评估/种类。
- Harness 工程师输入源：plugin H/harness-engineer/src/sources.ts 的 `historySource`（:156-185）。`EditsHistoryPort`（:145-148）= `evolutionHistory()` + `evolutionEdits()`。overview 只输出 `日期 结果：标题（来源备注）`（:171，sourceNote :189-193）取最近 40 条（`HISTORY_SHOWN` :150）；处理中修改一行 `id（状态）：标题，statusNote` :176。要加种类/依据/评估：给 `EvolutionHistoryEntry` 加可选字段后，:171 拼接即可；依据/评估可能很长，概览要截断（建议一行一项，≤ 若干字符），全文留给 `harness_inspect history`。
- 注意该输入源依赖 `EvolutionHistoryEntry`，所以字段加在 shared 类型里，两处（页面、输入源）同时受益。

## 5. S/harness-evolution.ts 类型与组装位置

- `EvolutionEditSummary` :74-86：id,title,reason?,status,statusNote?,effective?。`EvolutionEditDetail = Summary & {runId?, review?: PluginEditReview}` :88-93（review 里含 evidence/evaluation，页面详情直接用）。`EvolutionHistoryEntry` :119-126：id,title,at,result,source；`EvolutionHistorySource` :107-117。
- 组装：
  - Edit 详情：plugin-manager/src/passive.ts:75-90 `toEvolutionDetail(record, stored)`；被 edits.ts:314-319 `evolutionEdits()`、:324-326 `evolutionEdit(name)` 调用；harness.evolution 服务（H/harness-engineer/src/service.ts:35 的 `EvolutionEdits` Pick；:309 `history()` 调 `evolutionHistory()`）转出。
  - 历史：evolution-history.ts:11-37（见上），edits.ts:330 薄封装。
- 加字段：Summary 加 `kinds?: EvolutionChangeKind[]`（上下文/工具插件/辅助插件）可从 `stored.review.kinds` 读；HistoryEntry 加 `kinds?`、`rationale?`（依据）、`evaluation?`（评估）；`evolution-history.ts` 从 `fields.rationale/evaluation` 填，kinds 从 `changedPathsBetween` 算（H/harness-repo/src/review.ts:30）。桌面 IPC/桥接（apps/desktop 的 harnessEvolution 通道）只传结构，不拆字段，类型改动自动穿透；前端展示组件另算。

## 6. 会话运行记录与 Host 的当前已批准提交 id

写在哪
- `RunManager`：packages/core/agent-service/src/run-manager.ts:224：`this.ledger.start(taskId, runId, {harnessId, generationId, revision}, {...configuration, harnessExecutionDigest?})`。注意 spec 说的 `harness {harnessId, revision, executionDigest}` 实际是 `{harnessId, generationId, revision}`；executionDigest 放在 configuration 的 `harnessExecutionDigest` 里（:224 末尾），子 Agent 的同样写法见 core/runtime/src/harness/agent-runtime-plugin.ts:95。
- 落盘 op:"start" 事件：task-ledger.ts:113 `eventCandidate(RUN_EVENT,{op:"start", sessionId, taskId, runId, harness, configuration})`（`start(...)` :105）。
- 校验（schema）：core/agent-service/src/task-events.ts:68-77：harness 必须是 {harnessId,generationId,revision}，**:73 多余键直接 `invalid()`**，`keys=["runId","taskId","harness","configuration"]`。所以把 commit 放进 `harness` 要改 :73 的允许键列表；放进 `configuration.harnessCommit` 则不动校验（configuration 只要 JSON）。类型：`HarnessIdentity` S/runtime-v2/tasks.ts:4（还有 core/agent-service/src/task-events.ts:22 的联合类型、`RunLease extends HarnessIdentity` run-manager.ts:35）。
- 读取方：stats-read-model/src/harness-stats-projection.ts:155（用 harnessId+revision 做 key）；rewind-cut.ts:34 只按 runId 匹配，不关心。
- lease 来源：`RunManagerOptions.acquire` run-manager.ts:49；运行时接线 core/runtime/src/harness/managed-runs.ts:48 `harnesses.acquire("main", signal)` -> harness-control `HarnessControl.acquire` H/harness-control/src/service.ts:206 -> `HarnessManager.acquire` composition/boot/src/harness-generations.ts:115-123 构造 lease `{harnessId, generationId, executionDigest, revision, scope, context, getService, release}`。lease 里没有 commit。
- Host 如何拿到当前已批准提交：`readApprovedState(dataRoot).approved.commit`（composition/boot/src/approved-state.ts:48-51；plugin-manager/src/edits.ts:~237 `#readApproved` 同样用它）。时序很重要：in-place 生效时 `applyInPlace`（service.ts:130）**先**生效、写 selection record（source=`edit:<名>`，不含 commit；`SelectionRecord` contracts.ts:9-12 只有 harnessId/revision/executionDigest/source/timestamp），**merge 之后**才 `writeApprovedState({approved:{...selection, commit: merged.commit}})`（edits.ts:~563）；idle/restart 路径在 restart.ts:75-76 同理。故一次 run 启动时读 approved.json，拿到的是「已合并的提交」，与新旧版本在窗口内可能短暂不一致（apply 与 write approved 之间启动的 run 会记成旧 commit）。启动即为内置时 `approved` 缺失或 `commit==="builtin"`（edits.ts #readApproved 已有这个分支），应写 `"builtin"`/不写。
- 加 commit 字段要改的文件（最小）：
  1. 让 `RunLease`/run-manager 能取 commit：最小做法是给 `RunManagerOptions` 加 `harnessCommit?: () => string|undefined`（由 managed-runs.ts:48 / agent-runtime-plugin.ts:65 注入，值来自 Host 读 approved.json 的函数；harness-control 已持有 `dataRoot` 且 `#startup.commit`（service.ts:104）保存了启动时的 commit，也可让 `HarnessLease` 带上），在 run-manager.ts:224 写入 configuration（或 harness）。
  2. 若写进 `harness`：S/runtime-v2/tasks.ts:4 `HarnessIdentity`、core/agent-service/src/task-events.ts:22,73、可能的 journal codec 注册（session-journal 里对 run/start 没有额外校验，见 grep：只有 task-events.ts 校验）、`SessionRunManager`/`service.ts:199`。若写进 `configuration.harnessCommit`：仅 run-manager.ts:224 + 读取方。
  3. 子 Agent 的 start（agent-runtime-plugin.ts:95）同样补。
  4. 统计/页面读取：harness-stats-projection.ts:155 不变；想按提交对会话做聚合再加。

executionDigest 算什么（composition/boot/src/harness-mount.ts:88）
- `sha256(stable({hostContractDigest, composition:{profileId, entries, hostCapabilities}, artifacts:[[id, artifact.artifactId]...排序], sharedServices:[...排序]}))`。
- **包含产物内容**：`artifactId` 是 `identity(manifest)`（cordis-adapter/src/plugin-artifact.ts:44-47,142）= hash(canonical(manifest))，manifest.files 里每个文件有 `integrity`（内容 hash，:139），只有 `plugin.source` 位置被抹掉。所以产物里任何文件内容变，artifactId 就变，digest 就变。
- 只有进入组合的产物才算：`artifacts` 是 `request` 里的产物。harness-control 只加载 patch 里有操作的包（service.ts:68-71 `patch.operations.some(op => operationBundle(op)===bundle)`；#editRequest service.ts:~168 同条件）。所以现在「只有 context/ 没有 patch 操作的包」不在 artifacts 里，digest **不会变**；而且 service.ts:105 的 `latest.executionDigest === handle.executionDigest` 会因此认为没变而复用旧 revision、不产生新 selection record。
- 对 V3：若纯上下文包按设计 8 节「带 context/ 的包也加载、有自己的产物」进入 `selection.bundles` 并进入组合 artifacts，则其文件内容变化会改变 artifactId 因而改变 digest，revision 会 +1（applyInPlace :132 `#record` 的 revision = expectedRevision+1，不检查 digest 是否变）。但如果仍然不进入 artifacts，digest/revision 都不变，run 记录里看不出区别，这时「提交 id」就是唯一能区分的东西——这正是 V3 要加 commit 的原因。
- `#applyPrepared`（service.ts:130-152）无论 digest 是否变都会 `replaceInPlace` 并追加 record（revision 加一）；启动路径（:105-108）才有「digest 相同就复用」判断。

## 没查清的
1. 评估文本格式化（`evaluationVerification`/`notEvaluated`，passive.ts）具体实现、能否下沉到 harness-repo：没读 passive.ts 的这两个函数，上面「可复用」是推断。
2. 主动修改 `#submit`（edits.ts 约 280-395）的完整结构：没读全，方案 A 里 extra 如何穿透到 `#tail` 需要看它的签名和 `Tail` 类型（edits.ts:103-113）；已确认 Tail 有 verification 但没有 reason/evidence。
3. `history()` 里给每个历史提交算改动种类的性能（"all" 时 N 次 git diff），perf 规范 `check:hot-path-reads` 是否会拦；没跑。
4. apps/desktop 的 harnessEvolution IPC 桥（preload/main handler）是否对 `EvolutionHistoryEntry` 做字段白名单：没读，只确认了 shared 类型是单一来源。
5. session-journal 是否有别处对 `run op:start` 做 schema（除 task-events.ts:68-77 外）：grep 只看到这一处，没逐个包确认；stats-read-model 读取时用 `record(data.harness)`，对多余键宽容。
6. 「运行记录里 harness {harnessId, revision, executionDigest}」与代码不一致：代码里 executionDigest 在 configuration.harnessExecutionDigest，harness 里是 generationId。设计文档第 11 项原文未读（只读了你指定的章节）。
