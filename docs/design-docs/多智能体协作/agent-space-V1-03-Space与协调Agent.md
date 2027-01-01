# Space V1-03：Space 与协调 Agent

规定一个 Space 存成什么、成员怎么进来、协调 Agent 由什么组成、Space 怎么归档和删除。

概念来自[概念决策](agent-space-概念决策.md)的 A13、A14、A21–A24、B1–B16。

## 1. 目标

1. 一个 Space 把一个协调 Agent 和几个 Worker Agent 放在一起，每个 Agent 在里面有一条连续的工作记录。
2. Space 不是新的会话种类：里面每一条都是普通的会话，只是多了「属于哪个 Space、是什么角色」。
3. 各 Space 使用官方的协调 Agent。它优先派活，也能在当前工具和权限范围内自己执行。

## 2. 一个 Space 存成什么

每个 Space 一个目录，放在主目录下：

```text
<服务数据根>/spaces/<spaceId>/
├── space.json          名字、工作目录、成员、状态
├── AGENTS.md           Space 指令：这个 Space 里所有成员都要遵守的规矩（第 2.1 节）
├── board.jsonl         共享看板（V1-05）
├── messages.jsonl      消息流水（V1-04）
├── pending-mail/       群发暂存和逐目标进度（V1-04）
├── events.jsonl        订阅收到的事件和去重记录（V1-06）
├── deliveries.jsonl     文件交付记录
├── pending-deliveries/  尚待确认的收件操作
└── received/            远程交付在本机的收件副本，按来源分目录
```

`space.json` 的字段以 `packages/util/shared/src/space/space.ts` 的 `SpaceRecord` 为准。几条类型里读不出的规则：

- `instructions` 是 Space 指令，正文不在 `space.json` 里，见第 2.1 节。
- `workDir` 只有一个。创建时不填或修改时传 `null`，服务取默认工作区，未能取得默认目录时需手选。服务把实际的绝对路径存到 Space 并传给协调 Agent 和共享该目录的本机成员，独立工作树保持原目录。创建和修改时拒绝相对路径；已存的相对路径照常读出，界面显示警告。
- 成员的 `sessionId` 是本地工作记录的会话 id。远程成员（`location: server`）定位须看实例地址和绑定，不能用本地会话方法直接操作；它的权限写入以回执为准。
- 移出的成员在 `removedMembers` 里留名字快照，见[库](front-space-库.md)。Space 级的成员权限 `memberPermission` 见[成员权限](front-space-成员权限与审批托盘.md)。

`space.json` 的更新在同一 Space 内排队，先写临时文件再改名。订阅与提议通过 `service-settings.json` 的域保存，详见[订阅](agent-space-V1-06-订阅.md)。

### 2.1 Space 指令

Space 指令是这个 Space 里所有成员都要遵守的规矩（B4、B17），一份 Markdown，存成 `<服务数据根>/spaces/<spaceId>/AGENTS.md`。它跟着 Space 走，不跟着项目走：一个 Space 可以换工作目录、成员可以各在各的目录里干活，同一个项目也可以被几个 Space 打开，所以不写进项目的 `AGENTS.md`。它也不是记忆模块：没有专门的工具、没有检索，就是一个文件，用户在右栏「指令」里写，协调 Agent 用普通的文件工具写（B18）。

- **文件是唯一来源**。Space 服务内存里留一份，只为了不在每次取上下文时读盘；它在这几个时候重读文件（`syncInstructions`，有界读取，和别的规则文件一样）：本机会话每个 Turn 解析规则之前、这个 Space 里任何一条会话的 Turn 停下来时、`spaces.get`、给服务器成员发消息之前、给外部引擎拼提示之前。内容变了就换掉内存里那份并发 `space-changed`，界面跟着变。所以协调 Agent 或用户直接改文件都不用重启。
- **谁来写**。界面走 `spaces.update` 的 `instructions`，写法和 `space.json` 一样（临时文件再改名），上限 64 KB，超了拒绝保存；保存前先重读一次，文件已经不是界面上那份时拒绝（`CONFLICT`），界面收到新内容后由用户决定用哪一份。`spaces.create` 仍然接受 `instructions`，桌面端的新建弹窗不再传。协调 Agent 直接用 `read_file`、`edit_file`、`write_file` 改这个文件，见下面「协调 Agent 怎么写」。
- **文件太大**。直接改文件可以超过 64 KB。这时只取前 64 KB 里完整的行，`SpaceRecord.instructionsOversize` 为 `true`：成员看到的就是这一部分，界面只读并提示，`spaces.update` 拒绝改指令（不然保存会把后面的丢掉）。
- **`space.json` 里的 `instructions`**。固定写空字符串：更早的版本要求这个字段是字符串，留着它降级后还能启动。更早的版本把正文存在这里；启动时发现 `AGENTS.md` 不存在而这里有字，就把它搬进 `AGENTS.md`。`AGENTS.md` 存在（哪怕是空的）就以它为准，所以清空指令写的是空文件，不删文件。
- **怎么到成员手里**。分三条路，内容是同一份：

| 成员 | 怎么拿到 |
| --- | --- |
| 本机的协调 Agent 和本机成员 | 作为一条规则进系统提示词，和 `AGENTS.md` 规则同一套机制，见[上下文引擎规范](../上下文管理引擎设计/agent-context-engine.md#来源)「规则与 Skill 的加载边界」。轨迹里是一行「规则」，上下文面板里归在「规则」下，标题是这个文件的路径 |
| 服务器成员 | 随每次调用带过去的 Space 信息，写在 `space-info` 补充里（「Space 指令（所有成员都要遵守）：……」） |
| 外部引擎成员（Claude Code、Codex） | 追加在引擎系统提示后面的 Space 信息里，同一段文字 |

- **什么时候生效**。改完之后，每个成员的下一个 Turn 用新内容；正在跑的 Turn 不变（协调 Agent 自己写的那一轮也一样）。本机成员的系统提示词会因此变一次（规则文件变化本来就是允许改系统提示词的情况之一）。
- 成员开的子智能体不带 Space 指令：它们只拿到派给它的那件事。

**协调 Agent 怎么写。** 不加工具，只做两件事：

- 系统提示里多一段（文本 `system/space/coordinator-instructions`，带变量 `path`）：这个文件在哪；什么时候写（用户明确要求记下来，或在对话里定下了对整个 Space 长期有效的规矩、工作流程）；什么不写（只管这一次的要求、只针对某个成员的话、读代码就知道的事、密钥、自己推测的事）；怎么写（先读再改，一条规矩一行，不重复、不整份重写、不删用户写的）；写完告诉用户记了什么，说在哪里跟它平时的汇报方式走（现在是这一轮的最后一段回复，`report_to_user` 开着时用它）。只有本机的协调 Agent 有这一段，成员没有。
- 这一个文件对这个 Space 的协调 Agent 免工作区范围审批（`agent-factory-plugin.ts` 的 `coordinatorInstructionsPath`）：只放行读和写，不放行删除；只认这条会话自己 Space 的那个文件，Space 目录里别的文件照旧要审批；成员、协调 Agent 开的子智能体、已归档的 Space 不放行；路径按真实路径比较，文件本身是符号链接时文件工具照旧拒绝。

消息流里它就是一条普通的文件修改记录，不另做卡片。成员不能改这个文件是靠审批拦的，不是硬拒绝：成员在完全访问权限下仍然写得进去，和它能写工作区外任何文件是同一回事。

## 3. Space 里的会话

本地协调 Agent 与本地 Worker 的工作记录各是一条会话，创建时在文件头写入以下可选字段。[远程成员](agent-space-服务器Agent.md)使用服务器会话和地址绑定。

```text
space: { spaceId, role: "coordinator" | "worker" }
```

- 这个字段创建后不变，所以放在文件头（做法和 Harness 工程师标记一样）。
- 有这个字段的会话不出现在普通的会话列表里，只在 Space 里显示。
- 协调 Agent 和首位本地 Worker 使用 Space 的 `workDir`。其他本地 Worker 可能使用自己的工作树。
- 一个 Worker Agent 在一个 Space 里只有一条（A23），太长了走现有的压缩。它进别的 Space，是另一条新的（A21）；可以同时在几个 Space 里干活（A22）。
- **工作目录共享**。没有显式指定成员目录时，创建后续本机 Worker 才尝试创建工作树，按成员次序判断，无需等待成员实际写文件。远程成员不计入本地次序。Host 缺端口、不是 Git 仓库或创建失败时仍共用原目录。验收隔离要核对成员的 `worktree` 和实际运行目录。

## 4. 协调 Agent 由什么组成

协调 Agent = 官方底座 + 一个内置的「Space 插件」。不单独做一套配置。

「Space 插件」是各套 Harness 共用的会话插件。它按会话文件头的 `space` 字段提供 Space 能力，另按会话归属提供历史查询。

| 角色 | 这个插件做什么 |
| --- | --- |
| 协调 Agent（`role: coordinator`） | 提供协调角色提示、全部 Space 工具和模型列表，禁用子智能体委派 |
| Worker Agent（`role: worker`） | 加一小段系统提示（你在一个 Space 里、怎么发消息、怎么更新自己的任务）；只提供成员该有的工具 |
| 不在 Space 里的会话 | 不提供 Space 工具。`session_history` 单独按[会话归属](agent-space-V1-02-Agent与名册.md)提供 |

这样每个 Space 的协调 Agent 自然是同一个样子（B2），Worker Agent 进 Space 也不用改自己的配置。

**协调 Agent 的系统提示写什么：**

- 协调 Agent 是这个 Space 的负责人，理解目标、拆分任务、派给合适的成员，收到结果通知后再跟进，直到交付（B1）。
- 小事可以自己处理。出方案、开发、评审、验收等需要交付结果的任务交给 Space 成员（A14）。用户把执行者叫作子智能体时，也交给 Space 成员。
- 为回答用户、写清任务或判断回报，可以自己做小的查找。大的调查派给成员，已经派出的工作不重复做。优先用现有成员，不为一次查找新建成员（它没有移除成员的工具）。
- 用户明确要求新建成员时，直接新建。其他情况先选现有成员，再从名册里拉入合适的全局 Agent，都不合适才新建局部成员（B5、B6）。
- 每个成员负责 Space 里的一块范围，名字和描述写的就是这块范围（B19）。开始时范围划得大，一块一个成员。某一块里的一部分要和原成员手上的任务并行，或者反复出现、做法和其余部分不同时，从里面分出范围更具体的成员，原成员继续负责其余部分。
- 新建成员的名字写负责的范围，不写分不出范围的工种名（如「前端开发」）、任务名、bug 名、模型名、编号或字母后缀，不和现有成员重名。描述必填，写清负责什么、不负责什么。工作指引写长期怎么工作，当次任务写进任务详情。换模型用 `update_member`，不写进名字。
- 派活前对照成员名单里的描述选人。几个成员的范围都包含这件活时，给范围最具体的那个。它手上还有没做完的任务时，同一块的活等它回报后再派。
- 几个成员同时改代码时可能共用 Space 工作目录（第 10.1 节），协调 Agent 在任务里写明各自的分支和工作树，或给成员指定目录。
- 加成员失败时按报错修正参数，避免原样重试。仍然失败就向用户说明原因。
- 互不依赖的任务在同一轮派完，最后一段回复向用户说明分工和后续安排，随即结束本轮。派发回执只确认送达。派发失败且无法解决时如实说明。
- 成员独立工作期间，协调 Agent 不轮询进度。用户可以继续对话，补充要求用 `message_agents` 告诉原成员。收到成员回报后核对结果和证据，再汇报或派下一步。例如修复合格后再派验收，注明改动位置和验收标准。
- 向用户提到成员时一律用成员名单里的名字，不用模型名或成员 id 代替。
- 每件派出去的活都用 `assign_task` 记在看板上，把检索结果和交付要求写进任务详情（K6）。活多、要分几块或者分先后做的，先用 `board_plan` 拆成树记到看板上，再把眼下能做的用 `assign_task` 派出去（K11）。

A14 用提示词表达优先派活的偏好，没有给协调 Agent 增加只读限制。实际能用的工具由启用项、角色和执行方权限共同决定。模型可能亲自处理，见[留意事项](agent-space-后续需要留意的事情.md) L24。

**工具清单按角色固定。** 协调 Agent 始终有 `send_file`。服务器成员的增减、开关和 Space 归档或恢复都不改变工具清单。执行时先检查归档状态，已归档的 Space 操作返回 `spaceArchived`。未归档但没有开启的服务器成员时，协调 Agent 调用 `send_file` 返回 `sendFileNoServer`。错误沿用 `tool-space` 的 `texts.ts`。

**Space 工具一览**

| 工具 | 谁能用 | 做什么 | 详见 |
| --- | --- | --- | --- |
| `message_agents` | 所有成员 | 给一个或几个成员发消息 | V1-04 |
| `board_read` | 所有成员 | 读看板 | V1-05 |
| `board_update` | 所有成员 | Worker Agent 改自己那条任务的状态，协调 Agent 能改任何一条（含收回、挪位置和取消；换人走 `assign_task`）；所有人都能发通知；撤回通知时 Worker Agent 只能撤自己发的，协调 Agent 能撤任何一条 | V1-05 |
| `board_plan` | 协调 Agent | 计划：一次把一棵任务树记到看板上，都是待派，不给任何人发消息 | V1-05 |
| `assign_task` | 协调 Agent | 派活：派看板上已有的一条任务（含换人），或者新记一条并派出去；都给对方发消息 | V1-05 |
| `add_member` | 协调 Agent | 从名册拉一个 Worker Agent，或者新建一个局部的 | 第 5 节 |
| `update_member` | 协调 Agent | 按成员 ID 修改本 Space 的局部成员 | 第 5 节 |
| `list_subagent_models` | 协调 Agent 和普通主会话等 | 查询可用模型和推理档位 | 子智能体插件 |
| `report_to_user`（关着） | 协调 Agent | 向用户汇报。`text` 按正文显示给用户，它说的其他话在界面上算过程。见下 | [消息流](front-space-消息流收敛.md) |
| `suggest_keep` | 协调 Agent | 向用户提议留下某个局部 Worker Agent | 第 6 节 |
| `reply_external`、`propose_subscription` | 协调 Agent | 回复外部来的事件、提议加一条订阅。也由这个插件注册 | V1-06 |
| `send_file` | 协调 Agent、服务器 Worker | 协调 Agent 发给开启的服务器成员，服务器 Worker 发回电脑。本机 Worker 不提供 | [跨服务发文件](../架构优化/服务边界-V2-04-Space成员和审批.md#54-发文件) |

**`report_to_user` 先关掉**（2026-12-26 定）：模型调用完它还要再说一句话才结束这一轮，多一次请求，也多一句没用的话。现在桌面端把协调 Agent 每次正常结束的回复都当作汇报，同一轮可以有多次。代码留着，开关是 `tool-space` 的 `REPORT_TO_USER_ENABLED`，要不要再开以后定。打开时的行为：它只有一个参数 `text`（Markdown，不能为空）。它不发消息、不进流水、不叫醒任何人，只在协调 Agent 自己的会话里留下这次调用，返回 `reported: true`。它没有外部副作用，Plan 模式也能用。没调用时，桌面端按[消息流的汇报规则](front-space-消息流收敛.md#61-汇报)显示。

名字要避开现有的 `send_message`：那是给子智能体用的，只能在父子之间发。Space 的 Worker Agent 仍然可以开子智能体，两个工具会同时存在。

**协调 Agent 可以查模型，委派工作走 Space 成员。** `agent-factory` 为协调 Agent 保留子智能体插件里的 `list_subagent_models`，显示当前可用的模型键和推理档位。`agent`、`agent_fork`、`send_message`、`agent_codex` 和 `agent_claude_code` 仍然不可见，按名字调用也会被拒绝。公共后台任务工具和其他会话的工具不受影响。

**协调 Agent 没有停成员的工具，也不打算加**（2026-12-26 定）。成员的运行和它留在后台的命令归成员自己管：协调 Agent 要成员停下时用 `message_agents` 告诉它，成员用自己的 `task_stop` 停。连后台命令一起停的入口只有用户这边的归档 Space、移除成员和远端成员的停止按钮（`spaces.stopMember`）。

**每个成员每一轮都能看到的 Space 信息**，由这个插件放进输入里：

- Space 的名字。
- Space 指令：服务器成员和外部引擎成员在这里拿到；本机成员的在系统提示词里，这里不重复（第 2.1 节）。
- 成员名单：每个成员的名字、擅长什么、是不是局部的。
- 自己在这里的角色。
- 看板上的通知（V1-05）。
- 只给协调 Agent 的 `space-roster` 补充列出全局 Agent 的 id、名字和专长。先排除已有成员，再按 Agent id 升序排列，取前 50 个。

名字、指令、名单或名册变了，才会追加一份新的；没变就不重复放。这是现有的「补充上下文」做法，不破坏提示缓存。

## 5. 成员怎么进来

| 谁 | 怎么做 | 结果 |
| --- | --- | --- |
| 用户 | 新建 Space 时选，或者之后在成员面板里加 | 从名册拉一个全局 Worker Agent |
| 协调 Agent | `add_member`，只填名册中的 `agentId` | 同上 |
| 协调 Agent | `add_member`，填写名字 `name`、描述 `description` 和工作指引 `guidance`，可选填 `model`、`reasoning_effort` 和 `workDir` | 新建一个局部 Worker Agent（`scope: space:<id>`），直接加入 |

`add_member` 将空字符串和只有空白字符的字段视为未填。两种方式都没填、同时填了有效的 `agentId` 和任一新建字段、或新建时缺少必填项，都会返回参数错误。

两条命名规则由工具拒绝，不只靠提示词：新建时描述为空返回 `descriptionRequired`；新建或改名后的名字和本 Space 其他成员相同（去掉首尾空白、不分大小写）返回 `memberNameTaken`。重名检查在 Space 服务里做，描述必填只在 `add_member` 工具里做。从名册拉入的全局 Agent 不受这两条限制。

添加本机成员会创建带 `space` 字段的工作记录。远程成员在首次调用前可以只有资料，见[服务器成员](agent-space-服务器Agent.md)。

**新建局部 Worker Agent 时它有什么：**

- 配置从空的开始，也就是官方底座的样子（A25 的「复制一份」：之后它的配置就是它自己的）。
- 协调 Agent 写的工作指引放进它的 `context/system.md`，作为它的第一段自己的提示词。
- 模型默认和协调 Agent 用同一个，用户可以在成员面板里改。

协调 Agent 新建成员不需要用户批准：新成员只是一份空配置加一段提示词，它之后做任何需要批准的操作，照常要批准。

**修改局部成员**。协调 Agent 调用 `update_member`，填写 `agentId` 和至少一个需要修改的字段。只允许当前未归档 Space 的本机局部成员。已提升为全局的成员、外部引擎和服务器成员不接受修改。保留成员 ID、会话和任务历史。

- `name` 和 `description` 更新名册，描述可清空，名字不能和本 Space 其他成员相同。`guidance` 完整替换工作指引，保留其他配置。服务通过 Harness 仓库的写锁提交指引，有本地未提交修改时拒绝覆盖。成员请求只注入一份已提交的指引。
- `model` 填查询返回的模型键，`reasoning_effort` 填该模型支持的档位。可单独改档位。换到不同模型时未填档位则使用新模型默认值。协调 Agent 的成员名单显示局部成员的名册配置。修改模型或档位会清除该成员会话的旧模型覆盖，后续新任务按名册选择模型。已开始的执行和已保存的任务配置保持原样。
- `workDir` 可以是绝对路径或相对 Space 工作目录的路径，解析符号链接后也必须在该目录内且已存在。创建时指定目录会直接使用它，省略则沿用原来的共享目录或自动工作树逻辑。成员正在工作、有待处理任务、等待审批或绑定独立工作树时不能换目录。后来整体修改 Space 目录时，仍按原规则切换所有未绑定工作树的本地会话。

**移出成员**（用户在成员面板里做）：

- 全局的：从成员列表里去掉。它在这个 Space 的工作记录留着，只读。
- 局部的：等于删除它，先确认。

## 6. 留下一个局部 Worker Agent

- 协调 Agent 认为某个局部成员做得好、以后还用得上时，用 `suggest_keep` 向用户提议留下。同一个 Agent 只提议一次，由系统保证（B15）。
- 它的标签页头部一直有「留下」按钮。
- 用户点了留下，它变成全局的，进名册（[V1-02](agent-space-V1-02-Agent与名册.md) 第 6 节）。它在这个 Space 里的成员位置和工作记录不变。

## 7. 用户对谁说话

用户可以对协调 Agent 说，也可以直接对某个 Worker Agent 说（B9）。两种都是往那条会话里提交一条普通的用户消息，和现在的会话完全一样，「↳ 插入」和排队也一样。

用户直接对 Worker Agent 说话引起的那一轮，要不要通知协调 Agent，见 [V1-04](agent-space-V1-04-消息.md) 第 5 节（Q6：不通知）。

## 8. 归档和删除

| | 归档 | 删除 |
| --- | --- | --- |
| 能不能回去 | 能 | 不能 |
| 正在跑的 Agent | 先确认，然后全部停下，连同它们留在后台的命令和子智能体 | 同左 |
| 工作记录 | 留着，只读 | 归档协调 Agent 和本机成员的会话，移除与 Space 的关联入口 |
| 没处理完的来信 | 保留，恢复后按唤醒规则处理 | Space 目录下的待投记录随目录删除。已写入本地信箱的内容随会话归档 |
| 看板、库、消息流水 | 留着 | 删除 Space 目录内的看板、交付记录、消息和 `received/` 收件副本。工作目录里和远端的原件保留 |
| 订阅 | 全部停下，不收事件 | 删掉 |
| 局部 Worker Agent | 跟着停住，不能干活，不能变成全局（B16） | 一起删。确认框里写明有几个、叫什么（B14） |
| 全局 Worker Agent | 不受影响，在别处照常用 | 不受影响。它在这个 Space 里学到并已批准的进化，留在它自己的配置里 |

[删除流程](../../../packages/space/space/src/service.ts)先归档 Space、清理订阅，再归档协调 Agent 和本机成员的会话，删除局部 Agent 和 Space 目录。库里的条目可能指向目录外的原件，也可能指向本机收件副本。要保留收件副本，先另存到 Space 目录外。界面提示见[库规范](front-space-库.md)。

平常说的「关闭」指归档。远程归档受权限约束，权限不足可能拒绝操作。删除涉及订阅、成员和文件等多个步骤，不能承诺失败后全部回滚。失败时重新核对各项状态。

## 9. 运行位置

名册、Space、看板这些服务都是运行时里的全局插件，不放在 Electron 的界面层。原因：

- Space 在所属 Host 上管理成员和消息。远程成员的会话由对端服务执行，跨服务边界见[成员和审批](../架构优化/服务边界-V2-04-Space成员和审批.md)。
- 桌面端通过一组界面接口访问它们，见[接口与界面清单](front-space-V1-接口与界面清单.md)。只有桌面端有 Space 的入口。
- 会话侧插件能看到哪些全局服务由白名单决定：新的全局服务要加进 `core/runtime/src/harness/default-harness.ts` 的 `DEFAULT_HARNESS_SHARED_SERVICES`。

## 10. 实现入口

Space 服务在 `packages/space/space`（记录、成员、归档和删除、消息投递和结果通知），由 `core/runtime/src/startup/boot.ts` 在 `agent.runtime` 挂载后启动一次。「Space 插件」在 `packages/space/tool-space`。会话文件头的 `space` 字段在 `packages/session/session-journal`。

### 10.1 几条做法

**Space 会话只读（归档、被移除、已删除）。** 准入是 `space.service` 上的一个视图（`agent-service/src/admission.ts` 定义，错误码 `SPACE_ARCHIVED`、`SPACE_GONE`、`SPACE_NOT_MEMBER`），按 Space 当前记录判断，不看会话的归档标志。拦的入口：`submit`、`resume`、`wakeSession`、`submitTask`、`rewindAndSubmit`、`taskCommand`（快照和停止放行）；`wakePendingSessions` 遇到只读会话直接跳过，不报错。准入先于「会话被占住（hold）」的检查，所以用户看到的是写明原因的拒绝文字，而不是 `SESSION_BUSY`。Host 的 `AgentService`（`ManagedRuns`）在调用时才查 `space.service`（不能反向注入，会成环）。没有 Space 服务的 Host 放行。普通会话和没有 `space` 文件头的会话不受影响。

**工作树**。第 3 节的隔离依赖可选的 `WORKTREE_HOST_PORT_ID`。只查到测试注入，没找到生产 Host 注册，不能预设自动隔离。创建成功时上下文附工作树说明。移除成员或删除 Space 不清理该工作树，见[技术债](../../exec-plans/tech-debt-tracker.md)「Space 工作树」。

**模型选择。** 模型选择会将 `connectionId` 传给 `runs.configure`，保存和恢复见[Agent 与名册](agent-space-V1-02-Agent与名册.md)第 4 节。
