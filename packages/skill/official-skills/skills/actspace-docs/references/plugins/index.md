# 内置插件一览

什么时候读：想知道有哪些内置插件、哪个负责什么、改它何时生效时。每个条目一页，条目 id 就是 `patch.yml` 里 `target` 写的名字。

<!-- 由 scripts/generate-actspace-docs.mjs 生成，勿手改；改源码或清单后运行 `pnpm generate:actspace-docs`。 -->

- 内核：Agent 循环、上下文、审批这类，替换后要等没有对话在运行时才换上。
- 工具：只注册工具的插件，替换后下一步就生效，除非它提供了别的插件依赖的服务。
- Host：跑在 Host 进程里的插件，改动要重启应用。

## 内核

| 条目 id | 名称 | 做什么 | 提供的服务 | 改动生效 |
| --- | --- | --- | --- | --- |
| [`session-checkpoint-policy`](session-checkpoint-policy.md) | 检查点 | 决定什么时候给会话存检查点 | `session.checkpoint` | 空闲后生效 |
| [`llm-service`](llm-service.md) | 模型服务 | 连接模型提供商并转发请求 | `llm.service`、`llm.routes` | 空闲后生效 |
| [`todo-projection`](todo-projection.md) | 待办视图 | 把 Agent 的待办整理给界面显示 |  | 空闲后生效 |
| [`context-texts`](context-texts.md) | 文本登记表 | 管理发给模型的文本条目，每套 harness 一份 | `context.texts` | 空闲后生效 |
| [`side-chat`](side-chat.md) | 侧边对话 | 不打断主对话，在旁边提问 | `side-chat` | 空闲后生效 |
| [`harness-engineer-prompt`](harness-engineer-prompt.md) | 工程师提示词 | 只给 Harness 工程师的会话加系统提示词 | `harness-engineer-prompt` | 空闲后生效 |
| [`auto-review`](auto-review.md) | 自动审批 | 用模型判断低风险操作能否直接放行 | `approval.auto-review` | 空闲后生效 |
| [`tools-approval`](tools-approval.md) | 审批 | 危险操作前先征求你的同意 | `tools.approval` | 空闲后生效 |
| [`sandbox`](sandbox.md) | 沙箱 | 限制命令能访问的文件和网络 | `sandbox` | 空闲后生效 |
| [`sandbox-nono`](sandbox-nono.md) | 沙箱：nono | 跨平台的沙箱实现 |  | 空闲后生效 |
| [`sandbox-seatbelt`](sandbox-seatbelt.md) | 沙箱：Seatbelt | macOS 上的沙箱实现 |  | 空闲后生效 |
| [`sandbox-windows`](sandbox-windows.md) | Windows 沙箱 | 在支持进程隔离的 Windows 主机上运行命令 |  | 空闲后生效 |
| [`sandbox-appcontainer`](sandbox-appcontainer.md) | AppContainer | 在 Windows 上使用 AppContainer 隔离本地命令 |  | 空闲后生效 |
| [`tools-runtime`](tools-runtime.md) | 工具运行时 | 注册工具、执行并记录结果 | `tools.runtime`、`tools.runtime.types`、`actspace.host-writable-roots` | 空闲后生效 |
| [`context-files`](context-files.md) | 上下文文件 | 加载插件包里的上下文文件 |  | 空闲后生效 |
| [`context-engine`](context-engine.md) | 上下文引擎 | 组装每一轮发给模型的上下文 | `context.engine` | 空闲后生效 |
| [`prompt-runtime`](prompt-runtime.md) | 提示词 | 系统提示词的模板与渲染 | `prompt.runtime` | 空闲后生效 |
| [`context-assembly`](context-assembly.md) | 上下文装配 | 登记每个上下文来源，按 Agent 角色拼出每轮请求的上下文 | `context.assembly` | 空闲后生效 |
| [`context-system`](context-system.md) | 系统说明 | 把 ActSpace 的基本说明放进上下文 | `context.source.system` | 空闲后生效 |
| [`context-rules`](context-rules.md) | 规则 | 把 AGENTS.md 等规则文件放进上下文 | `context.source.rules` | 空闲后生效 |
| [`context-skills`](context-skills.md) | Skill 目录 | 告诉 Agent 有哪些 Skill 可用 | `context.source.skills` | 空闲后生效 |
| [`context-runtime`](context-runtime.md) | 运行环境 | 告诉 Agent 时间、系统和工作区 | `context.source.runtime` | 空闲后生效 |
| [`context-conversation`](context-conversation.md) | 对话历史 | 把之前的对话放进上下文 | `context.source.conversation` | 空闲后生效 |
| [`context-tools`](context-tools.md) | 工具说明 | 告诉 Agent 每个工具怎么用 | `context.source.tools` | 空闲后生效 |
| [`context-background-tasks`](context-background-tasks.md) | 后台任务状态 | 把正在运行的后台命令和子智能体告诉 Agent | `context.source.background-tasks` | 空闲后生效 |
| [`context-disclosure`](context-disclosure.md) | 上下文披露 | 按需把工作区路径和文件摘要告诉 Agent | `context.disclosure` | 空闲后生效 |
| [`compaction-runtime`](compaction-runtime.md) | 上下文压缩 | 上下文快满时压缩较早的历史 | `compaction.runtime`、`compaction.surface` | 空闲后生效 |
| [`agent-factory`](agent-factory.md) | Agent 循环 | 每一轮调用模型和工具的主循环 | `actspace.agent.factory`、`agent.run-factory`、`actspace.host-readable-files`、`external-engine.availability` | 空闲后生效 |

## 工具

| 条目 id | 名称 | 做什么 | 提供的服务 | 改动生效 |
| --- | --- | --- | --- | --- |
| [`filesystem-read`](filesystem-read.md) | 读文件 | 读取工作区里的文件；工具：`read_file`、`list_directory`、`present` | `tools.filesystem-read` | 下一步生效 |
| [`filesystem-search`](filesystem-search.md) | 搜索文件 | 按文件名和内容搜索工作区；工具：`grep`、`glob` | `tools.filesystem-search` | 下一步生效 |
| [`filesystem-write`](filesystem-write.md) | 写文件 | 新建和修改工作区里的文件；工具：`edit_file`、`write_file`、`delete_file` | `tools.filesystem-write` | 下一步生效 |
| [`web-tools`](web-tools.md) | 网页 | 搜索网页、读取网页内容；工具：`web`、`web_search`、`web_fetch` | `tools.web-tools` | 下一步生效 |
| [`deep-search`](deep-search.md) | 深度搜索 | 多轮搜索网页，给出带出处的结论；工具：`deep_search` | `tools.deep-search` | 下一步生效 |
| [`remote-hand`](remote-hand.md) | 远端工具 | 借用其他服务的工具；工具：`remote_hand` | `tools.remote-hand` | 下一步生效 |
| [`image-generation`](image-generation.md) | 生成图片 | 按描述生成图片；工具：`generate_image` | `tools.image-generation` | 下一步生效 |
| [`shell-tools`](shell-tools.md) | 命令行 | 运行 Bash 命令；工具：`bash` | `tools.shell-tools` | 下一步生效 |
| [`pwsh-tools`](pwsh-tools.md) | PowerShell | 在 Windows 上运行 PowerShell 命令；工具：`pwsh` | `tools.pwsh-tools` | 下一步生效 |
| [`image-inspection`](image-inspection.md) | 看图片 | 让 Agent 看懂图片内容；工具：`inspect_image` | `tools.image-inspection` | 下一步生效 |
| [`document`](document.md) | 读文档 | 读取 PDF、Word 和 PPT 里的文字；工具：`read_document` | `tools.document` | 下一步生效 |
| [`todo-tools`](todo-tools.md) | 待办 | 拆分任务并跟踪进度；工具：`todo_read`、`todo_write` | `tools.todo` | 下一步生效 |
| [`browser-tools`](browser-tools.md) | 操控浏览器 | 通过 Chrome 扩展操作网页；工具：`browser_cua`、`browser_dom`、`browser_locator`、`browser_navigation`、`browser_tabs`、`browser_user`、`browser_wait`、`browser_io`、`browser_debug`、`browser_help`、`browser_run` | `tools.browser` | 下一步生效 |
| [`computer-use`](computer-use.md) | 操控电脑 | 让 Agent 在后台截图和操控获准的 Mac 应用窗口；工具：`computer_use` | `tools.computer-use` | 下一步生效 |
| [`background-tasks`](background-tasks.md) | 后台任务 | 查看和停止后台运行的命令与子智能体；工具：`task_list`、`task_output`、`task_stop` | `tools.background-tasks` | 下一步生效 |
| [`subagent-tools`](subagent-tools.md) | 子智能体 | 把任务交给子智能体，用一个临时的上下文窗口完成；工具：`agent`、`agent_fork`、`send_message`、`list_subagent_models` | `tools.subagents` | 下一步生效 |
| [`subagent-codex`](subagent-codex.md) | Codex 子智能体 | 用本机 Codex 跑子任务，权限和审批跟随当前会话；工具：`agent_codex` | `tools.subagent-codex` | 下一步生效 |
| [`subagent-claude-code`](subagent-claude-code.md) | Claude Code | 用本机 Claude Code 跑子任务，权限和审批跟随当前会话；工具：`agent_claude_code` | `tools.subagent-claude-code` | 下一步生效 |
| [`stats-query`](stats-query.md) | Harness 指标查询 | 让 Agent 查询与统计页一致的 Harness 指标；工具：`harness_stats` |  | 下一步生效 |
| [`plugin-manager`](plugin-manager.md) | 插件编写 | 让 Agent 查看、新增、修改和删除插件；工具：`harness_inspect`、`plugin_edit_start`、`plugin_edit_copy`、`plugin_edit_submit`、`plugin_edit_discard` | `tools.plugin-manager` | 空闲后生效 |
| [`space-tools`](space-tools.md) | Space 工具 | Space 里 Agent 用的消息、看板和订阅工具；工具：`message_agents`、`add_member`、`report_to_user`、`suggest_keep`、`board_read`、`board_update`、`assign_task`、`reply_external`、`propose_subscription`、`send_file`、`session_history` | `tools.space`、`context.source.space` | 空闲后生效 |
| [`space-remote`](space-remote.md) | 服务器 Space 工具 | 服务器上的 Space 成员用的消息、看板和发文件工具，经电脑执行 | `context.source.space-remote`、`tools.space.visitors` | 空闲后生效 |

## Host

| 条目 id | 名称 | 做什么 | 提供的服务 | 改动生效 |
| --- | --- | --- | --- | --- |
| [`actspace-runtime`](actspace-runtime.md) | 运行时底座 | 启动 ActSpace、装配插件、管理生命周期 | `actspace.runtime` | 重启应用后生效 |
| [`settings`](settings.md) | 服务设置 | 管理连接、密钥和服务偏好 | `settings.service` | 重启应用后生效 |
| [`connections`](connections.md) | 服务连接 | 配对、远端会话、Space 成员和手 | `connections.service`、`actspace.host.tools.remote-hand` | 重启应用后生效 |
| [`workspace`](workspace.md) | 工作区和代码审查 | 工作目录、文件、Git 分支与差异 | `workspace.service`、`actspace.host.tools.browser` | 重启应用后生效 |
| [`session-journal`](session-journal.md) | 会话日志 | 把会话里发生的事按类型记成日志 | `session.journal` | 重启应用后生效 |
| [`session-persistence`](session-persistence.md) | 会话持久化 | 读写会话日志的统一接口 | `session.store` | 重启应用后生效 |
| [`session-jsonl`](session-jsonl.md) | 会话文件存储 | 把会话保存为本机的 JSONL 文件 | `session.storage` | 重启应用后生效 |
| [`session-projection`](session-projection.md) | 会话视图 | 把日志整理成界面和 Agent 能读的状态 | `session.projection` | 重启应用后生效 |
| [`session-runtime`](session-runtime.md) | 会话运行时 | 新建、恢复和归档会话 | `session.runtime`、`llm.auxiliary-requests` | 重启应用后生效 |
| [`core-agent`](core-agent.md) | Agent 注册表 | 管理 Agent 与子 Agent 的身份 | `core.agent`、`agent.registry` | 重启应用后生效 |
| [`local-entrance`](local-entrance.md) | 本机入口 | 本机命令连接 ActSpace 的入口 | `local.entrance` | 重启应用后生效 |
| [`roster`](roster.md) | Agent 名册 | 管理 Agent 的名字、头像、模型和归属，所有 Space 共用 | `space.roster` | 重启应用后生效 |
| [`space-board`](space-board.md) | Space 看板 | 每个 Space 的任务和通知看板 | `space.board` | 重启应用后生效 |
| [`space`](space.md) | Space | 多个 Agent 协作的空间：成员、消息投递、归档和删除 | `space.service` | 重启应用后生效 |
| [`space-entrance`](space-entrance.md) | Space 命令 | 通过本机入口操作 Space |  | 重启应用后生效 |
| [`agent-runtime`](agent-runtime.md) | Agent 运行时 | 为每个会话挂载 Harness 并运行 | `agent.runtime`、`agent.service`、`harness.control` | 重启应用后生效 |
| [`hand-service`](hand-service.md) | 手服务 | 按连接权限把本机工具借给其他服务 | `hand.service` | 重启应用后生效 |
| [`headless-runner`](headless-runner.md) | 命令行运行 | 在命令行和脚本里运行 Agent | `headless.runner` | 重启应用后生效 |
| [`agent-host`](agent-host.md) | 远程连接 | 让手机和网页连接这台电脑上的 Agent | `host.application` | 重启应用后生效 |
| [`english-learning`](english-learning.md) | 英语学习 | 双语回答、生词与朗读 | `english-learning` | 重启应用后生效 |
| [`session-transcript`](session-transcript.md) | 会话记录 | 每轮结束把对话写成 Markdown，供 Agent 读取历史会话 | `session.transcript` | 重启应用后生效 |
| [`stats-read-model`](stats-read-model.md) | 统计读取 | 用量、Harness 统计和上下文历史的可丢弃读取模型 | `stats.read-model` | 重启应用后生效 |
| [`harness-evaluation`](harness-evaluation.md) | Harness 评估 | 用 Harbor 对比当前版本和候选版本 | `harness.evaluation` | 重启应用后生效 |
| [`harness-engineer`](harness-engineer.md) | Harness 自进化 | 调度 Harness 工程师，提供自进化页用的服务 | `harness.evolution`、`harness.input-sources` | 重启应用后生效 |
| [`subscription`](subscription.md) | 外部订阅 | 把飞书、邮件等外部来源的事件按订阅投进 Space，并管理渠道 | `im.subscription` | 重启应用后生效 |
| [`im-feishu`](im-feishu.md) | 飞书来源 | 接收飞书群消息和机器人消息，订阅用 | `im.feishu` | 重启应用后生效 |
| [`im-schedule`](im-schedule.md) | 定时来源 | 按时间点或 cron 表达式产生事件，订阅用 | `im.schedule` | 重启应用后生效 |
| [`im-github`](im-github.md) | GitHub 来源 | 接收 GitHub 仓库的 issue、PR 等事件，订阅用 | `im.github` | 重启应用后生效 |
| [`im-email`](im-email.md) | 邮件来源 | 通过 IMAP 收邮件、SMTP 回信，订阅用 | `im.email` | 重启应用后生效 |
| [`im-webhook`](im-webhook.md) | Webhook 来源 | 接收任意系统发来的 HTTP 回调，订阅用 | `im.webhook` | 重启应用后生效 |
