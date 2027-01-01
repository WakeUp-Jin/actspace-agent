# Space 会话工具

Harness 插件 `tools.space` 提供 Space 内的工具，按会话的 Space 角色分发：

- 协调 Agent：`message_agents`、`add_member`、`update_member`、`suggest_keep`、`board_read`、`board_update`、`board_plan`、`assign_task`、`reply_external`、`propose_subscription`。
- Worker：`message_agents`、`board_read`、`board_update`。
- `session_history`：只给有非默认所属 Agent 的会话（Space 的 Worker、非 Space 的 Agent 直聊），缺省和 `agt_main` 都没有。普通会话长成 Agent 时，从下一轮开始提供。

- 协调 Agent 常备 `send_file`（电脑 → 服务器成员），本机 Worker 没有。服务器成员增减、开关和 Space 归档、恢复都不改变工具定义。执行时先检查归档，再检查是否有开启的服务器成员。
- `message_agents`、`board_read`、`board_update` 和 `send_file` 的名字、说明、参数 schema 抽在 `@actspace/tool-space/definitions`（不依赖任何服务），服务器上的 `tool-space-remote` 取同一份，只有执行不同。`texts.ts` 里这几条说明的默认值就是那里的常量。

每套组合只由本插件登记工具名。列出工具和执行时均先查本机 Space 的成员关系，再核对文件头。来访 Worker 须有当前任务的回程，且 Space 编号相同，才会用 `tool-space-remote` 提供的四个执行器。普通会话没有成员工具。默认实例沿用底座组合，不开放 `session_history`。

来访工具按执行任务附带的绑定请求对端服务。对端用 `createSpaceOperations` 复用本机的收信人检查、看板权限和归档限制。离线时只允许发信排队。协调 Agent 发送文件时用会话、运行和工具调用编号生成交付编号。

工具调用同时检查会话文件头和 Space 当前成员关系，不信任模型传来的身份；Worker 直接调用协调工具（捕获的执行器也一样）会收到 `BOARD_PERMISSION_DENIED`。已归档的 Space 拒绝 Space 工具调用，历史查询仍按会话归属开放。

名册摘要里服务器 Agent 带标记：配了模型的是「 · 在服务器上，看不到本机文件」，没配模型的是「 · 在服务器上，没配模型，只能当手」。`assign_task` 派给手时在建任务前就拒绝（`SERVER_IS_HAND`），看板上不留任务。

## 协调 Agent 加成员和派活

协调 Agent 复用子智能体插件的 `list_subagent_models` 查看可用模型键和推理档位。`agent-factory` 仍然禁止它直接创建或联系子智能体。小的查找它自己做，大的调查和需要交付结果的工作通过 `assign_task` 派给 Space 成员。加成员失败时提示协调 Agent 修正参数或向用户报告原因。

协调 Agent 的提示词要求它在同一轮派完当前能开工的任务，说明分工后结束本轮。成员独立工作，用户可以继续与协调 Agent 对话。收到结果通知后，协调 Agent 核对交付，再安排依赖这份结果的任务。比如修复后再派验收，派验收时写清改动位置和验收标准。

`add_member` 拉入全局 Agent 时只填 `agentId`，新建局部成员时填 `name`、`description` 和 `guidance`，`model`、`reasoning_effort` 和 `workDir` 可选。名字写成员负责的范围，描述写负责什么、不负责什么；描述为空返回 `descriptionRequired`，和本 Space 其他成员重名由 Space 服务返回 `memberNameTaken`。空白字符串按未填处理，非空的工作指引保留原有排版。两组参数都有非空值、必填项缺失或字段类型错误时返回 `INVALID_ARGUMENT`，不会调用成员服务。

`update_member` 接受 `agentId` 和要改的字段。可改名字、描述、工作指引、模型、推理档位或工作目录，名字不能和其他成员相同。工具只修改当前 Space 的本机局部成员。目录范围、工作树限制、模型生效时机和指引写入方式见[协调 Agent 规范](../../../docs/design-docs/多智能体协作/agent-space-V1-03-Space与协调Agent.md)。

## 汇报和消息详情

- `report_to_user` 现在关着（`gate.ts` 的 `REPORT_TO_USER_ENABLED`）：不注册、不进清单，提示词改为让协调 Agent 把汇报写进每一轮的最后一段回复。打开后，它只有参数 `text`（去空白后不能为空），返回 `{ reported: true }`。它不投递消息、不记流水、不叫醒任何人，界面从这次调用的参数里读正文。
- `message_agents` 的结果详情带 `result.messageId`，等于消息流水条目的 `id`；模型看到的结果不变。

## 看板和订阅

看板上的任务是一棵树，规则（谁能改什么、层数和条数上限、有子任务的任务怎么算状态）都在 `@actspace/space-board`，工具只把拒绝原因原样转给模型。

- `board_plan` 只有协调 Agent 能用：一次把一棵任务树记到看板上（`parent` 不填就放在第一层，`tasks` 每一项是 `title`、可选的 `detail` 和 `children`）。记下来的任务都是待派，不通知任何成员；整批要么全记上，要么一条不记。
- `assign_task` 有两种用法，一次只能用一种：填 `taskId` 派看板上已有的任务（待派的，或者要换人的），填 `title` + `detail`（可带 `parent`）新建一条并派出去。两种都是先改看板，再投递一封带任务编号的消息；任务在别的任务下面时，消息里带上各级上级的编号和标题。投递失败时，新建的任务置为 `cancelled`，已有的任务改回派之前的样子（原来待派的回到待派，原来有人的还给原来的人），工具报错；撤不回去时报错里写明任务编号。
- `board_read` 每次只返回看板的一部分，不把整块看板读出来：
  - 不带参数：第一层的任务、整块看板各状态的任务数（`summary`）、通知；成员还会得到自己名下没做完的任务（`mine`）。
  - `under`（可带 `depth`，1 到 3）：一条任务下面的子任务。
  - `taskId`：一条任务的全部内容（`task`，带 `detail` 和各级上级），`tasks` 是它的直接子任务。
  - `assignee`、`status`：在整棵树里找。
  - 这三种读法一次只能用一种。列表里的任务不带 `detail`；一次最多 `limit` 条（默认 50，最多 200），还有更多时返回 `nextCursor`。
- `board_update` 的 `op` 为 `update_task` / `post_notice` / `withdraw_notice`；操作者由会话推出。`update_task` 的 `parent` 把任务挪到另一条任务下面（空字符串是挪回第一层）；协调 Agent 把状态改成 `planned` 是把任务收回待派。换人不在这里，走 `assign_task` 填 `taskId`，这样新负责人会收到消息。
- `actspace space board` 读的是同一个 `board_read`，参数是 `--under`、`--depth`、`--task`、`--assignee`、`--status`、`--limit`、`--cursor`、`--section`。
- `reply_external`、`propose_subscription` 经订阅模块；该服务在调用处按需获取，Host 没有时返回明确错误，不影响装载。
- `propose_subscription` 只能提议定时和 Webhook；飞书、邮件、GitHub 是用户在「设置 › 渠道」里接入的，订阅模块拒绝这类提议，说明和系统提示都写明让用户去那里接入并选好送到这个 Space。
- `session_history` 经 `session.transcript`，同样在调用处获取。

## 上下文

工具注册表由整套 Harness 共享。`context.source.space` 按每个请求过滤工具和补充：普通会话没有 Space 工具；系统段按角色输出，Space 名字/成员列表用 version 缓存。Space 指令不在这条补充里：本机会话的由 `core/runtime` 启动层作为规则放进系统提示词；`renderSpaceContext` 拿到非空的 `instructions` 时才写出「Space 指令」一段，给服务器成员（`tool-space-remote`）和外部引擎（`engine-runner`）用。

看板通知作为补充（id `space-board`）经同一个来源送进对话：同一 Space 在每个来源实例里只读一次看板文件，之后只比内存里的通知版本号。通知集合没变，文字完全相同，引擎不重复写；变了才追加新版本；压缩后引擎重挂最新一版。对话只带最新 20 条未撤回的通知，更早的用 `board_read` 查。通知全部撤回时输出一句「没有有效的通知」，而不是什么都不留。任务变化不改变通知版本号。

协调 Agent 另有一份名册摘要补充（id `space-roster`，Worker 没有）：全局 Agent 每个一行（id、名字、擅长什么），已是本 Space 成员的略去、局部 Agent 不出现，按 Agent id 升序取前 50 个，超出写一句「还有 N 个」。来源用名册的 `observe` 维护内存版本号，名册或成员列表没变就复用上次的文字，不重新 `list`；变了才追加新版本。

协调 Agent 的名册摘要里，引擎 Agent 末尾带「 · 外部引擎：{engine}」。`add_member` 拉引擎 Agent 前读服务 `external-engine.availability`（由 `agent-factory` 提供，不存在视为可用），本机没装对应命令时返回清楚的错误，不换别的 Agent。

`texts.ts` 是交给批 I 统一编辑的文字草稿（工具描述、角色提示、派活消息、看板通知）。

## 本机命令入口

同包的全局插件 `space-entrance` 在 `local.entrance` 存在时注册 `space.message`、`space.board.read`、`space.board.update-task`、`space.board.post-notice`、`space.board.withdraw-notice`、`space.present`，卸载时注销。会话插件仍只登记模型工具；入口方法不会随 Harness 实例重复注册。

消息和看板通过 `createSpaceOperations` 与原工具共用实现：收信人、看板操作者都从调用者会话的 Space 成员关系获取，成员只能改自己任务的状态和进展，归档 Space 拒绝操作。无成员口令返回 `MEMBER_ONLY`。`space.present` 委托 Space 的 `recordDelivery`，相对路径从调用者工作目录解析，现有库读取相同的交付记录。

`workerRoleTextForCommands()` 从原 Worker 文字替换工具名，`actspaceCommandManual()` 返回每条命令的用法、参数、输出与例子。两段都沿用 `TEXTS` 登记，入口 `meta.skill` 与运行器共用手册。

验证：`pnpm --filter @actspace/tool-space test`、`pnpm --filter @actspace/tool-space typecheck`。
