# 包 A：Space 主线 A1–A12

## 前提

- 包 0 已完成，开发版 Electron 在隔离目录运行（CDP 9230），真实 DeepSeek 可用，默认权限模式为需审批的「默认」。
- 先读 `tmp/acceptance/research/r1-space-main.md`：§0 通用（磁盘路径、工具参数）、各项同编号小节（选择器、文案、磁盘对照）。选择器、文案都以它为准，这里不重复。
- 磁盘根是 `$ACC/home`（r1 里的 `~/.actspace-dev` 都换成它）。
- 提示词里点名工具和参数，DeepSeek 偶尔漏调：漏调就换更明确的说法再试一次，仍不调记失败。

示例提示词（对协调 Agent）：
- 加成员：「用 add_member 加一个叫 小搜 的局部成员，说明是查资料的。」
- 派活：「用 assign_task 派给 小搜：标题『列出工作目录的文件』，详情『用 ls 看一下，回报文件名』。」
- 信：「用 message_agents 发给 小搜：『做完告诉我』。」
- 看板：「用 board_update 发一条通知：『今天先别动 src 目录』。」
- 对成员：「用 message_agents 发给 小写：『把你的结论发给 小搜』」（成员名按实际）。

## 清单

| 编号 | 操作 | 预期 | 证据（截图/磁盘文件/日志） | 已知遗留 |
|---|---|---|---|---|
| A1 | 点左栏「新建 Space」（再试分区「+」）：填名字、说明；工作目录用 WorkDirPicker，分别试「最近使用」「使用已有文件夹…」「新建文件夹」；勾选两个名册成员；建好。顺带核对 4785e083（选择器）与 86a3e232（设置页面包屑返回） | toast「建好了」；落在「协调 Agent」标签；`space.json` members=2，工作目录是所选路径；新建的文件夹真实存在 | 截图、space.json | 两个新建入口并存是用户定的 |
| A2 | 让协调 Agent 派活给成员。用 MutationObserver 监听 `document.body` 里的 `div.space-star`；记录星点 y 与目标标签 `space-tab-bump`。对话：派活卡、带头像的信、结果通知卡「做完一轮」 | 看板出现 T1（`board.jsonl` task-added）；对话有信（`messages.jsonl` kind=agent）；星点落在标签栏内；成员标签「有结果」蓝点，切过去消失（`viewed.json`）；协调对话收到结果通知；用户直接对成员说话的那轮不通知协调 | 截图、MutationObserver 记录、三个 jsonl | 初次派活星点 12-04 没覆盖到，用后续发信补；窗口失焦星点不飞 |
| A3 | 三小项：(1) A 给 B 发信（B 在忙）；(2) B 空闲时再发；(3) 对 B 点停止，再让 A 发信 | 信不进协调对话，只在收发双方标签和右栏动态；忙时 B 的 journal 有 `agent/inbox/spliced`，同一轮下一步 context 含 `<agent_message from=…>`，不新开 Run；空闲被叫醒新开一轮；已停下的 B 仍被叫醒（连续两次没跑完才不叫醒） | journal 片段、截图 | 「你停下了这一轮」界面没做；信正文只有 80 字预览 |
| A4 | 让协调同一轮用 message_agents 发给两个成员；再让两成员同时互发；总共 ≥6 条 | `messages.jsonl` 的 kind=agent 条数 = 发出条数；各收件会话 journal 里 `agent_message` 次数对得上；无重复无丢失 | 计数命令（`jq`/`grep -c`）输出 | |
| A5 | Worker 试 assign_task（应没有此工具）、改别人的任务、改 title/assignee、撤回他人通知；再 post_notice；观察空闲成员；让成员下一轮开始 | 各拒绝文案同 r1 A5；通知不叫醒空闲成员（请求数不增）；下次开始前该成员 `request/context` 出现 `space-board`；界面看板只读 | 工具结果、request/context 片段 | |
| A6 | 协调 add_member 建局部成员；成员标签「+ 留下」及协调 suggest_keep 的「留下」卡；留下后看名册；另建 Space 试加局部成员、新建会话选择器、`window.actspace` 的 sessions.create 带局部 agentId | 局部标签有「只在这个 Space」；留下后 agent.json scope 变 global、有长出动画；局部不能进别的 Space、不能单聊（文案同 r1 A6） | 截图、agent.json、拒绝文案 | 归档后不能变全局 |
| A7 | 让成员跑需批准的命令（如 `ls`、写文件）；两个成员同时等批准；查托盘、「N 等你决定」计数、左栏徽标；批准一个、拒绝一个 | 托盘「想运行一条命令」，上一个/下一个；计数不含当前成员；批准后继续、拒绝后收到拒绝；徽标同步 | 截图 | 审批数量无专门事件，靠重读 |
| A8 | 有成员在跑时归档：看确认框列出的运行中 Agent；归档后用 `window.actspace.tasks.submit` 给成员发消息；取回；再建一个带局部 Agent 和库文件的 Space 做删除 | 归档后输入框消失、横幅「已归档」、发消息被拒且中文原因含「已归档」；取回后能回复；删除框列局部 Agent 与库文件数，删后 `spaces/<id>/` 消失 | 截图、拒绝文案 | 删除只归档会话、会话文件保留 |
| A9 | Space 设置页逐项改（名字、说明、工作目录、协调模型、订阅页入口、成员、归档删除）；切到某成员标签 → 左下全局设置 → 返回应用；再点设置页面包屑返回 | 失焦自动保存；返回后回到原 Space 与原标签（d19ff9da 复验）；面包屑返回到 Space | 截图 | 归档的 Space 进不了设置 |
| A10 | 右栏四标签：动态（成员标签默认只看自己，筛选头像）、成员（分组）、库、看板（任务/通知分开，通知最近 3 条）；「新建右侧面板对象」逐个开：文件、Review、上下文、子 Agent，分别在协调和成员标签下 | 内容跟着当前标签的会话走；每个面板能打开且无报错 | 每个面板截图 | 非「上下文」面板 12-04 没验过 |
| A11 | 空闲时重启 Electron（00-setup S5 的重启法）；另在成员运行中再重启一次。重启前后各存一份 board.jsonl、messages.jsonl、各 journal 行数 | Space、成员、看板、信、有结果点都在；运行被打断的轮次不自动重跑，协调收到「被打断」通知；未处理来信被叫醒；进行中任务保持 in-progress | 重启前后对比 | 恢复检查点见 r7 §4 |
| A12 | 让成员用 `agent` 工具起同步子智能体，再起 `background:true` 的后台子智能体，并用 bash 后台任务；看右栏「子 Agent」与后台任务 | 子智能体轨迹在「子 Agent」面板；后台任务可见；子智能体里没有 Space 工具；成员结果通知仍正常 | 截图、journal | 无前人实机记录，属全新覆盖 |

## 报告要求

写 `tmp/acceptance/reports/a-space.md`：每项 A1–A12（A3 分三小项）记通过/失败/已知/未覆盖；失败写复现步骤、证据（截图放 `tmp/acceptance/shots/a/`、磁盘文件、日志）、怀疑的代码位置；单独一节「UI 待用户审」放纯样式问题。不改源码，不提交。
