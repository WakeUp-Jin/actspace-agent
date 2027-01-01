# 侧边对话（Side Chat）设计

## 为什么做

用户探索项目时习惯开多个窗口：一个主会话做组织，旁边再开几个对话追问细节。右侧栏里直接开「侧边对话」更方便——它知道主会话已经聊过什么，但之后各聊各的，不打断主会话。

## 是什么

从当前主会话分出一个新会话，显示在右侧面板的 tab 里，可以同时开多个。

| 规则 | 结论 |
|---|---|
| 继承什么 | 主会话 Journal 的前缀整段复制（`SessionStore.fork`）。截到**上一轮结束**：主会话正在跑时，进行中的那一轮不带入 |
| 之后的关系 | 互不影响。不回流，不做 `send_message`，主会话的新内容也不同步过来 |
| 保存 | 长期保存，就是一个普通会话；关 tab 只是收起，可以在 `+` 菜单里重新打开 |
| 默认模式 | 分叉快照有工作区且当前模式不是 Chat 时切到 Plan，可退出 Plan 回到 Agent。其余保留原模式 |
| 模型 | 默认取主会话当前选中的模型，侧边对话里可以单独切换 |
| 显示 | 面板从空白开始，不重放主会话消息；消息流开头一条居中细分隔线「继承主会话 N 轮」（运行中分叉时加「，不含进行中的第 N+1 轮」），随消息滚走，没有按钮 |
| 入口 | 右栏启动列表的「侧边对话」、`+` 菜单的「新建侧边对话」；主输入框 `/side [问题]` |
| 左侧会话栏 | 不单独列出侧边对话，只在主会话行显示数量 |
| 不做 | 从某条历史消息分出、侧边对话里再分出、回流主会话、远端 Host |

## 模块边界

renderer 的右栏 tab（`SideChatView`）经 IPC `sessions.openSideChat`、`sessions.listSideChats` 调用，主进程只转发给本机服务的同名方法。`AgentApplication.openSideChat` 算分叉点，调用 `SessionStore.fork`（origin 为 `side-chat`），再按分叉快照决定是否切到 Plan。用量目录用 `side_chat_parent_id` 记父会话。

- **侧边会话的标记放在 header 的 `lineage.origin`**。lineage 本来就是「这个会话怎么来的」，并且会一路透传到会话列表，侧栏过滤、按父会话查找都不用再读事件。代价是不认识这个值的版本读到 `"side-chat"` 会判定 header 无效（见风险）。
- **插件 `@actspace/side-chat` 负责侧边对话自己的规则**：
  - `resolveSideChatBoundary(events)`：找到最后一个已平衡的 `turn/end`，返回分叉序号、继承轮数、是否排除了进行中的轮次。
  - 边界提示词：监听 `session/created`（新建和恢复都会触发），会话 `lineage.origin === "side-chat"` 时经 `actspace.host.prompt` 的 `extensions.registerMainSession` 注入 system section；`session/disposed` 时移除。提示词不写进 Journal，不会显示成用户消息。
- **分叉流程放在 `AgentApplication`**，与 `forkMainSession` 并列，复用同一套 store / controller / runs；边界算法从插件包按库函数导入。
- **模式与权限分开**。Plan 通过 [Agent 模式策略](../../../packages/core/agent/src/agent-mode-policy.ts)筛选工具声明。实际集合还受插件和工具开关限制。`explore` 是 `agent` 的只读子智能体预设，见[子智能体规范](agent-subagent-runtime.md)。切换 Plan 不会授予额外文件权限。
- **模型不进 Journal**：模型选择本来就是每次提交时随请求发送。侧边对话在 renderer 里保存自己的选择，打开时用主会话当前的模型初始化。

## 被排除的方案

- **插件事件标记侧边会话**（child Journal 里写 `plugin/actspace.side-chat/opened`）：列表和侧栏过滤要读每个会话的事件，或者在 usage 目录里额外解析事件，成本更高。
- **新增「只读」权限级别**会涉及工具权限引擎和 Composer 的权限控件，所以沿用模式和工具声明筛选。Plan 仍可使用 `todo_write` 等工具。
- **往子会话 Journal 里追加一条隐藏的用户消息作为边界提示**（Codex 的做法）：会出现在转录里，需要额外的隐藏规则。
- **把整个 `ConversationView` 挂两份**：它绑定了当前会话的分页、导航、批注、轨迹等，改为用 `TurnView` + `Composer` 拼一个精简的 `SideChatView`。

## 风险

- 不认识 `origin: "side-chat"` 的版本（包括别的分支上的开发版）读到这种 header 会报无效 header。只有这类会话在那个版本里读不了，不影响其他会话。
- 主会话正在写入时读取 Journal，尾部可能是半行；分叉只用到更早的已平衡位置，读到 `repair-required` 时报错，让用户稍后重试。
