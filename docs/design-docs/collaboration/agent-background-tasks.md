# 后台任务与任务工具

> [登记表类型](../../../packages/background-tasks/background-tasks/src/types.ts)包括 Bash（`bash`）、PowerShell（`pwsh`）和后台子智能体（`agent`）。命令工具按执行端平台选择。[子智能体运行规范](agent-subagent-runtime.md)另述子智能体管理器和事件。

## 要解决什么

1. 命令太久会转后台，但完成通知不能只躺在收件箱里等用户下次开口：Agent 要被叫醒。
2. Agent 需要统一的方式查看、停止后台命令和后台子智能体，并且在上下文压缩或隔了很久之后仍知道哪些在跑。
3. 日志要留得住：后台日志随会话保留（不放临时目录，应用退出不删），路径交给模型并登记进活跃路径（留痕）。

## 结构

```text
Harness 侧                                   Host 侧
┌─────────────────────────────┐          ┌──────────────────────────────────┐
│ shell-tools: bash           │─register▶│ BackgroundTaskRegistry            │
│ PowerShell: pwsh            │─register▶│                                   │
│ subagent: 后台子智能体      │─register▶│                                   │
│ background-tasks: task_*    │─query───▶│  list / output / stop             │
│ context-background-tasks    │─list────▶│  通知去重 → 主 Agent 收件箱       │
└─────────────────────────────┘          │  journal: background/task 事件    │
                                         │  唤醒 → AgentService.wake()       │
                                         └──────────────────────────────────┘
```

- `BackgroundTaskRegistry`（`@actspace/background-tasks`）纯逻辑，每个会话一份视图；任务类型见页首定义。任务来源（`BackgroundTaskSource`）自带 `done`、`output`、`stop`；子智能体来源还带 transcript 路径和种类标签。登记表统一负责完成通知、重启后标 `lost`、`task_*`；各来源只管自己怎么跑。所有查询带调用方 `sessionId`，跨会话返回 `TASK_NOT_FOUND`。作为 Host 端口 `actspace.host.background-tasks` 提供。
- `background/task` 事件有 `start`、`settle`、`prune` 三种 `op`。`settle` 的 `delivery` 记录结果怎么交给模型（`notified`、`stopped`、`lost`；`wait` 只在老会话里读到）。老会话里不带 transcript 路径的旧格式 `kind: "agent"` 记录只读，不参与对账，老会话的后台子智能体由 `delegation/*` 显示。
- 重启：会话打开时对账，有 `start` 没有 `settle` 的任务（含带 `transcriptPath` 的 `kind: "agent"`）补写 `lost` 并提醒模型（不唤醒）；子智能体的通知是 `Subagent <id> (<description>) was interrupted because the app exited. Its transcript shows how far it got; start a new subagent if the work still needs doing.`；子智能体管理器的 `recoverLost` 只给子智能体树补写 `lost`，不再通知。
- 每个会话的 Bash 和 PowerShell 后台命令共享 5 个名额。子智能体独立计数，同步加后台共 10 个。子智能体中的命令只能前台执行。

## 日志（留痕）

| 项 | 规则 |
|---|---|
| 位置 | `sessions/<sessionId>/bash-log/bash_<uuid>.log` 或 `sessions/<sessionId>/pwsh-log/pwsh_<uuid>.log`。子智能体使用子会话目录 |
| 写入 | 由执行端追加 stdout 与 stderr。每份输出上限为 `5 × 1024 × 1024` 个字符，超限终止进程 |
| 读取 | `isBashLogReadPath` 同时识别这两类日志。免读操作范围审批仅限匹配的文件，不覆盖日志目录 |
| 前台命令 | 通常在结束后清理日志，已留存的输出超过 8,000 字符时可保存为会话产物。取消、启动失败或超限时不保证取得完整输出 |
| 转后台 | 日志保留，跟会话走，应用退出也不删；退出时进程被杀，重开后任务 `lost`，日志仍可读 |
| 单会话上限 | `bash-log/` 和 `pwsh-log/` 各自按 50 MiB 检查，优先清理修改时间最早的非活动日志，跳过运行中的命令。`background/task` 的 `prune` 标记已清理日志 |

命令的 `TMPDIR` 指向 `<主目录>/tmp/scripts/<sessionId>/`，`agent_fork` 委派与父会话共用。Harness 卸载保留目录，7 天未动或对应会话已删除时定期清理。详见[脚本执行](../tool-system/agent-script-execution.md)。

两种后台命令的工具结果都用 `actspace.context.trace` 指向日志，供上下文维护活跃路径。长输出保留规则见[工具输出与引用](../tool-system/agent-tool-output-references.md)。

## 工具

`packages/background-tasks/tool-background-tasks` 在 Plan 和 Agent 模式提供以下工具。命令 ID 以 `bash_` 或 `pwsh_` 开头，子智能体任务 ID 使用 `agent_id`。操作只针对当前会话。

| 工具 | 作用 |
|---|---|
| `task_list` | 列出本会话的命令和后台子智能体。默认只列运行中的任务，子智能体附 transcript 路径 |
| `task_output` | 命令默认读取末尾 32 KiB，可用 `since`（非负字节偏移）增量读取，按 UTF-8 边界调整。用 `log_size`、`next_offset` 续读。子智能体返回 transcript 尾部 |
| `task_stop` | 停止命令或终止子智能体，已结束的返回当前状态。停止后的通知规则见下节 |

没有 `task_wait`：要结果就同步调用，或等完成通知。工具描述强调：完成会自动通知，不要靠 sleep 或反复 `task_output` 轮询。

## 通知与唤醒

- `<task_notification>` 的 `<kind>` 为 `bash`、`pwsh` 或 `agent`。命令完成时，通知还通过 `<output_path>` 提供日志路径。
- Bash 和 PowerShell 都支持 `notifyOnOutput`。以 Bash 为例，匹配正则由模型给出，匹配在单独的线程里做，不占主线程：`(a+)+$` 这类写法对一行输出可以算上几秒甚至算不完，放在主线程里整个进程都会停住。一批输出行 5 秒内没有匹配完，就结束这个线程、停掉这条订阅，并发一条 `<status>` 为 `subscription_stopped` 的通知唤醒模型（它可能正等着匹配）。命令本身继续运行，输出仍然写进日志。命令结束时还没来得及匹配的行不再匹配，结束通知里带着输出尾部。
- `task_stop` 停掉的任务不再发通知，已入收件箱但未读的通知会被丢弃。`task_output` 只读，不改通知状态。编辑重发回退用 `stop(…, "rewind")`，不通知。
- 用户在界面停止（`stopByUser`）时，模型在下一步收到「用户停了它」的通知。该通知不会单独唤醒会话，重启、重建索引和上一轮结束时都遵守这一点。旧日志只有 `task_notification` 和 `stopped` 时也等到下一步。任务自行中断且需要通知时，登记表为 `stopped` 加 `wakeOnStop: true`，按普通终态通知处理。
- 唤醒：回合内收件箱有待读通知时不结束回合（仍受 `maxSteps` 约束）；回合被中断或失败时通知留到下次 Run；会话空闲时 Host 提交一个 `{ kind: "background-wake" }` 任务开新一轮（不写 `user/message`，第一步什么都没领到就直接结束、不调模型）。暂停中的会话不唤醒。
- 用户停止主会话不停止后台任务；Host 关闭时先关登记表，停止全部后台任务且不写结果（`host-shutdown`），重启后标 `lost`；之后才关子智能体管理器。关闭前一刻已经结束、通知和收尾记录还在写的任务，登记表等它写完才返回：Host 随后就关会话，只写了通知、没写收尾记录的任务重启后会再被标一次 `lost`。

## 上下文清单

`packages/context/context-background-tasks` 只对主 Agent 生效：每轮开始写一次「仍在运行的后台任务」清单（写绝对开始时间）；曾有过清单、现在全部结束则写 `No background tasks are running.`；从未有过则不写。清单列 Bash、PowerShell 与运行中的后台子智能体（带种类标签和 transcript 路径）；同步子智能体父会话正在等它，不进清单。

## 界面

- Bash 和 PowerShell 共用命令卡片，后台状态以 `background/task` 的 `settle` 为准。
- 命令通知在聊天里是一行细分隔行，可展开看通知原文：空闲唤醒的那一轮以它开头；运行中读到的留在这一轮里读到的位置，不另开一轮（领取事件只在开轮时写 `opensTurn: true`）。后台子智能体的完成通知（通知类型 `subagent`）不显示，结果看派发卡片；子智能体来信是来信卡片，见 [front-子Agent与后台任务规范 §2.1](../frontend/front-子Agent与后台任务规范.md#21-主会话里的子智能体)。
- 右侧「后台任务」面板显示后台命令。后台子智能体在「子 Agent」面板查看，已登记任务通过 `stopByUser` 停止。

## 排除的方案

- 只靠通知、不给模型工具：用户确认要 list / output / stop。不做 `wait`，要结果就同步调用。
- 在代码里禁止 `task_output` 读子智能体：太严，描述约束就够。
- 用 synthetic user 消息直接作为唤醒 Run 的输入：会进聊天记录且与「任务通知不进聊天」的投影冲突。
- 每一步更新任务清单：与工具结果、完成通知重复，增加上下文开销。
