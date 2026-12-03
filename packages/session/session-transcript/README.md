# 会话记录

`session.transcript` 在轮次结束、标题变化和回退时维护 `<dataRoot>/sessions/<id>/transcript.md`。

纯渲染与事件折叠实现位于 `@actspace/session-journal`（`foldTranscript`、`renderTranscript` 等）。本包保留原同名导出；离线评估等不需要提示词装配的消费者直接依赖 `session-journal`。

## 历史输入材料

- `SessionTranscriptService.backfill()`：对服务的 `dataRoot` 补生成缺失或比 `journal.jsonl` 旧的记录，返回处理过的会话 id。复用 `render()` 和原子写入，逐个生成，每个会话之间让出事件循环。不存在会话目录时返回空列表；读取或渲染失败向调用者报错。
- `backfillTranscripts(dataRoot, renderer)`：同一补生成逻辑的独立入口，`renderer` 提供 `render(sessionId)`。
- `sessionInventory(dataRoot, sessions, updatedAfter?)`：把 `AgentApplicationContract.listSessions()` 的原始结果生成 JSONL，不要传侧栏分页结果。每行含 `id`、`title`、`createdAt`、`updatedAt`、`workspaceRoot`、`kind`（主会话／分叉／侧边对话／委派子会话）、`turnCount`、`transcriptPath`、`updatedSinceLastRun`。带 `harnessEngineer` 标记的会话不进入清单；不排除归档或委派子会话。
- `SessionTranscriptService.writeInventory(path, sessions, updatedAfter?)`：将上述清单原子写入调用者指定的运行目录。

`updatedAfter` 使用 ISO 时间。更新时间严格晚于该时间才标记为更新，相等时为 false；首次运行不传则全部为 true。清单保存元数据和记录路径，不复制对话正文。补生成应在生成清单之前完成；输入源注册与调度由 Harness 工程师包负责。
