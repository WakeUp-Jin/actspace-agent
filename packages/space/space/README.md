# Space 服务

Host 全局的 `space.service`。`SpaceManager` 实现共享包的 SpaceService：Space 和成员的原子持久化、消息流水、跨会话信箱投递、结果通知、归档/取回/删除，以及按会话的补充上下文。

- `ready()` 只加载 Space 记录和追加存储；不依赖 agent.runtime。
- Space 指令（`SpaceRecord.instructions`）的正文存在 `<Space 目录>/AGENTS.md`，`space.json` 里这个字段固定写空字符串。`ready()` 读文件，之后以内存为准；`create` / `update` 改了才写文件，上限 64 KB。旧版本留在 `space.json` 里的正文在加载时搬进文件。`spaceInstructionsPath(dataRoot, spaceId)` 给出这个路径，启动层用它给规则标来源。规则见 [Space 与协调 Agent](../../../docs/design-docs/多智能体协作/agent-space-V1-03-Space与协调Agent.md) 第 2.1 节。
- Host 挂载 agent.runtime 后调用一次 `start()`，核对停用、角色和归档待办。运行时发现的本机续跑候选交给 `recoverMember`。
- 取回 Space 时，空信箱不会唤醒新一轮。恢复投递后，仍显示「停住」的本机会话按当前事实重新计算状态并推送给已打开的面板，保留未读结果。
- 会话和调度经 `SpaceRuntimePort`，插件在调用处取现有 AgentApplication/AgentService，不把 agent.runtime 注入装载依赖。
- 外部事件正文由订阅模块的 `formatExternalEvent` 生成，deliver 原样投递 `request.text`。`(spaceId, event.id)` 的稳定消息 id、信箱增量投影和消息索引共同保证崩溃重试不重复入箱。
- 正文只存收信会话；messages.jsonl 只存 80 字预览及索引。外部事件预览从 `request.event.text` 原文截取，用内部 `previewSource: "event"` 标记以免重启后误作旧包装；旧索引只在加载时将无来源标记且以 `<external_event source="` 开头的 external 预览统一显示为「（早期记录，没有保存内容预览）」，不尝试恢复未保存的正文、不重写日志。结果通知有稳定 id，本机用户直聊的轮次不通知。结果通知里关于看板的一段从 `space-board` 的 `openWorkOf` 读：成员名下没做完的任务；任务在别的任务下面时带上那条上级的进度，上级下面还有没派人的任务时多一行提醒；成员最近做完的任务有上级时也带一行，这样它做完一条、名下已经没有任务时，协调 Agent 仍然看得到那一块做到哪了。远程面板输入走成员调用。
- `sessionChanged(id)` 处理调度/审批/信箱变化。「有结果」= 这条会话最近一轮正常结束、且不是用户已看过的那一轮；`markViewed(spaceId, viewId)`（远程用成员编号，本机用会话编号） 记下已看的轮次，存在 Space 目录的 `viewed.json`（单独一个文件，不动 `space.json`，所以重启后保留，也不会让 Space 上下文版本加一）。正文流事件不进入 Space 实时事件通道。
- `observeAll(listener)` 推 Space 列表的变化（added / updated / removed，带 `SpaceSummary`）。`SpaceSummary.awaitingDecision` = 协调 Agent 和成员会话里没处理的审批数 + 没处理的「留下」提议数（`keepSuggested`，`dismissKeep` 或留下后清掉；点过「不用」的记进 `keepDismissed`，不再提议）+ 没处理的订阅提议数（经订阅服务的 `listProposals` 和 `observe` 保持最新；订阅服务取不到时按 0）；已归档的 Space 是 0。`SpaceSummary.workDir` = Space 设置过的目录，没设置就是 Host 的默认工作区（`defaultWorkDir`，左栏悬停提示用；改目录经 `#save` 推一条 updated）。
- 成员权限由 Space 默认模式和成员单独设置共同决定。新 Space 默认为 `auto-review`。本机直接切换会话，远程初始模式随首次调用发送。已有远程会话按绑定和版本改权限，只采用执行端返回的生效值。
- 尚无执行会话时每次改权限也递增版本，收紧会覆盖待发送的首信。首次提交尚未确认时先向执行方查原调用。统一切换失败会返回错误，保留已确认的单项变更和原 Space 默认值。离线改已有会话返回 `UNAVAILABLE`，同一远程请求号改正文返回 `CONFLICT`。
- 本机按发送返回的编号停止时，只停止已领取这封信的当前运行，未匹配或已结束返回空列表。切成手后，已保留的待审批调用获准后可立即发回文件。
- 收件按交付号在 `pending-deliveries/` 保存未完成的意图，硬链接前记录文件身份和目标路径。重启时按设备号、文件号和创建时间核对成品，复核大小和摘要后补记交付。暂存名被替换时保留替换文件。证据不足时该编号返回 `CONFLICT`，其他编号仍可收件。
- 归档/恢复时暂停/重连订阅，删除先清理订阅与密钥，再移除 Space 目录。删除等待投递结束时，再次归档或恢复返回冲突。若删除失败，恢复时重新读取仍有效的订阅提议，更新待处理数。Space.observe 转发看板和订阅变化。订阅服务在调用处延迟获取，避免依赖环。
- 创建时省略工作目录、更新时传 `workDir: null` 都取 Host 默认工作区。和手选目录一样，校验绝对路径后存入 Space，并传给协调 Agent 和本机成员会话。成员已有独立工作树时保留工作树。没有可用目录时提示选择目录。
- 库用 `deliveries.jsonl`（`SpaceDeliveries` 追加存储）按 callId 和绝对路径去重。`sessionFacts` 投影收集成功的 `present` 结果，相对路径按会话头的 `cwd` 和后续 `session/workspace-set` 确定的交付时工作区解析。`sessionChanged` 只写新增交付，插件只为 `present` 通知工具结果。`present`、命令交付和远程文件落盘（含恢复补记）共用 `SpaceDeliveries.record`。写入使清单变化后，`observe(id)` 每批推一次 `library-changed`，打开的库面板立即重读。`library(id)` 按路径合并，最近交付的在前，逐个 `stat` 填 `exists`。名字取名册，已移出成员取 `removedMembers` 里的快照。启动直接加载交付记录，不扫描成员会话补记。
- `removeMember` 在移出时记 `SpaceRecord.removedMembers`（名字、头像、会话号、时间）：名册删掉局部 Agent 后统计的「按 Agent」和库的交付者还要写它；移出前再读一次它的会话，把还没记的交付补进去。
- `messageStats(id)` 返回消息记录按方向的条数（`SpaceMessageCounter` 随索引逐条累加，不遍历），统计标签用。
- `members.ts` 的 `localMember` 用本机信箱，`remoteMember` 用连接服务。加入时核对名册、调用能力和用户转发方向，保存成员绑定和实例地址。第一次发信或发文件才在执行方建会话。本机没有远程成员的日志或工作树。
- `spaces.sendMember` 按请求号去重，离线进入发件箱。`spaces.stopMember` 可取消指定调用或整个成员。状态分别列出连接、待送达、排队、执行、等审批和过时标记。只有默认实例可切成手，继续已开始的任务，取消其余任务并逐个通知协调者。移出后停用旧绑定。离线归档和随后恢复按序送达。
- 群发信在 `pending-mail/` 逐个记录收件人、投递和唤醒进度。重启只补未完成的步骤，按原绑定和信件编号去重，全部完成后清除进度。
- 每个结果只投一封信，入箱和叫醒分别记进度。审批等满十分钟按审批编号提醒一次。统计包括已移出成员的调用用量，按成员编号归属。
- 来访成员用任务自己的绑定和调用号发信、读写看板和交文件。消息断线排队。双向文件共用分块摘要和交付号查询，限制 20 MiB，协调者只能发工作目录或库里的普通文件。
- 移出成员或删除 Space 时将相关会话归档并 hold，保留文件。真正删除会话文件等通用删除会话功能一起做。

`pnpm --filter @actspace/space test` 包含真实追加存储、模拟会话、真实 AgentService 调度集成、审批假时钟和 1k/10k 增量读取测试。真实 Host 的端到端验收由批次验证执行；Host 的只读拒绝、共享仓库工作树接线在装配层完成。

## 启动与归属

协调会话归默认实例，指定或清除模型写入会话。Worker 跟随通用模型选择规则。服务统一调度续跑。协调者因普通失败或步数上限暂停时，新成员结果能叫醒它。主动暂停和连续两次叫醒未完成仍等用户操作。中断通知与重复投递保留暂停。服务端的来访 Worker 需要已持久化的会话绑定，且角色和 Space 编号均匹配。按实际开始的轮次识别叫醒，`results.json` 与 `viewed.json` 配合恢复未读结果。

同一条续跑链按原轮次和结局去重。中断只通知一次。即使协调者已读中断信，完成、失败或停止仍另投一封，包含最后答复或错误。
