# R6 会话记录调查（只读）

## 1. 文件头可选字段 harnessEngineer
- 类型：`packages/session/session-journal/src/header.ts:54`（`SessionHeaderV1.harnessEngineer?`，与 lineage 并列）；标记类型在 `packages/util/shared/src/harness-evolution.ts:15`（`HarnessEngineerSessionMarker = {runId}`）。
- 校验：`header.ts:102` 调 `validateHarnessEngineerMarker`（`header.ts:156-160`，严格：未知键直接拒绝）。space 字段要照样写一个 validate（spaceId 字符串，role 限 coordinator|worker）。
- 写入：`SessionController.create(..., harnessEngineer?)` 在 `packages/core/runtime/src/session/session-controller.ts:341` 带入 `createSessionHeader`；上游 `application.ts:42/137/337-338` 的 `createMainSession` 参数逐层传。`createSessionHeader`（`header.ts:67`）是 `...input` 展开，所以新字段只需加进 `CreateSessionHeaderInput`（自动由 Omit 得出）。
- schema 版本：**没动**。`SESSION_FORMAT_VERSION=1`、`SESSION_BACKEND_SCHEMA_VERSION=1`（`header.ts:5,7`），旧日志没有该字段即可，可选字段不升版本。
- 读取（要同步加 space 的地方）：
  - 快照：`packages/core/runtime/src/projection/durable-session.ts:78`（`...(header.harnessEngineer ? {...} : {})`）。
  - 快照/摘要/列表项类型：`packages/util/shared/src/runtime-v2/projection.ts:55-56`、`:386-387`；`runtime.ts:24`（`RuntimeSessionListItem`）。
  - 摘要构造：`session-controller.ts:117`（`summary()`，末尾带 harnessEngineer）；列表项构造 `session-controller.ts:252`。
  - 查询源（统计库用）：`packages/session/session-persistence-jsonl/src/query-reader-worker.ts:124`（header 里逐字段挑，要加 space）；`packages/session/session-storage/src/index.ts:28`（`Pick<SessionHeaderV1,...>` 要加 "space"）。
  - 统计库：`usage-read-model.ts:26,434,631,635`、`usage-catalog-projection.ts:10`、`usage-read-model-worker.ts:49,193`、`usage-catalog-fallback.ts:8,26`。

## 2. 可变会话记录先例（有，现成）
- 事件类型：`session/title-set`、`session/pinned-set`、`session/archived-set`、`session/workspace-set`，类型定义在 `packages/util/shared/src/runtime-v2/core-events.ts:74-77`；codec 白名单 `packages/session/session-journal/src/core-codecs.ts:~59`（新事件 `session/agent-set` 要登记在这）。
- 写入：`application.ts:433-435`（`updateSessionMetadata`，`coreEvent(...)` + `session.appendMany` + `flush`）；工作目录 `application.ts:453`。
- 投影成当前值：
  - `packages/session/session-projection/src/facts.ts:27-35`：`registry.register("metadata", ...)` reducer，title/pinned/archived 取最新事件；`facts.ts:93 sessionFacts()` 读出。
  - 单字段的写法见 `durable-session.ts:44-47`（`workspaceRoot` 投影，init 取 header.cwd，被 `session/workspace-set` 覆盖）——`ownerAgentId` 最像这个：新增一个 projection key，init 为 null，`session/agent-set` 覆盖。
  - 投影状态有 `stateVersion`，变了会让 journal 缓存失效重放（`session-projection-cache/src/journal-cache.ts:67,85-88`），无需手动迁移。
- 存在哪：就是会话 JSONL 日志本身（事件）；统计库另有一份同样投影（`usage-catalog-projection.ts:27-30`，要加 `session/agent-set`）。
- **重要**：回退（rewind）时设置类事件要保留最新值：`packages/core/agent-service/src/rewind-cut.ts:26` 的 `SETTING_TYPES`，`session/agent-set` 必须加进去，否则回退到更早处会丢归属。

## 3. 摘要与全局索引
- 全局索引：纯内存，`packages/session/session-projection-cache/src/global-index.ts`（`GlobalSessionIndex`，注释写明"可丢弃，日志重放即重建"）。不落盘；`ensureGlobalIndex`（`session-controller.ts:120-132`）启动后首次浏览时遍历所有会话重读模型重建。所以加字段**无需迁移**，下次启动自动带新字段。摘要类型 `RuntimeGlobalSessionSummary`：`runtime-v2/projection.ts:36-57`，其 `summaryVersion` 现为 2（`session-controller.ts:117`、`usage-read-model.ts:430`）；仅是记号，没有基于它的自动重建逻辑（建议加字段时顺手升 3，非必需）。
- 另一份：SQLite 统计库（`session_catalog` 表，列表分页走它），schema 在 `packages/stats/stats-read-model/src/usage-read-model-schema.ts:21`（`PRAGMA user_version = 18`）；worker 打开时 `usage-read-model-worker.ts:128-129` 版本不等于 18 直接抛 "schema mismatch; rebuild required"，调用方（`usage-read-model.ts:376`，"rebuilding"）删库重建。v16 就是靠升版本触发重建（schema.ts 注释 12-17 行）。
- 不重建的加列先例：`usage-read-model-worker.ts:339-346 addSideChatColumn`（`ALTER TABLE ADD COLUMN`，启动时补，旧库不重建）。harnessEngineer 则没有加列，存在 `index_state` 表里 key=`harness-kind:<sessionId>`（`usage-read-model-worker.ts:193`、`usage-catalog-projection.ts:10`）。
- 结论：要给 session_catalog 加 `owner_agent_id`/`space_id`/`space_role` 列：(a) 照 addSideChatColumn 补列，但旧会话该列为 NULL，而 space 会话是新功能所以无旧数据问题；ownerAgentId 来自新事件，同样旧会话为 NULL 即正确。所以 **不必升 user_version**，补列即可；若想让索引重扫一遍则升到 19（要同时改 schema.ts:21 和 worker:129 两处 18，以及注释）。

## 4. 列表过滤点与排除先例（可以照抄）
三层，各层都要加 space 过滤：
1. SQL 分页（桌面本地主路径）：`usage-read-model-worker.ts:288、302、325` 三处 conditions 都含 `is_child_session=0`、`side_chat_parent_id IS NULL`、`VISIBLE_SESSION`；`VISIBLE_SESSION`（`:334`）= index_state 里 harness-kind 不是 harness-engineer。要加 `space_id IS NULL`（有列时）或再加一个类似 VISIBLE 的条件。`toSessionListItem`（`:348`）要多输出 `ownerAgentId`，并在 `session-list.ts:38` 附近的 `SessionListItem` 类型加字段。
2. 内存分页（远端主机/RPC）：`packages/util/shared/src/session-list-page.ts:37,39`：`!item.harnessEngineer && !isDelegatedSession(lineage) && sideChatParentId===undefined` 的 filter，space 同样在 `:39` 加 `&& !item.space`；`agent-host/src/rpc.ts:109,113,286 #visible` 另有一层过滤。
3. 桌面 IPC 侧：`apps/desktop/src/main/runtime-v2/fixed-renderer-ipc.ts:134`、`remote-hosts/desktop-adapter.ts:187`（按 archived+isDelegatedSession 过滤）。
- 其它要排除 harnessEngineer 的地方，space 会话也要想一遍：`harness-engineer/src/sources.ts:70`、`session-transcript/src/history.ts:32`、`session-transcript/src/plugin.ts:91`（会话历史搜索）、`replay-session.ts:24`、`harness-stats.ts`（统计归类）。
- 子会话（delegation）走 lineage.origin 判断，harness 工程师走头标记；space 的做法与后者一致，直接照抄 harnessEngineer 的路径即可（头字段 → 快照 → 摘要 → 列表项 → 三处过滤）。

## 风险/提醒
- `validateHarnessEngineerMarker` 严格拒绝多余键；space 校验同理，且升级后旧版本程序读到带 space 的日志会因 header 校验写法不同而表现不同（旧版未识别的键 header 校验本身不拒绝顶层未知键，仅 marker 内部严格）。
- `session-storage/src/index.ts:28` 的 Pick 类型和 `query-reader-worker.ts:124` 的手挑字段容易漏。
