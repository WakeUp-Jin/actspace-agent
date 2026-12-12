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
- 库 = 交付记录：`deliveries.jsonl`（`SpaceDeliveries`，追加存储，callId + 绝对路径去重）。`sessionFacts` 投影在回放会话日志时顺带收集成功的 `present` 结果（相对路径按当时的工作区根——`session/workspace-set`，成员有工作树就是它的工作树——换成绝对路径），`sessionChanged` 每次把新看到的写进去；插件只在 `tool/result` 是 `present` 时才通知。`library(id)` 读内存里按路径合并的结果（最近一次交付的在前）再逐个 `stat` 填 `exists`，名字取名册，已移出成员取 `removedMembers` 里移出时留下的快照。`start()` 对没有「补过」标记的 Space（包括已归档的）把每个会话读一遍补记，做完写标记，这是整份读会话日志的低频一次性路径（调用处有 `perf-allow`）；新建的 Space 创建时就写标记。移出成员更早（没有 `removedMembers`）的会话号查不到，补不回。
- `removeMember` 在移出时记 `SpaceRecord.removedMembers`（名字、头像、会话号、时间）：名册删掉局部 Agent 后统计的「按 Agent」和库的交付者还要写它；移出前再读一次它的会话，把还没记的交付补进去。
- `messageStats(id)` 返回消息记录按方向的条数（`SpaceMessageCounter` 随索引逐条累加，不遍历），统计标签用。
- 服务器成员：`SpaceMember.location: "server"` + `serverMode: "agent" | "hand"`。加成员时经 `SpaceOptions.servers`（端口 `SpaceServerPort`，D 实现，Host 服务 `space.server-port`）查服务器：没有这台服务器是 `NOT_FOUND`，旧服务器（`capabilities.spaceMember` 不是 true）是 `SERVER_TOO_OLD`。成员照常建一条本机记录会话（带 agentId 和 space，不建工作树、不占「第一个本机成员」，不配本机模型）。`setServerMode` 切开关（只有 Space 设置里用户能切；没配模型打不开；打开时叫醒信箱里已有的信）；服务器去掉模型时开着的成员自动变手。手不收信：`deliver` 在任何写入前抛 `SERVER_IS_HAND`，`assertCanReceive` 给派活前检查用。服务器连不上的成员信照收但不叫醒；连回来时桌面端调 `wakeServerMembers(hostId)`。服务器被移除：名册记录没了，成员留着（只能移出，写入被准入拒绝）。
- 服务器的文件：`receiveServerFile` 分块收、校验大小和 sha256，写进 `spaces/<id>/received/<服务器名>/`（重名在扩展名前加 ` (2)`，名字里的分隔符换成下划线），交付记录带 `from: { hostId }`，库条目也带。协调 Agent 的 `send_file` 经 `sendFileToServer`：Space 工作目录或库里的普通文件（真实路径、不跟符号链接、20 MiB），再交给端口 `sendFile`。`openServerMembers(spaceId)` 读内存，工具可见性用。
- 移出成员或删除 Space 时将相关会话归档并 hold，保留文件。真正删除会话文件等通用删除会话功能一起做。

`pnpm --filter @actspace/space test` 包含真实追加存储、模拟会话、真实 AgentService 调度集成、审批假时钟和 1k/10k 增量读取测试。真实 Host 的端到端验收由批次验证执行；Host 的只读拒绝、共享仓库工作树接线在装配层完成。

## 启动与归属

协调会话归默认实例，指定或清除模型写入会话。Worker 跟随通用模型选择规则。服务统一调度续跑，Space 对恢复中的成员通知协调者。按实际开始的轮次识别叫醒，`results.json` 与 `viewed.json` 配合恢复未读结果。
