# 会话记录

`session.transcript` 在轮次结束、标题变化和回退时维护 `<dataRoot>/sessions/<id>/transcript.md`。

纯渲染与事件折叠实现位于 `@actspace/session-journal`（`foldTranscript`、`renderTranscript` 等）。本包保留原同名导出；离线评估等不需要提示词装配的消费者直接依赖 `session-journal`。

## 历史输入材料

- `SessionTranscriptService.backfill()`：对服务的 `dataRoot` 补生成缺失或比 `journal.jsonl` 旧的记录，返回处理过的会话 id。复用 `render()` 和原子写入，逐个生成，每个会话之间让出事件循环。不存在会话目录时返回空列表；读取或渲染失败向调用者报错。
- `backfillTranscripts(dataRoot, renderer)`：同一补生成逻辑的独立入口，`renderer` 提供 `render(sessionId)`。
- `sessionInventory(dataRoot, sessions, updatedAfter?)`：把 `AgentApplicationContract.listSessions()` 的原始结果生成 JSONL，不要传侧栏分页结果。每行含 `id`、`title`、`createdAt`、`updatedAt`、`workspaceRoot`、`kind`（主会话／分叉／侧边对话／委派子会话）、`turnCount`、`transcriptPath`、`updatedSinceLastRun`。带 `harnessEngineer` 标记的会话不进入清单；不排除归档或委派子会话。
- `SessionTranscriptService.writeInventory(path, sessions, updatedAfter?)`：将上述清单原子写入调用者指定的运行目录。

`updatedAfter` 使用 ISO 时间。更新时间严格晚于该时间才标记为更新，相等时为 false；首次运行不传则全部为 true。清单保存元数据和记录路径，不复制对话正文。补生成应在生成清单之前完成；输入源注册与调度由 Harness 工程师包负责。

## Worker Agent 的记录

带 `ownerAgentId` 的 Worker 会话使用「属于你的记录」提示，只列最近 20 条：标题、更新时间、Space id（没有时为单独聊）和 transcript 路径。普通底座会话继续使用原来的会话目录提示；会话归属变化后，下一次装配立即切换提示。

- `SessionTranscriptService.queryOwnSessions(sessionId, query?)`：按当前会话的 Agent 归属查询记录，不能传入其他 Agent id。`query` 匹配标题关键词；`updatedAfter` / `updatedBefore` 按最近活动时间过滤；`after` 是上次返回的 `nextCursor`。每次最多扫描 500 条会话摘要，匹配稀疏时仍返回继续查询的游标，不读日志或 transcript 正文。
- `AGENT_HISTORY_TOOL` 与 `createAgentHistoryExecutor(service)`：`session_history` 工具的定义和执行器。Host 服务提供查询，Harness 的工具插件负责注册；本 Host 插件不注入 Harness 的 `tools.runtime`。
- `isSessionTranscriptReadPath(dataRoot, canonicalPath, {sessionId, owners})`：`owners` 提供名册的 `ownerOf`。Worker 只免审批读取同一 Agent 的全部 transcript（不限于提示里的 20 条）；其他 Agent 或无归属的记录继续走普通审批。每次判断只查内存。底座保持现有权限策略。调用方必须传入第三参才能启用按 Agent 限定范围。

Space 的协调和 Worker 会话都保留 transcript 生成能力，不在本包底层排除。`sessionInventory` 同时输出可选的 `ownerAgentId` 和 `space: {spaceId, role}`；调用者应先按 Agent 或 Space 过滤它要导出的原始会话列表。
