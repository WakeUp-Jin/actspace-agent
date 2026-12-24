# Space V1-01：总览

多智能体协作的领域入口。对象、配置和运行边界由对应专题维护，接口和界面分别见[桌面桥清单](front-space-V1-接口与界面清单.md)与[界面规范](front-space-V1-界面规范.md)。

概念全部来自[概念决策](agent-space-概念决策.md)，那里定过的这里不重复讨论。

## 1. 目标

1. 用户可以建一个 Space：一个协调 Agent 带几个 Worker Agent 一起解决一件事，用户看得到每个 Agent 在做什么。
2. 每个 Worker Agent 是持久的：有自己的名字、模型、配置和记录，自进化只改它自己。
3. Agent 之间靠消息说话，靠共享看板对齐，外面的事件靠订阅进来。
4. 不另起一套东西：Space 里的每一条都是现有的会话，消息用现有的信箱，配置用现有的插件仓库和修改流程。

## 2. 不做

| 层 | 不做 |
| --- | --- |
| Agent | 协调 Agent 自进化（B3）；Worker Agent 合并 |
| Space | Space 记忆（B10） |
| 消息 | 限制互发次数之类的保护，先观察（L7–L9） |
| 共享看板 | 空闲的 Agent 自己领任务（K2）；用户直接加任务（K7） |
| 订阅 | 飞书、定时、GitHub 的 PR、邮件、通用 webhook 之外的来源；直接发给 Worker Agent；主动往外发 |
| 跨机器 | [服务器 Agent](agent-space-服务器Agent.md)以实例地址进入 Space，默认实例可按 Space 切换为手；更广泛的跨机协作要单独设计 |
| 界面 | 手机端和网页端的 Space |

跨服务调用以[地址和调用](../架构优化/服务边界-V2-03-地址和调用.md)、[Space 成员和审批](../架构优化/服务边界-V2-04-Space成员和审批.md)及[手](../架构优化/服务边界-V3-01-手.md)为准。

## 3. 概念

用词和每条决定见 [概念决策](agent-space-概念决策.md)。读这组文档只需要记住四句：

- **底座**是 `main` Harness，使用根配置和已批准的插件组合。名册里的默认 Agent 为 `agt_main`。
- **Worker Agent** = 一个模型 + 它自己的一份配置。分全局（在名册里）和局部（只属于一个 Space 或一条会话）。
- **协调 Agent** 是每个 Space 的负责人，官方的，每个 Space 都一样。
- **工作记录**就是会话。Space 把几个 Agent 的会话放在一起。

## 4. 整体结构

```text
 桌面端界面
     │ 界面接口（桌面桥）
┌────▼──────────────── 运行时里的全局服务 ─────────────────────┐
│  名册        Space                 看板        订阅模块        │
│  Agent 记录  成员 · 消息投递         任务 · 通知   ↑ 五种来源插件  │
│  局部/全局   结果通知 · 归档删除                  飞书 定时 GitHub │
│                                                邮件 webhook   │
└────┬─────────────────┬──────────────────────────┬────────────┘
     │ 这条会话用哪套    │ 放进信箱、叫醒             │ 外部事件也是
     │ harness         │                          │ 一条消息
┌────▼─────────────────▼──────────────────────────▼────────────┐
│  会话（每一条都是现有的会话）                                    │
│                                                              │
│  协调 Agent 的工作记录        Worker Agent 的工作记录 × N        │
│  用底座                      各用自己的 harness                 │
│                                                              │
│  每套 harness 里都有内置的「Space 插件」：                        │
│  只在 Space 里的会话中起作用，按角色给工具、提示和 Space 信息       │
└──────────────────────────────────────────────────────────────┘
```

一句话说每一块：

| 块 | 做什么 | 文档 |
| --- | --- | --- |
| 名册 | 存 Agent，管局部和全局，告诉运行时「这条会话属于谁、用哪套配置」 | [V1-02](agent-space-V1-02-Agent与名册.md) |
| Space | 存 Space 和成员，建工作记录，管归档和删除 | [V1-03](agent-space-V1-03-Space与协调Agent.md) |
| 消息 | 本地信箱、远程调用、补投与结果通知 | [V1-04](agent-space-V1-04-消息.md) |
| 看板 | 存任务和通知，检查谁能写什么，把通知带给干活的 Agent | [V1-05](agent-space-V1-05-共享看板.md) |
| 订阅 | 管来源，把外部事件过滤、去重、存下来，变成给协调 Agent 的消息；把回复发回去 | [V1-06](agent-space-V1-06-订阅.md) |
| 界面接口 | 界面读写上面这些的入口和实时事件 | [接口与界面清单](front-space-V1-接口与界面清单.md) |

## 5. 包和存储

**包**（通用追加存储库包 `packages/util/append-store` 供 `SelectionStore` 和 Space 的看板、消息流水、事件日志共用）：

| 目录 | 包 | 是什么 |
| --- | --- | --- |
| `packages/space/` | `roster` | 名册服务，全局 |
| | `space` | Space 服务，含消息投递和结果通知，全局 |
| | `space-board` | 看板服务，全局 |
| | `tool-space` | 「Space 插件」，会话侧：工具、系统提示、Space 信息。回复外部事件和提议订阅的工具也在这里 |
| `packages/im/` | `subscription` | 订阅模块，全局 |
| | `im-feishu`、`im-schedule`、`im-github`、`im-email`、`im-webhook` | 五种来源，各是一个插件 |

Host 维护共享服务，会话侧插件按 Harness 装配。Agent 可以修改的范围以[名册与自进化边界](agent-space-V1-02-Agent与名册.md)和[插件分层](../agent-plugin-runtime/agent-spec-profile-bundle-patch-layering.md)为准。

**存储**。下列路径相对服务数据根目录，默认位置和隔离规则见[目录布局](../core-directory-layout.md)。

| 路径 | 内容 | 形式 |
| --- | --- | --- |
| `agents/<agentId>/agent.json` | 本地身份与模型。默认 Agent 的模型读服务设置 | 版本化 JSON |
| `harness/repo/agents/<agentId>/` | 一个 Agent 的配置文件和它自己的文本 | 在现有的插件仓库里，走现有的修改流程 |
| `spaces/<spaceId>/space.json` | 一个 Space 的记录和成员 | 带版本号的 JSON |
| `spaces/<spaceId>/board.jsonl` | 看板 | 只追加，带顺序号和校验 |
| `spaces/<spaceId>/messages.jsonl` | 消息流水（索引，不存正文） | 只追加 |
| `service-settings.json` | 全局渠道和各 Space 的订阅、提议 | 按域读写，密钥单独保存 |
| `spaces/<spaceId>/events.jsonl` | 订阅事件及处理进度 | 追加日志 |
| `spaces/<spaceId>/pending-mail/` | 群发期间暂存正文和目标进度 | 完成后移除 |
| `spaces/<spaceId>/deliveries.jsonl`、`pending-deliveries/`、`received/` | [交付记录、待确认操作和本机收件副本](front-space-库.md) | 工作区原件另存 |
| 会话日志 | 消息正文、本地归属与会话模型 | 参见[Agent 与名册](agent-space-V1-02-Agent与名册.md) |

SQLite 用于可重建的索引和统计。数据保留、归档及重放见[存储设计](../core-data-storage-design.md)。

## 6. 运行时如何分工

1. [名册](agent-space-V1-02-Agent与名册.md)提供身份和配置，运行时按会话归属选取 Harness 和模型。协调 Agent 使用底座。
2. [Space 服务](agent-space-V1-03-Space与协调Agent.md)管理本地工作记录及远程成员绑定。自进化按归属限制修改对象。
3. [消息服务](agent-space-V1-04-消息.md)负责信箱、群发进度和唤醒。可在未打开会话时唤醒，暂停、手动停止与重启恢复各有条件。

## 8. 决策编号

各卷正文里的 Q 编号指下面这些决定，内容在对应章节。

| # | 决定 | 详见 |
| --- | --- | --- |
| Q1 | 服务启动不迁移已有配置或会话 | V1-02 第 8.1 节 |
| Q2 | 名册 Agent 只能改自己的 Harness，不改 Host | V1-02 第 8.2 节 |
| Q3 | Harness 工程师按 Agent 工作 | V1-02 第 8.3 节 |
| Q4 | 用户手动停下的 Agent，来了新消息照样叫醒（用户定） | V1-04 第 4 节 |
| Q5 | 连续两次后台唤醒未完成后暂停 | V1-04 第 4 节 |
| Q6 | 用户直接对 Worker Agent 说话的那一轮不通知协调 Agent | V1-04 第 5 节 |
| Q7 | Worker Agent 等批准 10 分钟发一次「卡住」通知 | V1-04 第 5 节 |
| Q8 | 对外回复不用每次批准，订阅上的「允许回复」就是同意 | V1-06 第 8 节 |
| Q9 | 不做主动往外发 | V1-06 第 2 节 |
