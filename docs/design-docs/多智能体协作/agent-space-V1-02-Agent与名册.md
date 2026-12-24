# Space V1-02：Agent 与名册

规定一个 Agent 存成什么、它自己的配置放在哪、会话怎么归到它名下、自进化怎么只改它自己。

概念来自[概念决策](agent-space-概念决策.md)的 A1–A27、B6–B8、B11–B13。

## 1. 目标

1. 每个 Worker Agent 有自己的一份配置，自进化只改这一份。
2. 普通会话用官方底座，底座永远是官方的样子。
3. 一个 Agent 名下可以有多条会话（单独聊的、在各个 Space 里的工作记录），它能读到自己的全部记录。
4. 名册里只有全局 Worker Agent；局部的不进名册，用户点一下才进。

## 2. 一个 Agent 存成什么

这里区分本地身份记录和独立的插件配置。远程成员按 Host 与实例地址引用，见[服务器 Agent](agent-space-服务器Agent.md)。

| 存什么 | 放哪 | 怎么改 |
| --- | --- | --- |
| 本地身份、范围和模型信息 | `<服务数据根>/agents/<agentId>/agent.json` | 在名册里修改，默认模型和外部引擎另见下文 |
| 配置：选哪些插件包、覆盖哪些条目、自己的提示词和工具说明 | 自写插件仓库里的 `agents/<agentId>/` | 走现有的修改流程：改、检查、用户批准、生效 |

`agent.json` 的字段以 `packages/util/shared/src/space/agent.ts` 的类型为准。几条类型里读不出的规则：

- `scope` 是 `"global"`（在名册里）、`{ space: spaceId }`（只属于一个 Space）或 `{ session: sessionId }`（只属于一条会话）。
- 本地自建 Agent 的 id 用 `agt_` 前缀，内置项用固定 id。
- 有 `engine`（`claude-code` 或 `codex`）的 Agent 每一轮由外部引擎运行器跑，不走 ActSpace 的循环。

[名册服务](../../../packages/space/roster/src/service.ts)读取身份记录，必要时补建内置项。

- 普通角色头像使用 1–21。创建时未指定有效头像，由 `nextAgentAvatar` 在已加载记录里优先取使用最少、序号较小的头像。启动时不给零值记录补号。
- 默认的 `agt_main` 初始名称为 ActSpace。它是名册中的身份，映射到底座 `main`。默认模型通过服务设置读写，身份文件的 `model` 为空。
- `agt_claude-code` 和 `agt_codex` 是内置全局项。名称和 ID 固定、头像为 0，界面按 ID 画官方标记。仅允许修改 `engineModel`，不能删除或提升。引擎执行规则见[外部引擎 Agent](agent-space-外部引擎Agent.md)。
- 其他本地 Agent 的 `model` 保存模型连接、模型和推理选择，与插件配置独立。名册设置是新选择的来源，已保存的会话选择见第 4 节。
- **代码里有两个容易混的 id。** 运行时已有的 `agentId`（`main:<sessionId>`）指「这条会话里正在跑的那个实例」，已有的 `agent.registry` 登记的也是它。名册里的 Agent 是另一回事，字段叫 `ownerAgentId`（这条会话属于哪个 Agent）。

## 3. 配置放在哪

自写插件仓库相对服务数据根的布局为

```text
harness/repo/
├── harness.yml            底座配置
├── bundles/<包>/            公共插件池。代码类的插件包，按用途命名，谁都能选（A10）
└── agents/<agentId>/
    ├── harness.yml          这个 Agent 的配置文件：启用哪些包、覆盖哪些条目
    └── context/             这个 Agent 自己的文本：提示词、工具说明、规则、Skill（A9）
```

- `agents/<agentId>/harness.yml` 和根配置都通过 `bundles` 与 `overrides` 表达选择及覆盖。
- `agents/<agentId>/context/` 用上下文自进化 V3 的格式（每个文件开头写 `mode: append` 或 `replace`）。它相当于「只属于这个 Agent 的最后一个包」，排在它启用的其他包之后。
- 每套 Harness 按已批准的选择装配，文本按 Harness 隔离。Host 共享资源和全局禁用开关仍会影响可用能力。

Space 新建局部 Worker 时，初始 `harness.yml` 和 guidance（带 `mode: append` 头的 `context/system.md`）由 `harness-repo` 在创建工作记录前一起提交到 `main`；删除 Agent 时也由它提交配置删除。初始化、删除和自进化合并共用一把 main 写锁，提交只包含本次操作的路径，保留其他暂存和未暂存改动。身份编辑和局部转全局只改 `agent.json`，不搬动或重写仓库配置。

**遗留文件的受限修复。** 自进化服务打开仓库时和合并前，只自动接纳两类遗留，其余都留给人工并由 main 脏树检查拒绝合并：

- 未跟踪的 guidance：只接纳有持久名册记录、`origin: coordinator` 且仍有 Space 协调者添加成员记录的 Agent 的 `agents/<id>/context/system.md`（含已提升为全局的成员）；正文保留并补 append 头。符号链接、已跟踪文件、其他配置、无来源记录的文件、头部疑似无效的文件都不自动接纳。
- 未提交的删除：只有 `agents/<id>/` 配置目录和 `agents/<id>/agent.json` 都已不存在，且 main 中该 Agent 的每个已跟踪文件都恰好是未暂存删除时，才按完整文件集合提交「删除 Agent 配置」。身份仍在、目录仍在、部分删除、已暂存删除或修改一律保留。

其他路径的暂存及未暂存内容不变，不会被猜测为应用写入，也不会自动提交或丢弃。

## 4. 会话怎么归到一个 Agent 名下

[运行时](../../../packages/core/runtime/src/harness/managed-runs.ts)根据会话归属分配 Harness。运行中读取能力会优先使用该次运行的版本。

| 事项 | 做法 |
| --- | --- |
| 归属存在哪 | 会话日志里的一条可变记录 `session/agent-set`，内容是 `ownerAgentId`。不放进不可变的文件头，因为普通会话可能中途长成一个 Agent（第 6 节） |
| 每一轮用哪套 Harness | 缺少归属或属于 `agt_main` 时用底座 `main`。其他本地 Worker 按归属取自己的 Harness |
| 何时装载 | 首次使用时装载。非底座 Harness 没有使用者后默认空闲 10 分钟卸载，底座常驻 |
| 用哪个模型 | 普通运行优先用本次任务记录的配置，其次会话 `modelSelection`，再看归属 Agent 的模型。明确选择无效会报错，恢复的旧选择不可用时回退到服务默认模型。见 [model-selection.ts](../../../packages/core/runtime/src/harness/model-selection.ts) |
| 会话改选 | 运行时将变化写入 `session/model-set` 并 flush，重新打开后可恢复。外部引擎使用自己的模型选项 |
| 子智能体、手动压缩 | 内置子智能体继承运行版本，普通会话的手动压缩按会话归属取 Harness。Claude Code 和 Codex 自管上下文，不支持手动压缩 |
| 会话列表 | 会话摘要里带上 `ownerAgentId`，界面据此显示头像 |

四种会话对应的归属：

| 会话 | `ownerAgentId` | 用哪套 harness |
| --- | --- | --- |
| 普通会话 | 未设置或 `agt_main`，都不算名册 owner | `main`（底座） |
| 在名册里某个 Worker Agent 下新建的（A18） | 这个 Agent | 它自己的 |
| Space 里 Worker Agent 的工作记录 | 这个 Agent | 它自己的 |
| Space 里协调 Agent 的工作记录 | 没有 | `main`。协调 Agent 用官方配置（B2），它的派活能力来自一个内置插件，见 [V1-03](agent-space-V1-03-Space与协调Agent.md) 第 4 节 |

**新建会话带 Agent。** RPC `sessions.create` 有可选入参 `agentId`，新建会话时写第一条 `session/agent-set`，这条会话从第一轮起就是这个 Agent 的。只接受名册里的全局 Agent：局部 Agent 和不在名册里的 `agentId` 直接报错，不悄悄建成底座会话；Host 没有名册服务时一律拒绝 `agentId`。不带 `agentId` 或显式指定默认 `agt_main` 都按底座会话判断历史权限。桌面主进程把界面的 `sessions.create` 转成同名协议方法并带上 `agentId`，由服务按名册检查。协议说明见 `packages/host/agent-host/README.md`。

## 5. 自进化只改自己

`plugin_edit_*` 按会话归属确定修改目标。下表适用于用户会话内发起的修改，工程师的被动提议见第 8.3 节。

| 在哪里触发 | 改的是谁 |
| --- | --- |
| 属于某个 Agent 的会话 | 这个 Agent 的 `agents/<agentId>/` |
| 普通会话 | 新长出一个局部 Worker Agent，见第 6 节 |
| 协调 Agent 的工作记录 | 第一版不做（B3）。工具返回「协调 Agent 第一版不自进化。」 |

**文本类的改动**（提示词、工具说明、规则、Skill）写进这个 Agent 的 `context/`。别的 Agent 看不到，也不受影响。

**要改代码时**，三条规则（A10、A11）：

1. 先看池子。`harness_inspect` 列出 `bundles/` 里已有的包和每个包的一句用途说明。有合适的，在自己的 `harness.yml` 里启用就行。
2. 没有合适的才新建，新包放进 `bundles/`，按用途命名，写一句用途说明。
3. 底座或另一个 Agent 已启用的包必须先复制。改动副本后切换自己的配置，提交检查及锁内合并都会核对共用关系。见[修改流程](../自进化的方案设计/V4-02-自我改进-修改检查与上线.md)。

**生效时机**按[分层规范](../agent-plugin-runtime/agent-spec-profile-bundle-patch-layering.md)判断。等待某套 Harness 空闲指其租约归零，运行、后台任务或审批都可能持有租约。

**批准记录**按 Agent 分开存。每个 Agent 各有自己的「已批准的版本」「上一个能用的版本」，一个 Agent 的配置坏了退回上一版，不影响别人。

两处现有的全局开关不变，对所有 Agent 一起生效：

- 「扩展 › 插件」里的内置插件开关在装配前生效。已禁用的内置项不能靠单个 Agent 的选择重新打开。
- 「停用全部自写插件」按重启后的配置生效，保留磁盘文件。开关与实际装载状态见[扩展页规范](../frontend/front-扩展页规范.md)。

### 5.1 共用的插件按三类拆

「每个 Agent 一套 harness」要成立，只在 Host 里装一份的插件得先分清：哪些是「这套 harness 怎么做事」，哪些是「大家共用的资源」，哪些是「整个应用只能有一个的引擎」。三类做法不同。

| 类 | 做法 | 包括 |
| --- | --- | --- |
| 行为类 | 各 Harness 装入自己的行为和文本。两侧都装载的条目只能在 Harness 一侧替换 | `context-texts`、`session-checkpoint-policy`、`todo-projection` 等以[插件清单入口](../架构优化/02-插件结构设计.md)为准 |
| 资源类 | 还在 Host，只加一个「属于哪个 harness / 哪个 Agent」的维度 | 审批（请求带 `ownerAgentId`）、`agent.registry`（只记是哪套 harness 登记的，实例表仍是一张）、`session.projection` 的投影贡献者（按 harness 引用计数）、主 Agent 的形态（每套 harness 自己的，工具没装就把必选成员当可选） |
| 引擎类 | 不复制，保持一份 | 日志编码（journal codec）、持久化、`session-runtime`、`stats-read-model` |

**为什么引擎类不复制。**

- 一个会话文件只能有一个写入者。复制持久化或 `session-runtime`，就会有两份对同一个目录写，顺序和落盘屏障都保证不了。
- 日志编码是数据格式，不是策略。一份会话里的事件，不管哪套 harness 写的，读出来必须一样。
- 会话已经记录归属。按归属筛选审批、统计与历史读取时复用该字段，缺省和 `agt_main` 对应底座。
- 统计读的是同一批日志，复制出来的两份只会各算一半。

**文本登记表（`context-texts`）。** Host 里只有一个「表中心」。默认文本（通知、后台任务、子 Agent 这些）由 Host 登记一次，所有 harness 都看得到；每套 harness 自己登记的默认文本和上下文文件批次，只有它自己看得到，同一个文本 id 各取各的。Host 代码没有会话归属，读的是 `main` 的那一张。一套 harness 离开时，它登记的东西跟着撤掉。

Host 替某条会话做事时有会话归属：标题提示词、子 Agent 的首任务和结果、后台任务和重启结果通知、Space 向成员会话投递的消息外层文本，都跟随收件会话所属 Agent 的 Harness。已接纳的会话工作使用能力租约，运行中跟随该 Run 的版本，未加载时加载所属 Agent，失败不能换用底座。异步通知或子 Agent 激活只保留不可变文本快照；应用修改的空闲回调交付通知时，直接同步读取已经加载的收件 Harness，不能在 Control 门闩内再次申请租约。标题无法取到所属 Harness 的提示词时，沿用首条消息作为标题，不用底座提示词再请求一次模型。共享 Space 事件记录、无会话的 Host 校验和回放裁判仍读 `main`；只读检查和工程师概览不触发加载。

**审批。** 审批请求里的 `ownerAgentId` 是这条会话属于哪个 Agent；底座会话没有这个字段。历史读取、侧聊、Harness 选择和审批统一通过 `sessionAgentOwner` 把缺省归属和 `agt_main` 视为底座。按归属过滤待处理审批时，指定 `agt_main` 只匹配底座，省略过滤条件则包含所有归属。

**插件页**通过目录中的作用范围和实际装载状态展示条目。Harness 范围的条目可以服务多条会话，详见[插件结构](../架构优化/02-插件结构设计.md)。

## 6. 局部和全局

| 事项 | 做法 |
| --- | --- |
| 局部 Worker Agent 怎么来 | 两种：协调 Agent 在 Space 里新建（`scope` 是 `{ space: id }`）；普通会话里进化长出来（`scope` 是 `{ session: id }`） |
| 变成全局（「留下」） | 把 `scope` 改成 `global`，记下 `promotedAt`，让用户确认一下名字。配置和工作记录本来就挂在它的 id 下，不用搬（B11） |
| 局部的限制 | 不出现在名册里；不能在它下面新建会话；不能被拉进别的 Space（B12） |
| 所属的 Space 归档时 | 局部的跟着停住，不能干活，不能变成全局（B16） |
| 所属的 Space 或会话被删除时 | 局部的一起删：`agent.json` 和仓库里的 `agents/<agentId>/` 都删掉。池子里的包不动 |
| 删除全局 Worker Agent | 删除前预览会话数量与所属 Space。仍有运行、排队或待续任务时拒绝删除。删除后保留既有记录，移除成员关系。内置项不允许删除 |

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

## 8. 边界决定

### 8.1 根目录的自进化配置

按[服务边界 V1-03](../架构优化/服务边界-V1-03-启动退出和密钥.md)，服务启动时直接读取已经批准的插件组合。根目录的 `harness.yml` 和批准记录留在原处。服务不会据此创建「我的 Agent」、搬动会话或写迁移标记。

### 8.2 整个应用共用的插件怎么改（Q2）

边界按第 5.1 节和[提交检查](../../../packages/harness-evolution/plugin-manager/src/check.ts)执行。

- 名册 Agent 只能修改自己的 Harness。涉及 Host 操作时检查失败，不能替换整个进程共享的服务。
- 既在 Host 又在 Harness 装载的条目，改动走 Harness 侧。通过 `hostPatch` 修改这种条目的包要调整写法，未能加载时走[装载回退](../agent-plugin-runtime/agent-spec-profile-bundle-patch-layering.md)。
- 底座修改有单独的准入规则，不能据此推断名册 Agent 有同样权限。
- 是否长期禁止替换引擎与外壳、双侧条目的 Host 副本是否允许更改、哪些共享资源适合下移，还没定，见[技术债](../../exec-plans/tech-debt-tracker.md)「Host 一侧条目的自进化」。

### 8.3 Harness 工程师按 Agent 工作（U3，Q3）

一次运行可以先处理底座，再依次处理有新记录的名册 Agent。一次修改只对应一个目标。底座概览可以参考跨 Agent 的改进历史，具体材料的筛选见[发现问题](../自进化的方案设计/V4-03-自我改进-发现问题.md)。

工程师根据普通会话提出的修改获批后创建全局 Worker Agent，保留普通会话原归属。用户会话里主动长成局部 Agent 的顺序见第 6 节。涉及多个使用方的插件合并仍须满足共用包保护，不能直接改动所有 Agent 的配置。

## 9. 实现入口

| 关注点 | 依据 |
| --- | --- |
| 名册、身份与删除 | [RosterService](../../../packages/space/roster/src/service.ts) 和[桌面桥](front-space-V1-接口与界面清单.md) |
| 归属、配置与会话恢复 | [ManagedRuns](../../../packages/core/runtime/src/harness/managed-runs.ts)、[Space 消息](agent-space-V1-04-消息.md) |
| 加载与空闲卸载 | [Harness 控制服务](../../../packages/harness-evolution/harness-control/src/service.ts)、[分层与装配](../agent-plugin-runtime/agent-spec-profile-bundle-patch-layering.md) |
| 修改、检查与用量归属 | [修改工作树](../自进化的方案设计/V4-02-自我改进-修改检查与上线.md)、[Harness 统计](../自进化的方案设计/11-Harness统计设计.md) |
| 文本与归属读取 | [上下文文本](../自进化的方案设计/V3-02-上下文自进化-文本条目与上下文文件.md)、[会话记录](../agent-runtime/agent-session-transcript.md) |

### 9.1 自进化按 Agent 的做法

**装载失败。** 一个 Agent 的 harness 起不来，只挡住这个 Agent 的会话，错误写清是哪个 Agent、为什么；底座和别的 Agent 照常。

**仓库视图。** 一个 git 仓库、一条 `main`，目录见第 3 节。读某个 Agent 的视图时，`agents/<id>/harness.yml` 当作 `harness.yml`，`agents/<id>/context/**` 当作最后一个虚拟包 `agent-context`，别的 Agent 的内容看不到。

**修改记录。** 每个修改记录带 `agentId`（长新 Agent 的那种还带一个预留 id）。修改的内部名字加 Agent 前缀（`a<id 前 10 位>-<名字>`），所以两个 Agent 可以各有一个叫 `tune` 的修改；界面上仍显示原名。提交信息里多一行 `Agent: <id>`，历史可以按 Agent 过滤。状态变化的事件里带的是加了前缀的名字。 编辑锁全局一把。

**已批准状态按 Agent 分开。** 底座沿用 `approved.json`；Agent 的放在 `harness/state/agents/<id>/approved.json`。装载时 `selectionFor` 按「待生效、已批准、上一个能用的、官方」依次试。

**共用包规则。** 第 5 节第 3 条的检查在提交时做一次，合并时在锁里再查一次，防止检查之后别的 Agent 也用上了它。复制走 `copy: ["bundle:<包名>"]`，复制后这个 Agent 的配置自动改成启用副本。从官方内置复制时，启用的是这个 Agent 自己的配置，不是底座的。

**设置页。** 服务从根配置读取自写插件包。恢复时停用的包可在正常启动后重新启用。「停用全部自写插件」仍然全局。

**投影贡献者。** 会话投影按 id 登记。第一个活会话打开时，当时已有的 id 集合封住：已有的 id 不能换实现，也不能删。封住之后，Agent 的 harness 可以：

- 加入已有的 id：登记的形状（投影的键和 `stateVersions`）必须和已有的一致，否则装载时被拒，错误里写明哪个 id、差在哪；形状一致就按引用计数加入，沿用最先登记的那份实现。
- 登记新的 id（追加）：这是 Agent 自写插件带来新会话投影的路径。新 id 只对**之后**打开或之后读到的会话生效，已经打开的会话不回头补；读模型的缓存靠 `stateVersions` 判失效，新 id 的缓存从空开始。最后一个持有它的 harness 离开时，这个 id 一起撤掉。

同一 id 不同实现（形状对不上）装载时被拒，只影响这个 Agent。已知限制：一个 Agent 改了已有投影的逻辑、但形状没变时，沿用先装上的实现，这个 Agent 的修改不生效，见[技术债](../../exec-plans/tech-debt-tracker.md)「会话投影」。

**按 Agent 的统计。** 统计读模型的 `HarnessStatsFilter` 有可选的 `agentId`：按会话**当前**的归属算（归属是可变的 `session/agent-set`，改了数字跟着变）；`main` 表示底座，即没有归属、也不是 Space 协调会话的会话；缺省不筛。统计页、`harness_stats` 工具和工程师的指标概览共用这一个筛选。工程师给某个 Agent 提议时，概览只算它名下的会话，对底座只算底座的。
