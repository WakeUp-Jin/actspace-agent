# Space 服务

Host 全局的 `space.service`。`SpaceManager` 实现共享包的 SpaceService：Space 和成员的原子持久化、消息流水、跨会话信箱投递、结果通知、归档/取回/删除，以及按会话的补充上下文。

- `ready()` 只加载 Space 记录和追加存储；不依赖 agent.runtime。
- Host 挂载 agent.runtime 后调用一次 `start()`，扫描未归档 Space 的未读来信和被中断轮次。
- 会话和调度经 `SpaceRuntimePort`，插件在调用处取现有 AgentApplication/AgentService，不把 agent.runtime 注入装载依赖。
- 外部事件正文由订阅模块的 `formatExternalEvent` 生成，deliver 原样投递 `request.text`。`(spaceId, event.id)` 的稳定消息 id、信箱增量投影和消息索引共同保证崩溃重试不重复入箱。
- 正文只存收信会话；messages.jsonl 只存 80 字预览及索引。外部事件预览从 `request.event.text` 原文截取，用内部 `previewSource: "event"` 标记以免重启后误作旧包装；旧索引只在加载时将无来源标记且以 `<external_event source="` 开头的 external 预览统一显示为「（早期记录，没有保存内容预览）」，不尝试恢复未保存的正文、不重写日志。结果通知有稳定 id，来自用户直聊的轮次不通知。
- `sessionChanged(id)` 处理调度/审批/信箱变化。「有结果」= 这条会话最近一轮正常结束、且不是用户已看过的那一轮；`markViewed(id)` 记下已看的轮次，存在 Space 目录的 `viewed.json`（单独一个文件，不动 `space.json`，所以重启后保留，也不会让 Space 上下文版本加一）。正文流事件不进入 Space 实时事件通道。
- `observeAll(listener)` 推 Space 列表的变化（added / updated / removed，带 `SpaceSummary`）。`SpaceSummary.awaitingDecision` = 协调 Agent 和成员会话里没处理的审批数 + 没处理的「留下」提议数（`keepSuggested`，`dismissKeep` 或留下后清掉；点过「不用」的记进 `keepDismissed`，不再提议）+ 没处理的订阅提议数（经订阅服务的 `listProposals` 和 `observe` 保持最新；订阅服务取不到时按 0）；已归档的 Space 是 0。`SpaceSummary.workDir` = Space 设置过的目录，没设置就是 Host 的默认工作区（`defaultWorkDir`，左栏悬停提示用；改目录经 `#save` 推一条 updated）。
- 成员权限：`SpaceRecord.memberPermission`（`default | auto-review | full-access`）是协调 Agent 和所有成员会话共用的权限模式。新建 Space 写 `auto-review`；协调 Agent、每个初始成员、`addMember`（含协调 Agent 用工具建的局部成员）建完会话立刻经 `SpaceRuntimePort.setPermissionMode` 套用，失败按建会话失败回滚。`update({ memberPermission })` 先存记录，再逐个切换协调 Agent 和成员会话（包括单独改过的）；单个会话失败只记 `onError` 并跳过，不让保存失败。缺字段就是「还没升级」的标记：`start()` 恢复时对活跃 Space 把所有会话切到 `auto-review`，全部成功才写字段，有失败这次不写、下次启动重试；已归档的 Space 会话被 hold（切换会 `SESSION_BUSY`），不在恢复时处理，`restore` 释放 hold 后补做。加载和 `freezeSpace` 不补默认值。
- 归档/恢复时暂停/重连订阅，删除先清理订阅与密钥，再移除 Space 目录；Space.observe 转发看板和订阅变化。订阅服务在调用处延迟获取，避免依赖环。
- 移出成员或删除 Space 时将相关会话归档并 hold，保留文件。真正删除会话文件等通用删除会话功能一起做。

`pnpm --filter @actspace/space test` 包含真实追加存储、模拟会话、真实 AgentService 调度集成、审批假时钟和 1k/10k 增量读取测试。真实 Host 的端到端验收由批次验证执行；Host 的只读拒绝、共享仓库工作树接线在装配层完成。
