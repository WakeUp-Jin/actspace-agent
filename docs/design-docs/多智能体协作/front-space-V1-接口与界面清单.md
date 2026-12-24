# Space V1：接口与界面清单

本文负责桌面桥、事件与页面的对应关系。具体交互见[界面规范](front-space-V1-界面规范.md)，后端见[总览](agent-space-V1-01-总览.md)。

## 1. 数据走哪条路

| 事项 | 做法 |
| --- | --- |
| 数据在哪 | 名册、Space、看板、订阅这些服务在本机独立服务里，不在界面层，也不在 Electron 主进程里 |
| 界面怎么拿 | `agents`、`spaces`、`subscriptions` 通过桌面桥访问。大多数方法直达同名 Host 方法，名册列表及监听走适配器，在文件管理器中显示交付文件还需主进程原生操作 |
| 类型与路由 | [桌面契约](../../../packages/util/shared/src/desktop-bridge/contract.ts)定义调用方式与返回值，[路由表](../../../packages/util/shared/src/desktop-bridge/routes.ts)区分直达、适配与分步处理 |
| 手机端和网页端 | 没有 Space 界面。协议方法已经有了，界面没做 |

新增界面接口照 preload bridge 规范里的步骤走（契约、路由、服务里的协议方法或主进程处理、入参检查、mock 默认实现、调用方、`pnpm check:ipc-channels`），见 [preload bridge 与 mock 规范](../frontend/front-preload-bridge与mock规范.md)。

## 2. 接口

方法清单以[桌面契约](../../../packages/util/shared/src/desktop-bridge/contract.ts)和[路由表](../../../packages/util/shared/src/desktop-bridge/routes.ts)为准，分 `agents`、`spaces`、`subscriptions` 三组，看板、消息、库和统计都在 `spaces` 下。读代码不容易看出的几点：

- 领域结果用 `SpaceCallResult`，调用方要同时处理业务错误与传输失败。
- 大多数方法直达同名 Host 方法；名册列表及监听走适配器；`spaces.revealLibraryFile` 分两步，主进程先从 Host 的 `spaces.libraryFilePath` 取得经校验的路径，再调本机文件管理器。
- `agents.detail` 的 `recentSessions` 本机最多 20 条，服务器记录为空。
- `spaces.list` 含归档项，侧栏自己过滤。
- 本地成员用会话接口读写和停止。远程成员必须具备可用地址和绑定，发送、停止和改权走 `spaces.sendMember`、`spaces.stopMember`、`spaces.setMemberPermission`，服务器默认实例的成员模式用 `spaces.setServerMode` 切换，审批见[审批托盘](front-space-成员权限与审批托盘.md)。
- 「留下」用 `agents.promote`，忽略一次提议用 `spaces.dismissKeep`。
- 订阅表单按 `subscriptions.sources` 生成，加新来源不用改界面代码。密钥只进不出，读回来的只有「已设置」；Webhook 自动生成的密钥只在创建、更新或批准提议当次通过 `generatedSecret` 返回一次，见[订阅密钥](agent-space-V1-06-订阅.md)。
- `subscriptions.retryReply` 以 `{ spaceId, eventId }` 重试已失败回复，沿用原 `replyId`，按钮呈现条件见[消息流](front-space-消息流收敛.md)。
- 新建会话的入参有可选的 `agentId`（A18），只接受全局的；会话摘要带所属 Agent、所属 Space 和角色，带 Space 字段的不进普通列表。
- 外部引擎检测与模型列表走 `engines.detect`、`engines.models`。

## 3. 实时事件

一个 Space 被观察时（`spaces.observe`），服务发下面这些事件，主进程转给界面。先给一份完整的现状，之后只推变化，和会话观察同一种做法。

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
