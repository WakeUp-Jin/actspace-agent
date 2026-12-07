## [2026-12-07 11:44] | Task: 外部引擎 Agent：Claude Code 与 Codex 进名册

### 🤖 Execution Context

- **Agent ID**: `Claude Code 主会话`（编排；A、B、C 由 Codex GPT-6.1 sol 实现，D、F 由 Opus 子智能体实现，批 0 和文档同步由 Sonnet 子智能体做）
- **Base Model**: `claude-opus-5-5`
- **Runtime**: `Claude Code CLI`

### 📥 User Query

> 想用 ActSpace 开发 ActSpace，但还不放心让它自己的 Worker Agent 写全部代码：让 Claude Code 和 Codex 进 Space 干一部分活，协调 Agent、消息、看板仍然是 ActSpace 自己的。它们是名册里两个固定的、标「临时」的 Agent，能进 Space、能单独聊；普通会话里原有的两个插件工具换到同一套驱动上。用命令（不用 MCP）操作 Space，不要增加太多复杂度。

### 🛠 Changes Overview

**Scope:** `packages/external-engine/{engine-driver,engine-runner}`（新）、`packages/local-entrance/{local-entrance,actspace-cli}`（新）、`packages/util/shared`、`packages/space/{roster,space,tool-space}`、`packages/core/{runtime,agent-service}`、`packages/subagent/{subagent,subagent-codex,subagent-claude-code}`、`packages/harness-evolution/harness-engineer`、`apps/desktop`（main / preload / renderer）、`scripts/release-package.sh`、文档

**Key Actions:**

- **骨架**（`772cccc9`）：四个新包的空壳、依赖、构建图、共享模块名单。
- **名册、驱动、本机入口**（`94ca5e28`）：
  - `AgentRecord` 加 `engine`、`engineModel`，`origin` 加 `builtin`；名册启动时写入 `agt_claude-code`、`agt_codex`，只许改 `engineModel`，删除、提升、改其他字段返回 `BUILTIN_READONLY`。
  - 驱动：`detectEngine`、`listModels`、`startEngine`，Claude Code 走 stream-json，Codex 走 `codex app-server`；启动参数关掉用户钩子，不改用户文件。
  - 本机入口：主目录 `run/entrance.sock`，每轮一个口令；`actspace` 命令（`space message / board / present`、`--skill`、`--version`）打成单文件 `.mjs`，用应用自带的 Electron 当 Node 跑，安装包里复制 `bin/`。
  - Space 的消息、看板操作抽成工具和入口共用的一份；`present` 直接记交付；角色文字和命令手册给引擎用。
- **运行器、分流、界面**（`d77aea0f`）：
  - `agent-factory` 按会话所属 Agent 的 `engine` 分流到运行器，驱动不可用时这一轮失败，不退回 ActSpace 的循环；运行器按步写会话日志（工具一行、输出截断到 2000 字并带记录路径和调用编号）、转发流式文字、两步之间取信箱和插入、停止时 `interrupt` 后 2 秒 `close`、审批按三种权限模式翻译，引擎记录文件按精确路径免审批读。
  - 插件工具 `agent_claude_code`、`agent_codex` 换到驱动上，开子会话，权限跟会话，旧单独设置和旧进程代码删除。
  - 保护：手动压缩、编辑重发对引擎会话返回清楚的话；被动自进化跳过它们；Harness 工程师列表不列；`add_member` 拉不可用的引擎 Agent 返回错误。
  - 桌面端：名册和详情（官方标志、「临时」、模型和推理强度下拉、不可用）、Space 成员、加成员弹窗、引擎会话输入区去掉控件、插件页只剩开关。
- **Electron 验收后的修复**（Codex 实机验收 11 过 4 不过，另有两项交 F 的后续和主会话顺手改）：
  - **运行器收尾事件**（`a984fe3c`）：引擎一轮结束和工具结果之后，运行器没有发 `run-state` 结尾和 `tool-finished`，界面的 live 状态不收尾（E5、E12）；补上这两个 live 事件。
  - **子 Agent 面板**（`eb612e3c`）：`agent_codex`、`agent_claude_code` 派的子 Agent 复用本地子 Agent 的对话和轨迹视图，能看消息、工具行、用量，能切执行轨迹，父轨迹里那一行也能点进子轨迹；引擎记录文件留作详情顶栏下一行入口（复制路径、在 Finder 中显示）。子 Agent 列表对引擎子会话读模型、token、动态（`packages/client` 的 `subagentListChildrenWithoutModel` 不再跳过 codex / claude-code）。改造前派出的旧外部子智能体没有子会话记录，结束后读不到不重试，直接显示最终回复加记录入口。假数据 `subagent-trajectory` 加了 Codex 子会话和 Claude Code 子智能体。
  - **测试数据日期**（`cbe38e27`）：`space-panel-stats` 里新建 Space 的测试数据把「今天」写死成 12-06，改成取当前时间；与本次功能无关。
  - **Claude 迟到的引导**（`f04a3537`）：E6 第一次验收时那句话还在消息队列里，没点「↳ 引导」，普通会话也一样按下一轮发。点了引导后复查，工具结果之后才到的引导会被 Claude CLI 排到当前 `result` 之后另起一段，驱动一收到 `result` 就结束了，回答被丢。驱动在有未确认的引导时，收到 `result` 先等最多 400 ms 的 `system init`，等到就把后半段并进这一轮。
  - **沙箱拦住套接字的报错**（`19a1befd`）：E10 里 Codex 第一次跑 `actspace` 被 `workspace-write` 沙箱挡住本机套接字（EPERM），引擎带提权重试，按 `actspace` 前缀自动同意后成功。不放开沙箱网络，只把报错从「它可能没在运行」改成「被沙箱拦住，申请放开沙箱权限重试同一条命令」。
  - **验收结论的处理**：E11 Codex 在 `workspace-write` 沙箱里删工作目录和 `/tmp` 的文件本来不会来问，和设计表一致，清单改成删沙箱写不到的文件，补测通过；E13 引擎会话把编辑重发入口直接隐藏，后端仍有拒绝保护，接受，清单跟着改；E15 现有统计对没有价格的模型写「未知」，设计规范第 15 节第 8 行误写成「未定价」，改设计规范和清单，不改界面。
- **文档同步**：设计规范状态改「已实现」并写回实现时的事实；界面规范加第 22 节；子智能体运行规范的「外部子智能体」重写；V1-02 补内置 Agent；包 README 和包地图、专题 README、设计文档索引同步。

### 🧠 Design Intent (Why)

先让两个现成的引擎干活，ActSpace 的 Space 机制（信箱、看板、结果通知）照样被用到、被检验，所以适配只做「够用」：直接驱动本机 CLI，不引 Agent SDK；会话日志按我们的格式再写一份精简记录，Space、对话、轨迹、统计才不用改；操作 Space 用命令，两个引擎都会跑命令，以后用户的终端也能用同一个口。两个固定 Agent 标「临时」，过渡结束时整块删掉（规范第 18 节）。

实现时和规范不一样、已写回规范的几处：

- 外部会话编号和记录路径写在 `request/header` 的 `engine` 字段里，不另加插件事件（日志校验器对事件种类有固定清单）。
- 插件形式的审批卡出现在派任务的主会话里。
- `detectEngine` 按 PATH 顺序逐个试 `--version`：本机先被找到的 Homebrew `codex` 是坏的。
- Codex 自动放行只认单独一条 `actspace` 命令，`;`、换行、命令替换都照常审批。
- 引擎会话的斜杠菜单只留 `/review` 和 Skills，状态行去掉统计胶囊和上下文圆环。
- 主目录加 `run/`。

### Unverified & Leftovers（未验证与遗留）

- **已验证**：
  - 各包测试、typecheck、`pnpm lint`、`check:packages`、`check:ipc-channels`、`check:frontend-tokens`、`check:renderer-bridge` 通过。
  - B 在本机用真实的 Claude Code 2.1.337 和 Codex 0.172.0 各跑过一次回复和一次中途插入；`actspace --version` 用 Electron 跑十次中位数 45 ms。
  - F 在浏览器假数据下截了六项的浅色和深色图。
  - Codex 在真实 Electron 开发版上经 CDP 验收 E1–E15，修复后两次复查全部通过（`tmp/acceptance/ee-electron.md`）：Space 里两个引擎的信箱、看板、交付、审批往返，停止和结束后 90 ms 内界面收尾，两种时机的引导都在同一轮回应，插件形式的子 Agent 面板。
- **未验证**：
  - E16：关用户钩子的参数两边都带上跑通，但用户的结束播报是否真的无声没有人在机器前听过，要用户确认。
  - E19：流式文字的资源占用还没量。
  - Windows：命名管道和 `actspace.cmd` 按规范写了，没有实机验过。
  - 打包产物里有没有 `engine-driver` 和 `actspace-cli/bin`，没有检查。
- **遗留**：
  - Codex 引擎会话第一次跑 `actspace` 总会被沙箱拦一次再提权重试；要一次成功只能放开沙箱网络，没做。
  - 引擎记录免审批读的登记表只在内存里，应用重启后要等这条会话再跑一轮才重新登记。
  - 手动压缩、编辑重发在界面上，压缩入口是否隐藏没做（编辑重发已隐藏）。
  - 界面 demo `external-engine-agent-demo.html` 暂留，删除前问用户。

### 📁 Files Modified

- `packages/external-engine/**`、`packages/local-entrance/**`
- `packages/util/shared/src/{space/agent.ts,space/common.ts,settings.ts,ipc/**}`、`packages/space/{roster,space,tool-space}/**`
- `packages/core/runtime/src/{harness/agent-factory-plugin.ts,harness/managed-runs.ts,manifests.ts,plugin-catalog.ts}`、`packages/core/agent-service/src/application.ts`
- `packages/client/client/src/sessions/subagent-list.ts`
- `packages/subagent/{subagent,subagent-codex,subagent-claude-code}/**`、`packages/harness-evolution/harness-engineer/**`
- `apps/desktop/src/{main,preload,renderer}/**`、`scripts/release-package.sh`
- `docs/design-docs/多智能体协作/{agent-space-外部引擎Agent,agent-space-V1-02-Agent与名册,front-space-V1-界面规范,README}.md`、`docs/design-docs/collaboration/agent-subagent-runtime.md`、`docs/design-docs/{index,core-directory-layout}.md`
