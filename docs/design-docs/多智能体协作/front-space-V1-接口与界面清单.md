# Space V1：接口与界面清单

本文负责桌面桥、事件与页面的对应关系。具体交互统一见[界面规范](front-space-V1-界面规范.md)，历史决策按[工作台设计](front-space-工作台设计.md)追溯。

> 状态：已实现（[前端 history](../../histories/2026-12/20261204-2000-space-v1-frontend.md)），Electron 实机验收见 history。界面规则见 [front-space-V1-界面规范.md](front-space-V1-界面规范.md)。后端部分见 [总览](agent-space-V1-01-总览.md)。

## 1. 数据走哪条路

| 事项 | 做法 |
| --- | --- |
| 数据在哪 | 名册、Space、看板、订阅这些服务在本机独立服务里，不在界面层，也不在 Electron 主进程里（第一版上线时运行时还在主进程里，2026-12-13 服务独立后搬出） |
| 界面怎么拿 | `agents`、`spaces`、`subscriptions` 通过桌面桥访问。大多数方法直达同名 Host 方法，名册列表及监听走适配器，在文件管理器中显示交付文件还需主进程原生操作 |
| 类型与路由 | [桌面契约](../../../packages/util/shared/src/desktop-bridge/contract.ts)定义调用方式与返回值，[路由表](../../../packages/util/shared/src/desktop-bridge/routes.ts)区分直达、适配与分步处理 |
| 手机端和网页端 | 没有 Space 界面。协议方法已经有了，界面没做 |

新增界面接口照 preload bridge 规范里的步骤走（契约、路由、服务里的协议方法或主进程处理、入参检查、mock 默认实现、调用方、`pnpm check:ipc-channels`），见 [preload bridge 与 mock 规范](../frontend/front-preload-bridge与mock规范.md)。

## 2. 接口

下表列桌面端调用。领域结果使用 `SpaceCallResult`，调用方同时处理业务错误与传输失败。看板、消息、库和统计都在 `spaces` 下。

**名册 `agents`**

| 接口 | 做什么 |
| --- | --- |
| `agents.list`、`agents.watch` | 读取名册，开始或停止订阅。`watch(true)` 返回全局 Agent 现状 |
| `agents.get` | 读取单个身份记录，可能返回 `null` |
| `agents.detail` | 身份、配置摘要、所属 Space 和 `recentSessions`。本机最多 20 条，服务器记录的近期会话为空 |
| `agents.create` | 用户新建一个全局 Worker Agent |
| `agents.update` | 改名字、说明、头像、模型 |
| `agents.promote` | 把一个局部的变成全局的（「留下」） |
| `agents.previewDelete`、`agents.delete` | 预览关联和忙碌状态，再删除可删除项 |

**Space `spaces`**

| 接口 | 做什么 |
| --- | --- |
| `spaces.list`、`spaces.watchList` | 列出含归档项的 Space，或启停列表订阅。侧栏过滤归档项 |
| `spaces.get` | 一个 Space 的详情：说明、工作目录、成员和各自的状态、协调 Agent 的工作记录 |
| `spaces.create` | 新建：名字、说明、工作目录、成员 |
| `spaces.update` | 改名字、说明、工作目录、协调 Agent 的模型 |
| `spaces.addMember`、`spaces.removeMember` | 加成员、移出成员 |
| `spaces.setServerMode` | 切换服务器默认实例的成员模式 |
| `spaces.sendMember`、`spaces.stopMember`、`spaces.setMemberPermission` | 向远程成员提交、停止调用、按版本更改权限 |
| `spaces.previewArchive`、`spaces.archive`、`spaces.restore`、`spaces.previewDelete`、`spaces.delete` | 归档及删除前预览、执行与取回 |
| `spaces.markViewed`、`spaces.dismissKeep` | 确认已读，或忽略一次「留下」提议。接受用 `agents.promote` |
| `spaces.board` | 读看板：任务和通知 |
| `spaces.messages` | 读消息流水，分页 |
| `spaces.library`、`spaces.revealLibraryFile` | 读取交付清单。显示文件时主进程先从 Host 的 `spaces.libraryFilePath` 取得经校验的路径，再调本机文件管理器 |
| `spaces.stats` | 读整个 Space 的统计 |
| `spaces.observe`、`spaces.unobserve` | 开始和停止接收这个 Space 的实时事件 |

**订阅 `subscriptions`**

| 接口 | 做什么 |
| --- | --- |
| `subscriptions.list` | 一个 Space 的订阅，带每条的状态（已连接、出错和原因、上次收到事件的时间）；webhook 这类有地址的来源带只读 `endpoint`（启用并分配后才有） |
| `subscriptions.create`、`update`、`delete` | 增、改（含开关）、删 |
| `subscriptions.test` | 保存前检查凭据和连通性 |
| `subscriptions.sources` | 有哪些来源，每种来源要填哪些字段。表单按它生成，加新来源不用改界面代码 |
| `subscriptions.listChannels`、`saveChannel`、`deleteChannel`、`routeTargets` | 渠道（V1-07）。密钥只进不出：界面能提交，读回来的只有「已设置」。`routeTargets` 列出飞书机器人所在的群。 |
| `subscriptions.listProposals`、`subscriptions.decideProposal` | 列出订阅提议，按提议作出决定 |
| `subscriptions.retryReply` | 以 `{ spaceId, eventId }` 重试已失败回复，沿用原 `replyId`，按钮呈现条件见[消息流](front-space-消息流收敛.md) |

**对现有接口的扩展**

| 位置 | 改什么 |
| --- | --- |
| 新建会话 | 入参多一个可选的 `agentId`：在哪个 Worker Agent 下新建（A18）。只接受全局的 |
| 会话列表和会话摘要 | 多两个字段：属于哪个 Agent、属于哪个 Space 和角色。带 Space 字段的不进普通列表 |
| 「Harness 自进化」页的接口 | 修改记录、历史、概览都带上「哪个 Agent」 |

本地成员使用会话接口读写和停止。远程成员必须具备可用地址和绑定，发送、停止和改权走上表的成员接口，审批见[审批托盘](front-space-成员权限与审批托盘.md)。外部引擎检测与模型列表走 `engines.detect`、`engines.models`。

## 3. 实时事件

一个 Space 被观察时（`spaces.observe`），服务发下面这些事件，主进程转给界面。先给一份完整的现状，之后只推变化，和现有的会话观察同一种做法。

| 事件 | 什么时候发 | 带什么 |
| --- | --- | --- |
| `space-changed` | 名字、说明、工作目录、状态变了 | 新的 Space 信息 |
| `members-changed` | 成员加入、移出，局部的变成全局 | 新的成员列表 |
| `member-status` | 某个成员的状态变了 | 成员、新状态（第 4 节） |
| `board-changed` | 看板有变化 | 变了的那一条 |
| `library-changed` | 新交付写入后库清单有变化，每批一次 | 不带数据，打开的库面板重读 `spaces.library` |
| `message` | 消息、结果、外部事件或对外回复写入 | `entry` 消息索引 |
| `subscription` | 订阅或回复变化 | `change.type` 为 `list-changed`、`status`、`proposed` 或 `reply`。列表变化要重读，回复事件带事件 ID、阶段与可选错误 |
| `keep-suggested` | 提议留下局部 Worker | `agentId`，独立于订阅变化 |

[SpaceChange](../../../packages/util/shared/src/space/space.ts) 通过 `events.spaceChanged` 分发。订阅变化是嵌套的 [SubscriptionChange](../../../packages/util/shared/src/space/subscription.ts)。名册和 Space 列表分别消费 `events.agentsChanged` 与 `events.spacesChanged`。

高频的东西（正文的流式输出）不走这里，仍然走各条会话自己的实时事件。

## 4. 成员状态

Host 返回 `SpaceMemberState.status`，页面按[界面规范](front-space-V1-界面规范.md)第 17 节映射名称、分组和颜色。状态顺序以 [SpaceService](../../../packages/space/space/src/service.ts) 为准。

- 本地优先级为已归档、待审批、运行中、上一轮失败或达到步数上限、暂停、有未读完成结果、空闲。
- 远端依次判断已归档、连接已移除、审批、运行或等待执行、最近失败回执、未读结果、状态过期、空闲。失联与过期信息保留在远程视图里，不能从本地会话事件推算。

## 5. 界面清单

| 场景 | 接口与规范 |
| --- | --- |
| 侧栏、新建会话、Space、名册、一对一 | `agents`、`spaces.list` 与 `sessions.create`，见[界面规范](front-space-V1-界面规范.md)第 2–6、13–14 节 |
| 协调与成员标签 | 会话投影和 `spaces.messages` 按[消息流](front-space-消息流收敛.md)合并，权限与审批见[托盘](front-space-成员权限与审批托盘.md) |
| 看板、库、统计 | [共享看板](agent-space-V1-05-共享看板.md)、[交付文件](front-space-库.md)、[统计口径](front-space-统计.md) |
| 设置、订阅、归档与删除 | [生命周期](agent-space-V1-03-Space与协调Agent.md)、[订阅](agent-space-V1-06-订阅.md)和[渠道](agent-space-V1-07-渠道.md) |
| 外部引擎、服务器成员 | [引擎](agent-space-外部引擎Agent.md)与[服务器 Agent](agent-space-服务器Agent.md)，界面见第 22–23 节 |

## 6. 必须过的检查

照 [新功能开发清单](../frontend/front-新功能开发清单.md)：

- 执行开发清单的界面自检；浅色、深色、窄屏都要看。
- 字号、颜色、间距只用规定的 token；按钮、弹层、菜单只用 `ui/` 里的原语。
- 界面层只通过 `api/<领域>` 调桌面桥；新接口补入参检查和 mock 默认实现；新的 mock 场景登记到验证文档。
- 会话数据的三类归属不变；不引入状态库；每帧、每个实时事件都会经过的代码，工作量不能随会话长度增长。
- 已存密钥只回读配置状态。Webhook 自动生成密钥可在创建、更新或批准提议当次通过 `generatedSecret` 返回，见[订阅密钥](agent-space-V1-06-订阅.md)。
- 检查命令按[新功能开发清单](../frontend/front-新功能开发清单.md)和[前端验收](../../FRONTEND_VERIFICATION.md)执行，按场景区分 mock、工程检查与真实 Host 交互。
