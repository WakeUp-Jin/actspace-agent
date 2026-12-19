# Space V1-02：Agent 与名册

规定一个 Agent 存成什么、它自己的配置放在哪、会话怎么归到它名下、自进化怎么只改它自己。

> 状态：**后端和界面已实现**（2026-12-03 写，12-04 用户确认；2026-12-04 后端做完）。概念来自 [概念决策](agent-space-概念决策.md) 的 A1–A27、B6–B8、B11–B13。用户确认过的事项（Q1–Q10，12-04）汇总在 [总览](agent-space-V1-01-总览.md) 第 8 节。

## 1. 目标

1. 每个 Worker Agent 有自己的一份配置，自进化只改这一份。
2. 普通会话用官方底座，底座永远是官方的样子。
3. 一个 Agent 名下可以有多条会话（单独聊的、在各个 Space 里的工作记录），它能读到自己的全部记录。
4. 名册里只有全局 Worker Agent；局部的不进名册，用户点一下才进。

## 2. 一个 Agent 存成什么

一个 Agent 分两处存，原因是两处的修改方式不同。

| 存什么 | 放哪 | 怎么改 |
| --- | --- | --- |
| 身份：名字、擅长什么、头像、模型、全局还是局部 | `~/.actspace/agents/<agentId>/agent.json` | 用户在界面上改，立即生效 |
| 配置：选哪些插件包、覆盖哪些条目、自己的提示词和工具说明 | 自写插件仓库里的 `agents/<agentId>/` | 走现有的修改流程：改、检查、用户批准、生效 |

`agent.json` 的内容：

| 字段 | 含义 |
| --- | --- |
| `schemaVersion` | 文件版本，从 1 开始 |
| `id` | `agt_` 开头的随机 id，创建后不变 |
| `name`、`description`、`avatar` | 名字、一句话写它擅长什么、头像 |
| `model` | 用哪个模型连接、哪个模型、推理强度 |
| `scope` | `"global"`（在名册里）、`{ space: spaceId }`（只属于一个 Space）、`{ session: sessionId }`（只属于一条会话） |
| `origin` | 怎么来的：用户新建、协调 Agent 新建、会话里进化长出来、从旧的全局配置搬来、应用自带（`builtin`） |
| `engine`、`engineModel` | 可选，只有内置的 Claude Code、Codex 有：`engine` 是 `claude-code` 或 `codex`，`engineModel` 是引擎用的模型和推理强度。有 `engine` 的 Agent 每一轮由外部引擎运行器跑，不走 ActSpace 的循环 |
| `createdAt`、`promotedAt` | 创建时间、变成全局的时间 |

三点说明：

- **头像是 1–21 的序号**（`AGENT_AVATAR_COUNT`，对应桌面端 21 张角色图）。新建时没给头像，名册服务取「现有 Agent（全局和局部都算）里用得最少的号，一样少取小号」（`nextAgentAvatar`）：21 个以内不重复，删掉 Agent 空出的号先被补上。用户新建表单默认选中同一个号，可以改成任意一张。`avatar` 为 0 的老记录（升级迁移出来的「我的 Agent」、协调 Agent 建的局部 Agent）在名册启动时按创建时间一次性补号，写回 `agent.json`。（2026-12-05）

- **内置 Agent（2026-12-07）。** 名册启动时补两个固定的全局 Agent：`agt_claude-code`「Claude Code」、`agt_codex`「Codex」，`origin: "builtin"`，分别带 `engine`。已有记录不动；只写 `agent.json`，不建 `agents/<agentId>/` 配置目录，所以自进化碰不到它们。只能改 `engineModel`，其余补丁和删除、提升为全局都返回 `BUILTIN_READONLY`；`engine` 字段不合法的记录跳过并记日志。头像序号 0，界面按固定 id 画官方标志，名字旁一直有「临时」。它们怎么跑、怎么进 Space、怎么单独聊见 [外部引擎 Agent](agent-space-外部引擎Agent.md)。
- **模型放在 `agent.json`，不放进配置文件。** 概念上「一个 Agent = 模型 + 配置」（A5）。落到文件时分开，是因为换模型是用户点一下的事，不需要走修改流程；模型连接的 id 也只在这台电脑上有意义。
- **代码里有两个容易混的 id。** 运行时已有的 `agentId`（`main:<sessionId>`）指「这条会话里正在跑的那个实例」，已有的 `agent.registry` 登记的也是它。名册里的 Agent 是另一回事。新字段统一叫 `ownerAgentId`（这条会话属于哪个 Agent），不复用旧名字。

## 3. 配置放在哪

自写插件仓库（`~/.actspace/harness/repo/`）现在的样子是一份 `harness.yml` 加 `bundles/`。改成：

```text
harness/repo/
├── bundles/<包>/            公共插件池。代码类的插件包，按用途命名，谁都能选（A10）
└── agents/<agentId>/
    ├── harness.yml          这个 Agent 的配置文件：启用哪些包、覆盖哪些条目
    └── context/             这个 Agent 自己的文本：提示词、工具说明、规则、Skill（A9）
```

- `agents/<agentId>/harness.yml` 的格式和现在的 `harness.yml` 一样（`bundles` 加 `overrides`），解析代码不用改。
- `agents/<agentId>/context/` 用上下文自进化 V3 的格式（每个文件开头写 `mode: append` 或 `replace`）。它相当于「只属于这个 Agent 的最后一个包」，排在它启用的其他包之后。
- 一个 Agent 的 harness = 应用自带的内置插件 + 它的 `harness.yml` + 它的 `context/`。和别的 Agent、和底座之间互不影响；应用升级时内置插件一起升级（概念决策第 8 节）。

Space 新建局部 Worker 时，初始 `harness.yml` 和 guidance（带 `mode: append` 头的 `context/system.md`）由 `harness-repo` 在创建工作记录前一起提交到 `main`；删除 Agent 时也由它提交配置删除。初始化、删除和自进化合并共用一把 main 写锁，提交只包含本次操作的路径，保留其他暂存和未暂存改动。身份编辑和局部转全局只改 `agent.json`，不搬动或重写仓库配置。

旧版本遗留的未跟踪 guidance 在自进化服务打开仓库时受限修复，使后续同步、检查和构建也包含它，合并前再补查一次：只接纳有持久名册记录、`origin: coordinator` 且仍有 Space 协调者添加成员记录的 Agent 的 `agents/<id>/context/system.md`，包括已经提升为全局的成员；原始正文保留并补 append 头，已有合法 append 头原样保留。符号链接、已跟踪文件、其他配置和无来源记录的文件均不自动接纳；疑似已有但无效的头部也留给人工处理。不能识别的文件应先核对内容，再通过该 Agent 的正常修改流程保存所需内容，由用户处理 main 中的原始未提交文件后重试。修复后仍完整执行 main 脏树检查；其他文件或删除不会被猜测为应用写入，也不会自动提交或丢弃。

旧版删除遗留另有一个受限例外：同一 main 写锁内，只有 `agents/<id>/` 配置目录和独立身份 `agents/<id>/agent.json` 都已不存在，并且 main 中该 Agent 的每一个已跟踪文件都恰好是工作区未暂存删除（porcelain 状态精确为 ` D`），才按完整的精确文件集合提交「删除 Agent 配置」。可与上述未跟踪 guidance 同时修复；身份仍在、目录仍在、部分删除、已暂存删除或修改一律保留，继续由脏树检查拒绝合并。其他路径的暂存及未暂存内容不变。

**依赖：上下文自进化 V3（已实现）。** `context/` 这套做法已经在 main 上，本功能直接用它（见总览第 7 节，Q10）。

## 4. 会话怎么归到一个 Agent 名下

现在的情况：会话没有记录自己用哪套 harness，每一轮开始时现取，而且写死取 `main`（`managed-runs.ts`）。

改成：

| 事项 | 做法 |
| --- | --- |
| 归属存在哪 | 会话日志里的一条可变记录 `session/agent-set`，内容是 `ownerAgentId`。不放进不可变的文件头，因为普通会话可能中途长成一个 Agent（第 6 节） |
| 每一轮用哪套 harness | 有 `ownerAgentId` 就用这个 Agent 的那一套；没有就用 `main`（底座） |
| 一套 harness 什么时候装起来 | 这个 Agent 第一次有会话要跑时装；没有任何会话在用、空闲 10 分钟后卸掉；不限制同时装几套（V1 已定） |
| 用哪个模型 | 有 `ownerAgentId` 就默认用 `agent.json` 里的模型。用户在输入框里临时换模型，只影响这条会话当前这次打开，和现在一样。现在的实现只在 Space 会话里套用 `agent.json` 的模型（Space 插件的 `prepare()`），Agent 名下的非 Space 会话还没有这一步 |
| 子智能体、手动压缩 | 跟所在会话用同一套（子智能体现在已经继承父会话的，压缩要改） |
| 会话列表 | 会话摘要里带上 `ownerAgentId`，界面据此显示头像 |

四种会话对应的归属：

| 会话 | `ownerAgentId` | 用哪套 harness |
| --- | --- | --- |
| 普通会话 | 未设置或 `agt_main`，都不算名册 owner | `main`（底座） |
| 在名册里某个 Worker Agent 下新建的（A18） | 这个 Agent | 它自己的 |
| Space 里 Worker Agent 的工作记录 | 这个 Agent | 它自己的 |
| Space 里协调 Agent 的工作记录 | 没有 | `main`。协调 Agent 用官方配置（B2），它的派活能力来自一个内置插件，见 [V1-03](agent-space-V1-03-Space与协调Agent.md) 第 4 节 |

远程 Host 的入口：RPC `sessions.create` 多一个可选入参 `agentId`，新建会话时写第一条 `session/agent-set`（即 `createMainSession` 的 ownership 参数），这条会话从第一轮起就是这个 Agent 的。`agentId` 不在名册里直接报 `NOT_FOUND`，不悄悄建成底座会话；Host 没有名册服务时一律拒绝 `agentId`。不带 `agentId` 或显式指定默认 `agt_main` 都按底座会话判断历史权限。协议说明见 `packages/host/agent-host/README.md`。

## 5. 自进化只改自己

现在的情况：`plugin_edit_*` 这组工具无条件改全局那一份 `harness.yml`，批准后所有会话一起变。

改成按会话的归属决定改谁（A8、A26、A27）：

| 在哪里触发 | 改的是谁 |
| --- | --- |
| 属于某个 Agent 的会话 | 这个 Agent 的 `agents/<agentId>/` |
| 普通会话 | 新长出一个局部 Worker Agent，见第 6 节 |
| 协调 Agent 的工作记录 | 第一版不做（B3）。工具返回一句清楚的话：协调 Agent 第一版不自进化；要改进某个 Worker Agent，在它的工作记录里进行 |

**文本类的改动**（提示词、工具说明、规则、Skill）写进这个 Agent 的 `context/`。别的 Agent 看不到，也不受影响。

**要改代码时**，三条规则（A10、A11）：

1. 先看池子。`harness_inspect` 列出 `bundles/` 里已有的包和每个包的一句用途说明。有合适的，在自己的 `harness.yml` 里启用就行。
2. 没有合适的才新建，新包放进 `bundles/`，按用途命名，写一句用途说明。
3. 要改的包别的 Agent 也在用时，不能直接改它：复制成一个新包（新的用途名），改新包，自己的配置换成用新包。检查这一条的是提交那一步，不满足就退回，并写明原因和该怎么做。只有自己在用的包可以直接改。

**生效时机**不变（下一步、空闲后、重启后），但只看这一个 Agent：等的是这个 Agent 的会话空闲，不等别的 Agent。

**批准记录**按 Agent 分开存。每个 Agent 各有自己的「已批准的版本」「上一个能用的版本」，一个 Agent 的配置坏了退回上一版，不影响别人。

两处现有的全局开关不变，对所有 Agent 一起生效：

- 设置页的内置插件开关。它在配置文件之前起作用，所以被开关关掉的内置插件，任何 Agent 的配置都开不回来。
- 「停用所有自定义插件」。打开后所有 Agent 都退回到只用内置插件。

### 5.1 共用的插件按三类拆（批 2）

「每个 Agent 一套 harness」要成立，原来只在 Host 里装一份的插件得先分清：哪些是「这套 harness 怎么做事」，哪些是「大家共用的资源」，哪些是「整个应用只能有一个的引擎」。三类做法不同。

| 类 | 做法 | 包括 |
| --- | --- | --- |
| 行为类 | 从 Host 搬进 harness，每套 harness 各装一份，互不影响 | `context-texts`（Host 里同时留一份给 Host 代码）、`session-checkpoint-policy`、`todo-projection`、`side-chat`、`harness-engineer-prompt` |
| 资源类 | 还在 Host，只加一个「属于哪个 harness / 哪个 Agent」的维度 | 审批（请求带 `ownerAgentId`）、`agent.registry`（只记是哪套 harness 登记的，实例表仍是一张）、`session.projection` 的投影贡献者（按 harness 引用计数）、主 Agent 的形态（每套 harness 自己的，工具没装就把必选成员当可选） |
| 引擎类 | 不复制，保持一份 | 日志编码（journal codec）、持久化、`session-runtime`、`stats-read-model` |

**为什么引擎类不复制。**

- 一个会话文件只能有一个写入者。复制持久化或 `session-runtime`，就会有两份对同一个目录写，顺序和落盘屏障都保证不了。
- 日志编码是数据格式，不是策略。一份会话里的事件，不管哪套 harness 写的，读出来必须一样。
- 会话归属已经记在会话里（`ownerAgentId`，没有就是 `main`）。引擎只需要在读的时候带上这个字段，不需要按 harness 分开存。V1 里没有需要按归属过滤的读法，所以也没加；将来要加，只加过滤，不拆引擎。
- 统计读的是同一批日志，复制出来的两份只会各算一半。

**文本登记表（`context-texts`）。** Host 里只有一个「表中心」。默认文本（通知、后台任务、子 Agent 这些）由 Host 登记一次，所有 harness 都看得到；每套 harness 自己登记的默认文本和上下文文件批次，只有它自己看得到，同一个文本 id 各取各的。Host 代码没有会话归属，读的是 `main` 的那一张。一套 harness 离开时，它登记的东西跟着撤掉。

Host 替某条会话做事时有会话归属：标题提示词、子 Agent 的首任务和结果、后台任务和重启结果通知、Space 向成员会话投递的消息外层文本，都跟随收件会话所属 Agent 的 Harness。已接纳的会话工作使用能力租约，运行中跟随该 Run 的版本，未加载时加载所属 Agent，失败不能换用底座。异步通知或子 Agent 激活只保留不可变文本快照；应用修改的空闲回调交付通知时，直接同步读取已经加载的收件 Harness，不能在 Control 门闩内再次申请租约。标题无法取到所属 Harness 的提示词时，沿用首条消息作为标题，不用底座提示词再请求一次模型。共享 Space 事件记录、无会话的 Host 校验和回放裁判仍读 `main`；只读检查和工程师概览不触发加载。

**审批。** 审批请求里的 `ownerAgentId` 是这条会话属于哪个 Agent；底座会话没有这个字段。历史读取、侧聊、Harness 选择和审批统一通过 `sessionAgentOwner` 把缺省归属和 `agt_main` 视为底座。按归属过滤待处理审批时，指定 `agt_main` 只匹配底座，省略过滤条件则包含所有归属。

**插件页。** 目录里新增一个字段，说明一行是「每套 harness 一份」还是「全局一份」；插件页按它显示，不再把 Host 里有行的都当全局。

**`english-learning` 留在 Host。** 它只是 Host 一侧的功能（学习会话的入口），不影响任何一套 harness 怎么做事，搬进 harness 没有收益。

## 6. 局部和全局

| 事项 | 做法 |
| --- | --- |
| 局部 Worker Agent 怎么来 | 两种：协调 Agent 在 Space 里新建（`scope` 是 `{ space: id }`）；普通会话里进化长出来（`scope` 是 `{ session: id }`） |
| 变成全局（「留下」） | 把 `scope` 改成 `global`，记下 `promotedAt`，让用户确认一下名字。配置和工作记录本来就挂在它的 id 下，不用搬（B11） |
| 局部的限制 | 不出现在名册里；不能在它下面新建会话；不能被拉进别的 Space（B12） |
| 所属的 Space 归档时 | 局部的跟着停住，不能干活，不能变成全局（B16） |
| 所属的 Space 或会话被删除时 | 局部的一起删：`agent.json` 和仓库里的 `agents/<agentId>/` 都删掉。池子里的包不动 |
| 删除一个全局 Worker Agent | 用户在名册里删。它名下的会话留着，变回只读；它在各个 Space 里的成员位置移除 |

**普通会话长成 Agent 的过程（A26）：**

1. 普通会话里调用 `plugin_edit_start`。系统先预留一个 Agent id，修改从一份空配置开始。
2. 用户批准后，先完成合并并保存该 Agent 已批准的配置，再创建这个局部 Worker Agent、发布名册新增事件，最后把这条会话的归属写成它。合并失败时不创建 Agent、不发布长成事件、不改变会话归属，沿用自进化失败的展示；拒绝或放弃也什么都不创建。
3. 当前 Turn 的后续 Step 和重试继续使用原 Harness、历史说明和工具清单。从下一个 Turn 起，切换到新 Agent 的 Harness，同时启用名册 Agent 的固定历史说明和 `session_history`。之后在这条会话里再进化，改的就是它（A27）。
4. 用户觉得不错，点「留下」，它进名册。

普通会话长成 Agent 是[允许修改前缀的第六类触发](../上下文管理引擎设计/agent-context-engine.md#什么能进系统提示词和工具清单)。即使 `session/agent-set` 已经写入，也不能提前改变当前 Turn 的前缀。

## 7. Agent 读自己的记录（A20）

Agent 按需查自己的历史，不新增记忆。每轮结束时，会话生成一份 [`transcript.md`](../agent-runtime/agent-session-transcript.md)。

- `session-transcript` 的 `#ownerOf` 和 `tool-space` 的 `planFor` 共用一个归属判定函数。没有 owner 或 owner 为 `DEFAULT_AGENT_ID`（`agt_main`）都按普通会话处理。桌面端显式传了默认 id 也一样。
- 普通会话沿用固定的记录路径说明和文件工具，不给 `session_history`。名册 Agent（包括单独聊）收到固定说明，可用 `session_history` 查询自己的记录。系统提示词不列会话、标题、路径清单或更新时间。
- 查询范围取自调用会话，模型不能指定其他 Agent。按关键词或时间查到路径后，用文件工具读原文。名册服务用内存里的归属表判断，放行它名下全部记录的读取，不在读文件时扫描会话日志。

这是路径级的放行，不是强隔离：别的 Agent 的记录路径仍然可能被猜到，那时走正常的审批。

## 8. 留到设计时定的事（12-04 已定）

### 8.1 根目录的自进化配置

按[服务边界 V1-03](../架构优化/服务边界-V1-03-启动退出和密钥.md)，服务启动时直接读取已经批准的插件组合。根目录的 `harness.yml` 和批准记录留在原处。服务不会据此创建「我的 Agent」、搬动会话或写迁移标记。

### 8.2 整个应用共用的插件怎么改（已定 Q2）

有些插件现在在整个应用里只有一份（Host 侧的条目），改它会影响所有 Agent 和普通会话，而且要重启才生效。

**用户定（12-04）：和别的插件一样，复制一份，单独改，只对这个 Agent 生效。** 不设「全局层」，根目录的 `harness.yml` 不再保留。

要做的：这类插件现在在进程里只有一份，要继续解耦，让一个 Agent 的 harness 能带上自己的那一份副本，第一版就要做到。怎么拆在执行计划里定。生效时机照实写（比如要重启），但范围只是这一个 Agent。

**怎么拆（批 2 已做，分类和理由见 5.1）：** 行为类的 Host 行搬进 harness，每套 harness 装自己的一份，改它走和别的 harness 插件一样的「复制、改副本」；资源类留在 Host，加上归属维度；引擎类不复制。

**`hostPatch` 收窄。** 一个修改包的 Host 一侧，原来可以替换、停用、移除任何一个 Host 行。现在凡是「在 harness 里也装一份」的行（上面搬走的几个，以及两边都有的 `llm-service`、`context-texts`），`hostPatch` 碰它就报错，错误里写明「改成在 harness 里装副本」。只剩 Host 才有的行还能用 `hostPatch` 改。原因：改 Host 那一份只会影响 Host 代码，每套 harness 里的那一份原样不动，用户会以为改了其实没生效。

升级时的后果：以前用 `hostPatch` 替换这几个行的自定义修改，下次启动会因为这条规则装不上，按现有的失败回退走（退回上一个能用的版本），修改包需要改成 harness 一侧的写法。

### 8.3 Harness 工程师按 Agent 工作（U3，已定 Q3）

现在：读全部会话，改全局那一份。

改成：

- 每次运行按 Agent 一个一个来。只处理上次运行之后有新记录的 Agent，全局和局部的都算，停住的不算。对每个 Agent：只读它名下的记录和它的统计，提议只改它的配置，用户在「Harness 自进化」页批准。页面上多一个「哪个 Agent」的维度。
- **普通会话的历史也照样用（用户 12-04）。** 从普通会话里得出的改进不能改底座，按 A26 的规则落地：批准后长出一个新的 Worker Agent，改进是它的第一份配置。用户在「Harness 自进化」页批准时给它起名，批准就是用户的那一下，所以它直接进名册（B13）。这个落地方式是建议。
- 定期收拢（A12）也由它提议，第一版只做「合并」：发现池子里两个包改得差不多，提议合并成一个，并把用到它们的 Agent 的配置一起换过去。不做「提升为大家的默认」，因为底座永远是官方的样子（A26）。

### 8.4 概念稿里的故事怎么改（U1）

[产品概念思路初稿](../ActSpace产品概念思路初稿.md) 里「Agent 在场景中长成 Actor」一段，建议改成：

> 一开始只有官方底座。在一次会话或一个 Space 里，它为了把事情做好，长出了自己的配置，成为一个只属于这里的 Worker Agent。用户觉得它不错，把它留下，它进名册，以后可以单独找它，也可以拉进别的 Space。

概念稿本身在实现收尾时一起改，现在不动。

## 9. 要改的地方

| 位置 | 改什么 |
| --- | --- |
| `packages/session/session-journal` | 新的可变记录 `session/agent-set`；会话摘要和列表带上 `ownerAgentId` |
| `packages/core/runtime` 的 `managed-runs.ts`、`agent-runtime-plugin.ts`、`plugin-edits-host.ts` | 写死 `"main"` 的地方改成按会话的归属解析；模型按 Agent 取默认值 |
| `packages/harness-evolution/harness-control` | 新增「按 id 装一套 harness」；空闲、使用数、原地替换、查看都按 id |
| `packages/composition/boot` | 已批准状态和待生效状态按 Agent 分开存；`HarnessGenerations` 两处默认参数去掉 `"main"` |
| `packages/harness-evolution/harness-repo` | 认识 `agents/<agentId>/` 这层目录；包的用途说明；「改共用的包要先复制」的检查 |
| `packages/harness-evolution/plugin-manager` | `plugin_edit_*` 按会话归属决定目标；普通会话长成 Agent 的流程 |
| `packages/harness-evolution/harness-engineer` | 读历史、统计、运行的会话都按 Agent；提议合并 |
| `packages/session/session-transcript` | 固定的历史查询说明、`session_history` 查询服务、按 Agent 的读权限 |
| `packages/context/context-texts`（批 2） | 一个表中心，每套 harness 一张表；默认文本全局登记一次；Host 代码读 `main` 的 |
| `packages/core/runtime` 的 `default-harness.ts`、`plugin-catalog.ts`、`manifests.ts`、`startup/boot.ts`、`profiles/composition.ts`（批 2） | 五个行为类行搬进 harness；共享服务列表加 `actspace.host.context-texts`；目录加「每套一份 / 全局一份」字段；`hostPatch` 碰搬走的行报错 |
| `packages/core/runtime` 的 `harness/agent-factory-plugin.ts`、`packages/core/agent`（批 2） | `agent.registry` 记登记的 harness；主 Agent 形态按每套 harness 已装的工具收窄；审批请求带 `ownerAgentId` |
| `packages/session/session-projection`、`packages/todo/tool-todo`、`packages/side-chat/side-chat`、`packages/harness-evolution/harness-engineer`（批 2） | 投影贡献者按 harness 引用计数；侧边对话和工程师提示词只服务本套 harness 的会话 |
| `packages/core/tool-runtime`、`packages/host/agent-host`、`apps/desktop/src/main`（批 2） | 审批请求、待处理列表带归属；插件页按目录字段显示范围 |
| 新包 `packages/space/roster` | 名册服务：Agent 的增删改查、局部变全局、会话到 Agent 的解析；`assertCanOwnSession`（普通会话只能归给存在的全局 Agent）和 `listLocalAgents` 是包里的辅助函数，不进 shared 接口 |
| 新包 `packages/util/append-store` | 通用追加存储 `AppendOnlyJsonl`（顺序号、校验、串行写、截掉写了一半的尾行）；`harness-control` 的 `SelectionStore` 改成用它，行格式不变 |
| `packages/core/agent-service` 的 `service.ts`、`run-manager.ts` | 冷会话叫醒 `wakeSession(id, { resumePaused, prepare })`、启动扫描 `wakePendingSessions(ids)`；连续两次没跑完才挡住来信（用户停止、关机不计数） |
| `packages/core/runtime` 的 `session/session-controller.ts`、`packages/host/agent-host/src/rpc.ts` | `createMainSession` 第六个可选参数 `ownership: { agentId?, space? }`；Host RPC `sessions.create` 加可选 `agentId`，只接受名册里的全局 Agent，局部 Agent 和不存在的 Agent 被拒并写明原因 |
| `packages/stats/stats-read-model`、会话列表接口（实现时在桌面主进程的 `fixed-renderer-ipc.ts`，该文件已删除，列表现在由服务的协议方法给出） | 统计库 `session_catalog` 补 `owner_agent_id`、`space_id` 两列（不升库版本）；普通列表在分页和分组前排除 Space 会话 |
| `packages/util/shared/src/home-layout.ts`、[目录布局文档](../core-directory-layout.md) | 新增 `agents/` |
| 服务启动 | 第 8.1 节的根配置保留在原处 |

### 9.1 自进化按 Agent：实现时定下的做法（批 3）

**装载失败。** 一个 Agent 的 harness 起不来，只挡住这个 Agent 的会话，错误写清是哪个 Agent、为什么；底座和别的 Agent 照常。

**仓库与目录。** 一个 git 仓库、一条 `main`。每个 Agent 在 `agents/<agentId>/` 下有自己的 `harness.yml` 和 `context/`；`bundles/` 是共用的池子。读这个 Agent 的视图时，`agents/<id>/harness.yml` 当作 `harness.yml`，`agents/<id>/context/**` 当作最后一个虚拟包 `agent-context`，别的 Agent 的内容看不到。底座和协调 Agent 用 `main`，沿用根目录的 `harness.yml`。

**修改记录。** 每个修改记录带 `agentId`（长新 Agent 的那种还带一个预留 id）。修改的内部名字加 Agent 前缀（`a<id 前 10 位>-<名字>`），所以两个 Agent 可以各有一个叫 `tune` 的修改；界面上仍显示原名。提交信息里多一行 `Agent: <id>`，历史可以按 Agent 过滤。状态变化的事件里带的是加了前缀的名字。

**修改落到谁身上。** 按会话的 `ownerAgentId`：普通会话走「长新 Agent」；协调 Agent 的会话返回「协调 Agent 第一版不自进化」；其余按所属 Agent。编辑锁仍然全局一把。

**已批准状态按 Agent 分开。** 底座沿用 `approved.json`；Agent 的放在 `harness/state/agents/<id>/approved.json`。装载时 `selectionFor` 按「待生效、已批准、上一个能用的、官方」依次试。一个 Agent 的配置坏了只拦它自己，不影响底座和其他 Agent。

**共用包规则。** 一个 Agent 改的包如果还有别的 Agent 也启用着，提交检查就报错，写明「先复制一份」；合并时在锁里再查一次，防止检查之后别的 Agent 也用上了它。复制走 `copy: ["bundle:<包名>"]`，复制后这个 Agent 的配置自动改成启用副本。从官方内置复制时，启用的是这个 Agent 自己的配置，不是底座的。

**长新 Agent。** 普通会话里的修改在预留 id 下做；批准时通过名册创建一个本地 Worker Agent，再往当前会话的日志追加 `session/agent-set`，从下一轮起这个会话归新 Agent。创建之后合并失败的，把刚创建的 Agent 撤掉。目标 Agent 当前没装载时，直接写它的已批准状态。Harness 工程师在普通会话里提的改进批准后得到一个新的全局 Agent，不改当前会话的归属。

**Harness 工程师。** 状态按 Agent 存；输入来源按 `ownerAgentId` 过滤；定时运行时没有新记录的 Agent 跳过，底座这一组始终运行，协调 Agent 的会话不进底座这一组。第一版回放不含 Space 里的会话。会话文件头只认 `runId`，所以把目标 Agent 编进去：`<runId>@<agentId>`，由共享包的 `engineerRunId` / `parseEngineerRunId` 读写。指标概览按 Agent 筛（见下面「按 Agent 的统计」）。

**设置页。** 服务从根配置读取自写插件包。恢复时停用的包可在正常启动后重新启用。「停用所有自定义插件」仍然全局。

**投影贡献者（第 9 节批 2 那一行的取舍）。** 会话投影按 id 登记。第一个活会话打开时，当时已有的 id 集合封住：已有的 id 不能换实现，也不能删。封住之后，Agent 的 harness 可以：

- 加入已有的 id：登记的形状（投影的键和 `stateVersions`）必须和已有的一致，否则装载时被拒，错误里写明哪个 id、差在哪；形状一致就按引用计数加入，沿用最先登记的那份实现。
- 登记新的 id（追加）：这是 Agent 自写插件带来新会话投影的路径。新 id 只对**之后**打开或之后读到的会话生效，已经打开的会话不回头补；读模型的缓存靠 `stateVersions` 判失效，新 id 的缓存从空开始。最后一个持有它的 harness 离开时，这个 id 一起撤掉。

所以 Agent 自写的插件可以登记新的会话投影，提交检查不再提前拦。同一 id 不同实现的情况（形状对不上）装载时被拒，只影响这个 Agent，底座和别的 Agent 不受影响。测试证明一个 Agent 的 harness 装了新投影插件，它自己的会话用得上，底座和别的 Agent 的会话不受影响。

待办：一个 Agent 改了已有投影的逻辑、但形状没变时，现在沿用先装上的实现，这个 Agent 的修改不生效。要支持，得把投影注册表按 harness 分开（每套 harness 一份实现，读模型按会话归属取）。V1 先这样，后续做。

**按 Agent 的统计。** 统计读模型的 `HarnessStatsFilter` 有可选的 `agentId`：按会话**当前**的归属算（归属是可变的 `session/agent-set`，改了数字跟着变）；`main` 表示底座，即没有归属、也不是 Space 协调会话的会话；缺省不筛。统计页、`harness_stats` 工具和工程师的指标概览共用这一个筛选。工程师给某个 Agent 提议时，概览只算它名下的会话，对底座只算底座的。

**Host 一侧的条目被改时（待用户定）。** 引擎类 10 项、资源类 15 项、外壳 3 项（清单见执行计划决策记录），现在被 Agent 的修改碰到一律 `check-failed`，写明「整个应用只有一份，每个 Agent 的自进化只能改它自己的 harness」。这和 8.2「所有插件都能改」有出入：引擎类按设计「只对这个 Agent 生效」做不到。用户要定三件事：引擎类和外壳是否永远不让 Agent 改；两边都装的 `llm-service`、`context-texts` 的 Host 那份要不要能替换；资源类里哪些先搬进 harness。设置里开关插件包（Host 自己发起的修改）仍走底座路径，可以重启生效。

**新建会话带 Agent（RPC）。** Host RPC `sessions.create` 有可选 `agentId`，只接受名册里的全局 Agent；局部 Agent 和不存在的 Agent 被拒，错误写明原因；`agentId` 写成会话的第一条 `session/agent-set`。桌面主进程把界面的 `sessions.create` 转成同名协议方法，带上 `agentId`（`apps/desktop/src/main/remote-hosts/sessions.ts`），由服务按名册检查。


## 10. 核实结果

读代码确认过的：

| 事实 | 位置 |
| --- | --- |
| 每一轮都取 `main`，会话传进来的 id 被忽略 | `packages/core/runtime/src/harness/managed-runs.ts`（普通任务、手动压缩、能力查询三处） |
| 底层按 id 管理多套 harness，每套是一棵独立的插件树；选择记录和统计已经按 id 分开 | `packages/composition/boot/src/harness-generations.ts`、`harness-control/src/selection-store.ts` |
| 对外没有「装一套新 id」的方法，只有启动时装 `main` | `harness-control/src/service.ts` |
| 配置文件在提交时算成结果存下来，启动时只读结果；已批准状态全局只有一份，待生效的只有一个位置 | `plugin-manager/src/edits.ts`、`composition/boot/src/approved-state.ts` |
| 会话文件头不可变，只能加可选字段；可变的信息都是日志记录 | `packages/session/session-journal/src/header.ts` |
| 模型只存在内存里，由输入框下发，每一轮开始时读取 | `managed-runs.ts` 的 `readConfiguration` |
| 设置页的插件开关在配置文件之前生效 | `core/runtime/src/harness/default-harness.ts` |
| 读历史靠 `transcript.md` 加路径级读权限放行 | `packages/session/session-transcript` |

还没核实、动手前要先测的：

- 多装一套 harness 要花多少启动时间和内存。每套约 37 个条目各自初始化一遍，没有实测数据。测完再定「空闲多久卸掉」和要不要设同时装载的上限。
- V3 的文本服务是不是每套 harness 各有一份。读代码推断是，要在 V3 合进来之后验证。
