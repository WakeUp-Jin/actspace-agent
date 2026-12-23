# 子智能体运行规范

> 子智能体运行时的唯一现行规范。任务登记表、`task_*` 工具和通知的通用部分见[后台任务](agent-background-tasks.md)；界面见 [front-子Agent与后台任务规范](../frontend/front-子Agent与后台任务规范.md)；transcript 的格式与写入时机见[会话记录 Markdown](../agent-runtime/agent-session-transcript.md)。
>
> 模型可见文案由 `packages/subagent/subagent/src/messages.ts` 和 `texts.ts` 维护，工具定义见 `tools.ts`。运行边界见下文，包分工见 [子智能体包地图](../../../packages/subagent/README.md)。

## 定位

子智能体是主会话派出的、在自己子会话里工作的 Agent，`agent_id` 就是子会话 ID。它是主智能体的「临时上下文窗口」：做完就结束，不管理生命周期，需要时再开一个。所以默认同步（调用等结果）、不续派、可写；没有单独的 `explore` 工具，它是 `agent` 的只读预设。

控制权不转移：子智能体只交回一个结果（同步调用的返回，或后台的一条完成通知），怎么用、接着做什么由主智能体决定；子智能体失败或被停，主会话这一轮照常继续。它的对话不并入主会话。

运行模型参考 DeepSeek Harness（可写、预设与模型可选）。ActSpace 自己加的是「留痕」：子会话 transcript 的路径全程交给主智能体，并进入上下文的活跃 / 睡眠路径，主智能体需要时去读执行细节，不必只相信最后那段结论。

## 工具

主会话在 `plan` 和 `agent` 模式下有四个子智能体工具，`chat` 模式没有。工具由 Harness 插件 `actspace.subagent-tools`（包 `@actspace/tool-subagent`）注册，只做转发；调度在 Host 侧的 `SubagentManager`（插件 `actspace.subagent`，Host 端口 `actspace.host.subagents`）。四个工具都声明 `declared-safe`，同一步里的多个调用并行。

| 工具 | 作用 |
|---|---|
| `agent` | 创建子智能体。参数 `description`（1–60 字符的短标签，给列表和界面用）、`prompt`、`agent_preset`（`general` / `explore`，默认 `general`）、`background`（默认 `false`）、`model`、`reasoning_effort` |
| `agent_fork` | 创建继承当前会话上下文的子智能体，沿用父会话的工具与模型；参数同 `agent`，没有 `agent_preset` |
| `send_message` | 给运行中的子智能体补充信息，或子智能体给父会话发消息，见下 |
| `list_subagent_models` | 列出可用的模型与思考档位，以及当前的默认模型。单独做成工具、不写进 `agent` 的描述：模型列表一变描述就变，会破坏 prompt cache |

`send_message` 只有两个方向：

- 主会话 → 自己**运行中**的子智能体：写进子会话收件箱，下一步开头读到。子智能体走完最后一步之后、收尾之前到的消息会让它再跑一轮；再晚就按已结束处理，返回错误并提示开新的。发给外部子智能体、不认识的 ID、自己，都返回错误。
- 子智能体 → 父会话：写进父会话收件箱，父会话空闲则唤醒。发给兄弟返回 `SIBLING_MESSAGE_BLOCKED`。
- 消息在收件箱里是 `<agent_message from="<发送方 agent_id>" relation="parent | child">`，来源 `agent_message`。
- 描述里写明用法约束：只用来补充事实或纠正目标，不要用来催它停下或马上交结果；没有时间限制，信任它跑完。

没有 `wait_agent`、`list_agents`、`interrupt_agent`：要结果用同步调用；转后台的子智能体用 `task_list` / `task_output` / `task_stop` 管理（`taskId` 就是 `agent_id`，见[后台任务](agent-background-tasks.md)）。同步子智能体运行时父会话正在等它，不在任务清单里，也不能用 `task_stop` 停，只有用户能在界面停。

另有两个默认关闭的外部插件工具 `agent_codex`、`agent_claude_code`，见「外部子智能体」。

## 状态与事件

| 名词 | 取值 |
|---|---|
| 种类 `kind` | `local`（`agent` 创建）、`fork`（`agent_fork`）、`codex`、`claude-code`（外部） |
| 预设 `preset` | 只有 `local` 有：`general`、`explore` |
| 状态 | `running`、`closed`（已结束，不能再给它任务或消息） |
| 激活结果 `status` | `completed`、`interrupted`、`failed`、`max_steps`、`lost` |
| 交付 `delivery` | `returned`（同步调用带回结果）、`notified`（登记表发了完成通知）、`stopped`（`task_stop` 或用户停止，停止结果就是交付）、`lost`（没有人被告知：退出重启、编辑重发回退） |

主会话 Journal 里只有两类事件，所有状态（列表、并发计数、面板）都从它们折叠出来（`@actspace/shared/runtime-v2` 的 `foldSubagentTree`），不另存；内存里只有正在运行的子智能体。

- `subagent/spawned`：创建时一次，含 `agentId`、`callId`、`kind`、`preset`、`description`、`transcriptPath`、`createdAt`；本地与 fork 另有创建时固定的 `toolNames`，fork 另有 `inheritedThroughSeq`。
- `subagent/activation`：`op: "start"`（`activationId`、`trigger: "spawn"`、`callId`、`background`、`model`、`reasoningEffort`、`startedAt`）与 `op: "settle"`（`status`、`summary`、最多 8KB 的 `result`、`resultTruncated`、`delivery`、`endedAt`）。每个子智能体只有一次激活。

老会话的 `delegation/*`、旧格式 `background/task` `kind: "agent"`、`subagent_notification`、`trigger: "message"`、`delivery: "wait"` 的编解码器保留，只读显示，不转换；老会话里 `inactive` 的子智能体按已结束显示；老会话的统计继续读 `delegation/*`。

## 后台登记

后台子智能体（`background: true`，或同步等满 30 分钟后）登记进后台任务登记表（`BackgroundTaskRegistry`）：`kind: "agent"`，`taskId = agentId`，带 transcript 路径和种类标签；输出是 transcript 尾部，停止就是中断激活。登记在 `subagent/*` 开始事件写完之后。登记表统一负责完成通知、`task_*` 工具、重启后标 `lost`；子智能体管理器只负责跑子会话，不自己投递通知。同步调用不登记（父会话正在等它，结果由工具调用带回）。

## 子会话

子会话是普通的 v2 Session：`sessions/<agent_id>/journal.jsonl`，头部 `lineage` 为 `origin: "delegation"`、`parentSessionId`、`parentCallId`、`delegationDepth: 1`（fork 另有 `inheritedThroughSeq`），`createdWith.presetId` 是 `actspace.subagent.` 加 `general`、`explore` 或 `fork`。`local` 子会话不继承父会话的对话，开头只有任务消息。不能当作主会话通过恢复入口续跑，也不接受主会话的任务调度（AgentService 对子会话只读快照，不打开、不占写锁）；子会话由管理器自己按激活路径取运行租约和 Ledger 来跑。

运行租约取在调用方那次运行所用的 Harness 组合上。子智能体的 Agent Scope 从这份租约派生，只管注册可见性和资源归属，不是权限边界；工作区、权限模式、工具上限和取消都是显式传入的，见 [Agent Scope 模型](../agent-plugin-runtime/agent-spec-agent-scope-model.md)。

## 能力与权限

| 预设 | 工具 |
|---|---|
| `general` | 创建时继承父级模式允许且已注册的工具。按 [preset.ts](../../../packages/subagent/subagent/src/preset.ts) 排除再次委派、管理、`task_*` 和插件开发工具（包括 `plugin_edit_copy`），旧 `<prefix>__<tool>` 形式也按原名过滤，当前 `remote_hand` 在子会话中禁用。另加 `send_message`。可在权限范围内写文件和跑命令 |
| `explore` | `read_file`、`list_directory`、`grep`、`glob` 和父级可见的运行时只读工具，加 `send_message`。仍排除禁用工具和 `remote_hand` |
| `agent_fork` | 尽量沿用父会话工具清单，提前过滤 `remote_hand`。子智能体禁止执行的其他工具即使可见，执行时也会被拒绝 |

- 工具列表在创建时算好，记在 `subagent/spawned` 的 `toolNames` 里，之后不变（子会话的提示词前缀因此稳定）。发给模型的工具定义和执行时的放行检查用同一份：按名字调用列表外的工具会被 Tool Runtime 拒绝（`TOOL_SCOPE_DENIED`）。预设和调用参数只能收窄权限，不能扩大；两个预设写死在 `packages/subagent/subagent/src/preset.ts`，没有可注册的预设表。
- 深度固定 1：子会话里委派工具执行时被拦。每个主会话最多 10 个**正在运行**的子智能体（同步加后台、含外部），超出返回上限错误；Bash 与 PowerShell 后台命令共用另外 5 个名额，见[后台任务](agent-background-tasks.md)。
- 子智能体**不弹审批**：工具环境没有审批代理。需要审批的操作，`auto-review` 模式下先交给替我审批，没批或在其他模式下直接失败（`APPROVAL_REQUIRED`），结果文字说明「需要用户批准，子智能体无法请求」，让它报告给父会话。出沙箱请求（`require_escalated`）在非 `full-access` 下也是一次审批，同样失败。
- 权限模式每次激活从父会话读取，并在子会话写一条 `permission/mode-set`，回放时能看出它在什么模式下跑。会话授权只读父会话的（工具环境的 `sessionGrantOwner` 指向父会话主智能体），不能新增；沙箱照常。
- 内置子会话里的 Bash 和 PowerShell 只能前台执行，默认最多 10 分钟，超时分别返回 `BASH_TIMEOUT` 和 `PWSH_TIMEOUT`。
- Plan 下创建的 `general` 受父级模式和预设共同限制。Plan 按工具声明筛选，仍可包含 `todo_write` 等有状态操作。

## 模型

[子智能体管理器](../../../packages/subagent/subagent/src/manager.ts)选取模型时按以下顺序处理。

1. 调用方实际传入的 `model` 必须在可用列表里，否则返回 `UNKNOWN_MODEL`。
2. 普通委派可取已配置且仍可用的 `subagentDefaultModel`。`agent_fork` 跳过此项。
3. 跟随父会话当前模型及思考设置。

[工具入口](../../../packages/subagent/subagent/src/tools.ts)的 `agent` 和 `agent_fork` 虽声明 `model`，当前未传给 `spawn` 或 `spawnFork`，因此从这两个入口实际走后两项。差异已记入[技术债](../../exec-plans/tech-debt-tracker.md)。

两种工具都传递 `reasoning_effort`。指定的档位不受已知模型支持时返回 `UNKNOWN_EFFORT`。未指定时，显式模型或子智能体默认模型使用自己的默认档位，跟随父会话时沿用父级设置。

可用模型由 Host 端口 `actspace.host.models` 提供（`listUsableModels()`、`subagentDefaultModel()`）：Desktop 取设置里可用的聊天模型，CLI 只有当前模型。外部子智能体的模型不在这里列。

模型用途中的子智能体默认设置可选「跟随主智能体」。当前绑定和存储结构见[模型管理](../model-context/agent-multi-provider-llm.md)，没有独立的探索模型用途。

## 留痕与通知

- **transcript**：就是子会话自己的 `sessions/<agent_id>/transcript.md`，不另写一份；启动时先写出头部和任务消息，此后每走完一步重写。路径在四处交给主智能体：同步结果、后台启动返回、`task_list`（后台子智能体）、完成通知。读取免审批。
- **活跃路径**：`agent` / `agent_fork` 的工具结果带 `actspace.context.trace`，上下文引擎登记成活跃路径，之后照常按「一个压缩周期内没读过就转入睡眠」处理。登记要求文件存在，所以 transcript 必须在工具返回之前写出。
- **结果**：同步调用的结果和通知里的结论最多 8KB（UTF-8），截断时注明全文在 transcript。
- **完成通知**：后台子智能体结束时，由登记表给主会话收件箱放 `<task_notification>`（`<kind>agent</kind>`，来源 `task_notification`，通知类型 `subagent`），带状态、一句 summary、`<description>`、`<transcript>` 路径和原文不转义的 `<closing_message>`；主会话空闲则唤醒。版式在 `packages/background-tasks/background-tasks/src/notification.ts`。子智能体最后一个动作是给父会话发消息时，`<closing_message>` 换成一句 `<note>`，说明结论已在那条消息里。`task_stop` 与用户停止不发完成通知。
- **运行中清单**：运行中的后台子智能体和后台命令 一起列在 [`context-background-tasks`](../../../packages/context/context-background-tasks) 每轮写的清单里（带 transcript 路径），压缩或重启后模型仍知道谁在跑；同步子智能体不进清单，fork 不带这段。
- **任务说明**：任务消息末尾追加固定说明：最终回复只写结论和关键证据，不能向用户提问或请求审批，并行的写任务各改各的文件（`explore` 没有最后一句）。`local` 子智能体不注册主会话专属的提示词扩展。

## Fork

`agent_fork` 复用侧边对话的复制机制，让子智能体从父模型当时看到的上下文开始：

1. **边界**：在包含这次调用的那一轮里，取调用所在步骤之前最后一个 `step/end`；调用在本轮第一步时，取这一步 `step/start` 的前一个事件。边界内每个工具调用都有结果，能拼成合法上下文。DeepSeek Harness 切在最后一个 `turn/end`，ActSpace 多带上本轮已完成的步骤。
2. **复制**：父会话 `[0..边界]` 的事件原样复制进子会话，seq 不变，头部写 `inheritedThroughSeq`。上下文引擎状态是事件溯源的，压缩摘要、活跃 / 睡眠路径随之继承。
3. **补齐**：若父请求在边界后才写入已复制输入的 Skill 正文，先按用户消息序号从父 Journal 补齐这些正文。子会话不按父会话的选择重新读文件。轮中压缩后临时重挂的输入和正文保留到子会话首轮结束。随后在子会话追加 `turn/end`（`reason: "forked"`），丢掉复制来的父会话待读通知，再开始子智能体自己的第一轮；它留在被切那一轮的 Agent 模式里。
4. **保留可复用前缀**。沿用父会话的主提示词来源，尽量复用工具清单和选模，并共享父会话的脚本临时目录。工具过滤和执行限制见上文「能力与权限」。

第一次请求因此能命中父会话的 prompt cache：`scripts/test/host-subagent-fork-cache-process.test.mjs` 用录制型 fake LLM 逐项比对系统提示词、工具定义、模型和边界之前的消息。其余同 `local`：深度 1、并发计数、通知；transcript 跳过继承段，头部指回父会话。

## 外部子智能体

`@actspace/subagent-codex`（`agent_codex`）、`@actspace/subagent-claude-code`（`agent_claude_code`）是两个**默认关闭**的会话插件，在 扩展 › 插件 里开启（标题分别是「Codex 子智能体」「Claude Code」），页面上只有开关。工具只在 `agent` 模式出现，参数 `description`、`prompt`、`background`。设计见[外部引擎 Agent](../多智能体协作/agent-space-外部引擎Agent.md)，它是和名册里「Claude Code」「Codex」两个固定 Agent 共用的同一套驱动（`@actspace/engine-driver`）和运行器（`@actspace/engine-runner`）。

- **用本机的 CLI**，不打包可执行文件，不加 npm 依赖。命令查找、逐个试 `--version`、缓存都在驱动里（`detectEngine`）；找不到就不注册工具，插件页显示原因。桌面端已启用的插件监听对应引擎的本机路径配置。选择文件或恢复自动查找后重新检测，按结果注册或移除工具，插件卸载时停止监听。
- **一次调用就是一轮**，不续聊，结束后状态 `closed`；`send_message` 给它返回错误。
- **开子会话。** 管理器的 `role: "engine"` 开一条子会话，运行器按同一份记录写法写进去（一步写一步，工具显示成一行，输出截断到 2000 字并带记录文件路径和调用编号），再按 ChildLoop 的四个方法（跑一轮、中止、等空闲、停下）包给管理器；外部会话编号和记录路径写在子会话 `request/header` 的 `engine` 字段里。「子 Agent」面板像本地子智能体一样读这条子会话（消息、工具行、用量、轨迹切换），子智能体列表也读它的模型、token 和动态；改造前派出的旧外部子智能体没有子会话记录，结束后直接显示最终回复。
- **权限跟所在会话**，审批走 ActSpace：每一轮按会话当前的权限模式翻译成引擎自己的档，审批卡出现在派任务的**主会话**里（子会话没有审批界面），「替我审批」先交自动审批；只给同意一次和拒绝。旧的单独设置（Codex 的 `sandbox`、`approvalPolicy`，Claude Code 的 `permissionMode`）和 `settings.tools.externalSubagents` 已删除，settings.json 里残留的旧字段落盘时被丢掉。
- **模型**用名册里同一个 Agent（`agt_claude-code`、`agt_codex`）的 `engineModel`，工具没有 `model` 参数。
- **不跑用户的钩子**：启动参数里关掉，不改用户的钩子文件；用户自己的 `CLAUDE.md`、`AGENTS.md`、全局设置照常加载。
- **记录文件**：返回引擎自己的会话 JSONL 路径。只有这一个文件按精确路径免审批读取（不是整个目录），登记表在内存里，应用重启后要等这条会话再跑一轮才重新登记；读文件工具按行截断，单行很长的 JSONL 读起来不如 `transcript.md` 顺。
- 与本地子智能体共用并发上限、事件、后台登记、通知和 `task_*`；应用退出时先 `interrupt`，2 秒后 `close`，重开后补 `lost`。

| | Codex | Claude Code |
|---|---|---|
| 启动 | `codex app-server -c features.hooks=false`，stdio 上的 JSON-RPC：`thread/start` 或 `thread/resume` → `turn/start` | `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --settings '{"disableAllHooks":true}'`，输入走 stdin 的 `user` 消息 |
| 记录路径 | `thread/start` 返回的 `thread.path` | `~/.claude/projects/<编码后的 cwd>/<会话编号>.jsonl` |
| 审批 | 服务端发来的审批请求交运行器；`actspace` 单独一条命令自动同意，其他请求（向用户提问等）一律拒绝 | `--permission-prompt-tool stdio`，`can_use_tool` 交运行器；完全权限用 `--dangerously-skip-permissions` |
| 停止 | `turn/interrupt`，2 秒没结束就关进程 | `control_request` 的 `interrupt`，2 秒没结束就关进程 |

CLI 启动失败（没装、没登录、进程退出、启动超时）直接返回工具错误，不登记子智能体；运行中失败（进程退出、流里报错）是 `failed`，summary 带 CLI 的错误首行。

## 生命周期

- 创建：检查不过（调用方不是主会话、模型或档位不可用、到了并发上限、fork 找不到边界）或子会话建不起来，直接返回工具错误，不写 `subagent/*` 事件。
- 同步等待最多 30 分钟，之后转后台继续跑（登记进后台任务登记表）；后台激活没有时长上限（可 `task_stop`）；单次激活最多 1000 步。
- 收尾：子会话的循环停稳后，主会话写 `settle` 并落盘，transcript 头部更新为终态，然后才交付（同步调用返回，或登记表发通知）。同步调用返回时，子会话、Scope 和运行租约都已释放。
- 停止：`task_stop`（后台）或用户在「子 Agent」面板停止。后台的都走登记表：`task_stop` 不发通知，用户停止则模型下一步被告知是用户停的（不唤醒）；同步的由面板直接中断，父会话那次调用返回被用户停止的结果。
- 用户停止主会话这一轮：同步等待中的子智能体一起中断，后台的不受影响。
- 编辑重发回退：主会话的子智能体全部停掉，已登记的走登记表 `stop(…, "rewind")`，不通知，`delivery: "lost"`。
- 退出：先关登记表（停掉后台任务，不写结果），再关管理器；退出造成的结束不写事件。重启打开会话时，登记表对账：后台子智能体标 `lost` 并通知主会话（不唤醒）；管理器的 `recoverLost` 只给子智能体树补写 `lost`。`lost` 的子智能体不能继续，要继续就开新的。
- 子会话不向界面发 `session/event`，右侧「子 Agent」面板从父会话 Journal 与子会话投影读取。

## 界面

对话卡片、右侧「子 Agent」面板和「后台任务」面板见 [front-子Agent与后台任务规范](../frontend/front-子Agent与后台任务规范.md)；「子智能体默认模型」见 [front-设置页规范](../frontend/front-设置页规范.md)的「模型 › 用途」与「子 Agent」。两个外部插件在插件页只有开关。

## 排除的方案

- **保留 `explore` 工具，或增加 `plan` 预设**。现有工具和预设已能表达委派范围。`plan` 下创建的 `general` 还受模式筛选，可见工具可能包括 `todo_write`，不能据此推断所有操作都只读。
- **续派、`wait_agent`、`list_agents`、`interrupt_agent`、`task_wait`**：子智能体是临时上下文窗口，不管生命周期。
- **另写一份留痕文件**：transcript 就是留痕。
- **结构化输出、ACP**：没有调用方。
- **嵌套委派**：深度固定 1。
- **把控制权交给子智能体（handoff）、常驻的自主 Agent、Workflow / DAG 编排**：子智能体只是一次有终点的委派。
- **fork 时把委派工具从工具列表里删掉**：工具列表一变就用不上父会话的缓存。
- **把「后台任务」和「子 Agent」两个面板合并**：子 Agent 面板要看轨迹，和 Bash 输出差别大。

## 已知边界

- 真实模型下 fork 的缓存命中、Electron 里的完整流程（含外部子智能体免审批读取、插件形式的审批卡出现在主会话）尚未实机验收。
- Claude Code 对很长的目录名会截断加哈希，路径编码没有照做，路径可能对不上。
- Host 被强杀时外部 CLI 子进程可能残留，下次启动只补 `lost`，不清理进程。
- 本机先被找到的 `codex` 若是损坏的安装，驱动会按 PATH 顺序逐个试 `--version`，改用第一个能跑的。
