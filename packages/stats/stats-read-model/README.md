# 统计读取

会话上下文的命令统计保留 `bash` 字段以兼容旧客户端。计入本机与借用的 Bash 和 PowerShell 调用、耗时及失败。本机 PowerShell 每次记一个 `pwsh`，不解析脚本、不保存脚本原文。借用的命令不解析程序。

会话目录与临时回退表共用同一个分页查询。分组、搜索、取行和侧边对话计数先排除内部手会话和工程师会话。全文搜索在全部命中项中按更新时间降序、会话编号升序翻页，多读一行判断是否有下一页。

Host 级插件 `stats-read-model` 提供 `stats.read-model`。会话 Runtime 经所选存储后端提供有界批次；Worker 在包内通过 `import.meta.url` 定位，开发和发布均消费同目录编译产物。SQLite 缓存、投影和查询来自原桌面主进程，统计口径不变。

Harness 级入口 `stats-query` 注册只读工具 `harness_stats`，参数与统计页 Harness 查询一致，省略内部 requestId，由工具生成。Host 必须将 `stats.read-model` 加入 Harness 共享服务列表。工具返回当前缓存和同步状态，首次查询可能尚在补齐。

`remote_hand` 的 `call` 动作按实际工具名计一次。用量与 Harness 查询把本机和借用的同名工具合计，`harness_tool_origin` 按会话和调用事件序号保留每次来源。本机来源为空。借用时先记请求指定的服务，收到结果后补全服务编号和名字。借用参数已脱敏，不推算本机命令、路径或重复调用。列服务、列工具和读取输出仍按 `remote_hand` 统计。

工程师标记通过查询源的会话头或全局摘要传给读取模型，存入现有 `index_state` 的 `harness-kind:<sessionId>`；会话类型仍在 `harness_session_meta` 查询与归档，不新增表或列。

`pnpm --filter @actspace/stats-read-model test` 覆盖原统计测试、生命周期、分类和搬迁对比。`migration-parity.test.ts` 使用三份会话日志和运行时统计文件，检查四种时间范围、四种原会话分类下的七类 Harness 查询、全局及会话用量查询和上下文历史。基准 `before-move.json` 是从搬迁前 HEAD 的桌面实现实际运行生成的结果；仅将随机索引代次固定，其他字段全部比较。

`node-host-process.test.ts` 在独立 Node 进程注入空会话读取端口，启动真实编译后 Worker 并查询，证明包不依赖 Electron；完整 agent-host 启动仍由仓库的 `pnpm test:agent-host:process` 验证。

## Space 成员

`getSpaceUsage` 合并本机会话投影和远程调用用量小结。只计已返回的结果，每个调用号一次，成员移出后保留原绑定。先合并同名工具再取前四名。多模型调用只提供整次费用，各模型只计次数并标记费用未知，成员和 Space 总费用按实际金额计入。读取活动时直接使用当前日志投影，不跨插件副本共享对象缓存。

## 续跑计数

统计投影先记任务来源和原任务引用，开始轮次时才在 `catalog_run_triggers` 记录实际触发。相同会话和轮次只计一次。续跑计为叫醒，重投通知不增加用户输入。普通会话缺省归属为 `agt_main`。
