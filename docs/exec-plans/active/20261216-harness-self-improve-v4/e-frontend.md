# E 桌面端（步骤计划）

执行者：Sonnet（`sonnet-worker`）。等 A、C、D 的共享类型改完再开始（批 2）。先读 `AGENTS.md`、[计划总览](README.md)的「约束」和[实现约定](contract.md)第 4、7、8、9 节。规范只用到 `docs/design-docs/frontend/front-文案与状态表达规范.md` 第 2、4 节。

这个包没有新版面，全部是照下面的清单改。行号是 2026-12-16 的，对不上时按符号名找。

## 能改的文件

- `apps/desktop/src/renderer/components/harness-evolution/`
- `apps/desktop/src/renderer/mock/harness-evolution-fixture.ts`、`mock/harness-stats-fixture.ts`
- `apps/desktop/src/renderer/test/` 下的 `harness-evolution-*.test.tsx`、`harness-evolution-model.test.ts`、`harness-stats-page.test.tsx`
- `apps/desktop/src/main/ipc/direct.ts`、`apps/desktop/src/main/ipc/guards.ts`、`apps/desktop/src/main/test/ipc-guards.test.ts`
- `docs/design-docs/frontend/front-统计页规范.md`
- `docs/design-docs/自进化的方案设计/V2-03-Harness自进化页与接口.md`

共享类型（`packages/util/shared/`）不改。发现类型和[实现约定](contract.md)对不上，停下写进报告。

## 步骤

### 1. 「已过期」改成「需要更新」

1. `components/harness-evolution/evolution-model.ts`
   - `processingStatus`（约 140–148 行）：去掉 `expired` → 「已过期」，加上 `needs-update` → 「需要更新」。
   - 状态说明（约 155 行）：原来那句「…Harness 工程师下次运行时会改好再提交。」改成「和现在的版本合不上，等 Harness 工程师更新后重新申请。」
   - `decidedView`（约 213 行）：`已过期：${message}` 改成 `需要更新：${message}`，对应的结果类型从 `expired` 改成 `needs-update`。
2. `components/harness-evolution/EvolutionProcessing.tsx`
   - 文件头注释（约 11 行）和按钮条件（约 64–65 行）里的 `expired` 改成 `needs-update`。
   - 这一行原来的「放弃」按钮（调 `harnessEvolutionApi.abandon`）换成「拒绝」。点了以后出现和待审核行同一个理由输入框，提交时调 `harnessEvolutionApi.decide`，决定是 `reject`，带上理由。
   - 理由输入框现在是 `EvolutionPending.tsx` 里的 `ReasonBox`（约 120–147 行）。把它挪到 `evolution-ui.tsx` 导出，两处共用，样式和文字不变。
   - `failed` 这一行的「重试」不动。
3. 全目录搜 `abandon(`，不应再有调用。

预期：`needs-update` 的行出现在「处理中」，没有「批准」按钮，有「拒绝」。

### 2. 历史里显示放弃的原因

`components/harness-evolution/evolution-model.ts` 的 `historySource`（约 288–299 行）：

- 去掉对 `abandonedBecause` 的判断和「评估变差，自己放弃了」这句固定文字。
- 条目带 `abandonedReason` 时显示「放弃原因：<原因>」，写法和现有的「你的理由：<理由>」一致。

### 3. 运行设置里的云端

`components/harness-evolution/EvolutionSettingsDialog.tsx`：

- 约 17 行：`CHECK_LABEL` 里的 `"daytona-api-key": "Daytona API key"` 改成 `"modal-token": "Modal 登录信息"`。
- 约 131 行：「本机用 Docker 跑；云端用 Daytona。」改成「本机用 Docker 跑；云端用 Modal。」
- 约 158 行：数据集这一组的说明改成「评估用的题。你自己建的题按 Agent 分开，放在数据目录的 tasks 文件夹里，会一起带上。」
- 约 65 行的代码注释里有 Daytona，一起改。
- 切到云端时的确认文字和按钮（约 136、138 行）不动。

### 4. 主进程去掉 `abandon`

- `apps/desktop/src/main/ipc/direct.ts` 约 88 行：删掉 `contract.harnessEvolution.abandon` 这个处理函数。
- `apps/desktop/src/main/ipc/guards.ts` 约 199 行：删掉对应的一行。
- `apps/desktop/src/main/test/ipc-guards.test.ts` 约 169–185 行：删掉对应的断言。

### 5. 模拟数据

- `mock/harness-evolution-fixture.ts`
  - `MOCK_EVOLUTION_EDITS`（约 98–106 行）：`expired` 的那一条改成 `needs-update`。
  - `MOCK_EVOLUTION_HISTORY`（约 109 行起）：放弃的那一条去掉 `abandonedBecause`，加 `abandonedReason: "评估里 3 道题变差，改法不对"`。
  - 环境检查（约 258–267 行）：`daytona-api-key` 改成 `modal-token`，说明文字「没有设置 DAYTONA_API_KEY」改成「没有 Modal 登录信息」。
  - 模拟的服务里去掉 `abandon`。
- `mock/harness-stats-fixture.ts` 约 345 行：删掉 `context-churn` 这条提醒。`MOCK_CHURN_SOURCE_KEY` 如果只剩这一处用就一起删；来源行的 `changeRate`（约 217 行）和 `misSleepRate`（约 261 行）是数字，不动。

### 6. 测试

- `test/harness-evolution-page.test.tsx`：已过期的用例改成需要更新（按钮是「拒绝」，提交后调 `decide`）；约 465 行的 Daytona 改成 Modal。
- `test/harness-evolution-model.test.ts`：状态文字、`historySource` 的断言跟着改；加一条「带 `abandonedReason` 时显示放弃原因」。
- `test/harness-stats-page.test.tsx` 约 110–117 行：点「上下文来源变化频繁」那条提醒的用例，改成点模拟数据里还在的「占用高、使用少」那条；两个「常变 · 打断缓存」胶囊的断言单独留着，它们来自数字，不来自提醒。

### 7. 文档

- `front-统计页规范.md` 约 98 行：跳转目标里去掉「Skill 从未被读取」「误睡率」「上下文来源变化频繁」三项，句子理顺。
- `V2-03-Harness自进化页与接口.md`：状态里的「已过期」改成「需要更新」并写明这时不能批准、用户可以拒绝；用户一侧的「放弃」去掉；约 112、115 行的 Daytona 改成 Modal；`abandon` 从接口列表里去掉。

## 验证

```sh
pnpm --filter @actspace/desktop typecheck
pnpm --filter @actspace/desktop test
pnpm check:frontend-tokens
pnpm check:frontend-theme
pnpm check:renderer-bridge
pnpm check:ipc-channels
pnpm check:docs
```

预期全部通过。界面截图不在这个包里做，由 F 包统一看。

## 交回

改了哪些文件；上面每条命令的结果；和这份清单不一样的地方及原因；没做完的部分。不提交，不改计划总览。
