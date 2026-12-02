# P3 会话标记和历史会话输入（分工计划，Codex high）

设计：[V2-01](../../../design-docs/自进化的方案设计/V2-01-Harness工程师-被动自进化.md) 第 6 节"会话要能被认出来"、7.1。

P0 已经在会话头上加了 Harness 工程师标记（`packages/session/session-journal/src/header.ts`，和 `lineage` 并列）。本包让这个标记生效，并为 Harness 工程师准备历史会话这个输入源要用的材料。

## 做什么

1. **创建带标记的会话。** `packages/core/agent-service/src/application.ts` 的 `createMainSession` 增加一个可选参数，传入就把标记写进会话头。P5 用它启动 Harness 工程师。照同一文件里第 376–384 行创建侧边对话的写法。
2. **把标记带到会话摘要上。** 主会话已经在 `RuntimeSessionSnapshot`、`RuntimeGlobalSessionSummary`（`packages/util/shared/src/runtime-v2/projection.ts`）和 `RuntimeSessionListItem`（`runtime.ts`）上加了可选字段 `harnessEngineer`，现在都还没有值。
   - 照 `lineage` 的走法把会话头的 `harnessEngineer` 带过去：`packages/core/runtime/src/projection/durable-session.ts` 第 77 行附近，`packages/core/runtime/src/session/session-controller.ts` 第 117 行（`summary`）和第 252 行（列表项）。
   - `session-controller.ts` 的 `create` 要能接收标记并写进会话头，第 1 条的 `createMainSession` 经由它创建。
   - 全局索引的摘要是存盘的（`summaryVersion`）。新增的可选字段不影响旧数据就不改版本号；需要改就照现有的升级写法。
   - P1 同批会读这个字段做统计分类，字段名和类型不要改。
3. **不出现在会话列表。**
   - `packages/util/shared/src/session-list-page.ts` 的 `paginateSessionSummaries`（第 33–37 行）：带标记的会话过滤掉，做法照过滤委派子会话（`isDelegatedSession`，第 5 行）。
   - 桌面端的列表是不是也走这里，要查清楚：
     - 渲染层 `apps/desktop/src/renderer/App.tsx` 第 1202 行按 `isChildSession` 再过滤一次，需要的话可以改。
     - `apps/desktop/src/main/runtime-v2/fixed-renderer-ipc.ts` 第 759 行生成 `isChildSession` 的地方属于 P1，**不能改**。如果非改不可，在报告里写出具体要改的那几行。
4. **老会话补生成 transcript。** 在 `packages/session/session-transcript/` 里加一个函数：给定 `dataRoot`，找出有 `journal.jsonl` 但没有 `transcript.md`、或者 transcript 比日志旧的会话，逐个生成。
   - 生成复用现有的 `render(sessionId)` 和 `writeAtomic`（`src/plugin.ts`、`src/render.ts`）。
   - 一次几百个会话也不能卡住：逐个生成，每个之间让出事件循环。
5. **会话清单。** 在同一个包里加一个函数，生成一份会话清单（Markdown 表格或 JSONL，由你定，写进 README）。
   - 每个会话一行：id、标题、创建和更新时间、工作区、类型（主会话、分叉、侧边对话、委派子会话）、轮数、transcript 路径，以及是不是某个时间之后才更新过（P5 传入上次运行的时间）。
   - Harness 工程师自己的会话不进清单。
   - 数据来自 `AgentApplicationContract.listSessions()`，或者 `SessionStorage.listSessionIds()` 加读会话头。
6. **测试**：标记从会话头带到摘要和列表项上；带标记的会话从列表里消失；补生成只生成缺的和旧的；清单的内容和排除规则。

## 能改

- `packages/core/agent-service/src/application.ts` 和它的测试
- `packages/core/runtime/src/projection/durable-session.ts`、`packages/core/runtime/src/session/session-controller.ts`，以及全局索引存盘相关的文件（只为带上 `harnessEngineer`），和它们的测试
- `packages/util/shared/src/session-list-page.ts` 和它的测试
- `apps/desktop/src/renderer/App.tsx`：只改会话列表过滤那几行
- `packages/session/session-transcript/` 整个目录

不能改：`header.ts`（P0 的）、`fixed-renderer-ipc.ts`（P1 的）、`packages/harness-evolution/`。

## 不做

- 输入源接口和把这些材料交给 Harness 工程师（P5）。
- 统计里的会话类型（P1）。
- 只读会话视图（P6）。

## 验证

```sh
pnpm --filter @actspace/agent-service test
pnpm --filter @actspace/runtime test
pnpm --filter @actspace/shared test
pnpm --filter @actspace/session-transcript test
pnpm --filter @actspace/desktop test
```

预期全部通过，新测试覆盖第 6 条的四件事。
