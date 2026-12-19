# 种子 Agent 与「手」

> 本文保留 2026-12-02 的初版方案。当前连接和配对凭据由独立服务管理，见[服务边界 V2](../架构优化/服务边界-V2-02-连接和凭证.md)。逐工具注册代理的方案已由固定工具 `remote_hand` 取代，执行判断和审批见[服务边界 V3](../架构优化/服务边界-V3-01-手.md)。服务器上的模型和密钥不再用 `host.setModel` 和 `~/.actspace/env`，见[部署后直接可连](agent-seed-deploy-and-remote-model.md)第 5 节。协议号现在是 `actspace-host/2`，见 [Host 指南](agent-host-guide.md)。

把后端做成一个能装到 Linux 服务器上的小 Agent（种子），并规定它不配模型时怎样把自己的工具交给桌面端的 Agent 使用。

> 状态：**V1 已实现**（2026-12-02，Docker arm64 容器和 x64 云服务器验收通过，公网直连 2026-12-07 走通；npm 发布未做，遗留见技术债「种子 Agent 与「手」遗留」）。定稿于 2026-12-01。概念、界面方向和第 15 节的决定都已和用户确认，第 14 节的事实已核实并写进正文。连接与交互的设计稿已删除，选定的方向写在第 12 节；添加服务器那一部分已由[设置页规范 §9](../frontend/front-设置页规范.md#9-agent-服务器)重新设计。

## 1. 目标

1. 服务器上一行命令装好，装完就在运行，桌面端粘贴一行连接码就能连上。
2. 装上去的是一个小的默认组合（种子）。服务器上的 Agent 之后靠自进化自己长，和桌面端的 Harness 逐渐不一样。
3. 同一个安装包有两种用法，由有没有配置模型决定：
   - **手**：没有模型。服务器只执行工具，大脑是桌面端本机会话里的 Agent。
   - **完整 Agent**：配置了模型。会话在服务器上运行，桌面端只负责输入、看过程、看结果。
4. 桌面端保持轻：远端的东西只做输入、过程、结果，不把本机的每个面板都搬一遍。

## 2. 版本与范围

| 版本 | 内容 |
|---|---|
| V1（本文） | 桌面端 ↔ 服务器：种子、手、完整 Agent、安装 |
| V2 | 手机连服务器（手机 Web 端） |
| V3 | 中继服务器，手机连电脑上的桌面端；服务器主动向外连接 |
| V4 | 加固：连接内加密等 |

| V1 做 | V1 不做 |
|---|---|
| 种子的默认插件清单 | 把桌面端电脑当种子装（先只考虑服务器） |
| 手：服务器没有模型也能启动，工具交给桌面端本机会话 | 手模式下的自进化；桌面 Agent 通过手给服务器写插件 |
| 桌面端把手的工具接进本机会话，审批在桌面端 | 连接内加密、TLS 证书（V4） |
| IP + 端口直连，一行连接码 | 中继、服务器主动向外连接（V3） |
| 完整 Agent 的远程会话补三个面板：子 Agent、后台任务、上下文 | 远程会话的终端、Git 审核、文档与改动面板、打开本地文件 |
| npm 发布 + 一行安装脚本（走 npmmirror）+ 开机自启 | 自建下载源；随包带 Python（用服务器自己的 `python3`） |

## 3. 概念

| 名字 | 意思 |
|---|---|
| 种子 | 安装包默认加载的那份插件清单。它是起点，之后服务器上的 Harness 可以长出别的东西 |
| 手 | 没有配置模型的服务器。它把自己 Harness 里注册的工具交给桌面端的 Agent 调用 |
| 完整 Agent | 配置了模型的服务器。会话和 Agent 循环都在服务器上 |
| 手的工具 | 服务器 Harness 里注册的工具（`read_file`、`bash` 这一层），不是更低层的「远程执行环境」 |
| 代理工具 | 桌面端本机会话里代表某个手的某个工具的那一项。模型看到的是它，执行时转发给服务器 |
| 手会话 | 服务器上为「某台设备的某个本机会话」建的记录本。里面没有模型对话，只有工具调用和授权记录 |
| 连接码 | 安装后打印的一行 `actspace://地址:端口/配对码`，桌面端粘贴它完成连接 |

## 4. 整体结构

```text
手：大脑在桌面，手在服务器
┌─ 桌面端 ─────────────────────────────┐        ┌─ 服务器（没有模型）──────────────┐
│ 本机会话：模型 + Agent 循环           │        │ Host                              │
│   本机工具  read_file / bash / …      │        │   手服务 ── 手会话（记录、授权）   │
│   代理工具  ubuntu-dev__bash / …  ────┼─ ws ──▶│      │                            │
│ 审批卡、自动审核、工具行（带服务器名） │  /rpc  │      ▼                            │
└──────────────────────────────────────┘        │   Harness 的 Tool Runtime          │
                                                 │   read_file / bash（沙箱）/ …      │
                                                 └───────────────────────────────────┘

完整 Agent：大脑和手都在服务器（现有的远程会话，这一版只补面板和连接）
┌─ 桌面端 ──────────────┐                      ┌─ 服务器（有模型）────────────────┐
│ 输入、过程、结果       │──────── ws /rpc ────▶│ Host：会话 + 模型 + Agent 循环    │
│ 子 Agent/后台任务/上下文│                      │ 种子 + 自己长出来的插件           │
└───────────────────────┘                      └───────────────────────────────────┘
```

两种用法走同一条连接、同一套配对和同一个协议（`actspace-host/1`）。手只是在协议上多几个方法。

## 5. 种子的插件清单

种子不是另一套代码，是现有插件目录（`packages/core/runtime/src/plugin-catalog.ts`）里挑出来的一份清单。安装包里代码是全的，启动时只加载清单里的。

| 类别 | 目录里的条目 | 种子 |
|---|---|---|
| Host 内核 | `actspace-runtime`、`session-*`、`llm-service`、`core-agent`、`agent-runtime`、`agent-host`、`session-transcript` | 加载 |
| Harness 内核 | `tools-runtime`、`tools-approval`、`context-*`、`prompt-runtime`、`compaction-runtime`、`agent-factory` | 加载 |
| 沙箱 | `sandbox`、`sandbox-nono` | 加载（Linux 的命令沙箱怎么做见 7.4） |
| 文件 | `filesystem-read`、`filesystem-search`、`filesystem-write` | 加载 |
| 命令行 | `shell-tools` | 加载 |
| 网页 | `web-tools` | 加载 |
| 后台任务 | `background-tasks`、`context-background-tasks` | 加载 |
| 子智能体 | `subagent-tools` | 加载 |
| 自写插件底座 | `plugin-manager` | 加载 |
| 自动审核 | `auto-review` | 加载（挂载时只要求模型服务存在，零路由也能挂上） |
| 其余 Harness 条目 | `todo-tools`、`deep-search`、`image-generation`、`image-inspection`、`document`、`browser-tools`、`subagent-codex`、`subagent-claude-code`、`sandbox-seatbelt`、`stats-query` | 不加载 |
| 其余 Host 条目 | `todo-projection`、`side-chat`、`english-learning`、`desktop-app`、`headless-runner`、`harness-evaluation`、`harness-engineer`、`harness-engineer-prompt` | 不加载（在 CLI Host 上它们本来就休眠或无副作用，关掉只为少加载；后三个是 Harness 自进化，手模式不自进化） |
| 统计读取 | `stats-read-model` | 加载（`agent-runtime` 要注入它，只读已有会话，没有自进化的副作用） |

做法：

- 在插件目录旁边加一份有名字的清单（种子清单），`actspace-agent` 的 Host 启动路径按它算出 `disabledPlugins` 传给 `bootProfileRuntime`。现在这条路径没有传 `disabledPlugins`，所以加载的是全量。
- Harness 条目只能用 `disabledPlugins` 关，不能用组合补丁关：组合补丁会把 `todo-tools` 的事件编码一起去掉，含待办记录的旧会话就读不出来（`session-controller.ts` 报缺编码）。
- 传了 `disabledPlugins` 就替换掉默认关闭名单（`boot.ts` 里是 `??`），所以种子清单要自己包含默认关闭的 `browser-tools`、`subagent-codex`、`subagent-claude-code`。
- Host 条目给 `bootProfileRuntime` 加一个 `disabledHostEntries` 选项来关。组合补丁对这几行无效，它们不在 Host 组合里。
- 被关插件用到的 Host 端口照样要提供：`agent-runtime` 的 Host 注入写死了网页、生图、看图三个端口。没有 key 时给空端口，写法照 `createUnavailableToolHostServices`。
- **主 Agent 形态按启用的条目裁剪。** `todo-tools`、`image-generation`、`image-inspection` 是主 Agent 形态的必需成员，关掉后挂载不报错，但创建主 Agent 时 `activateAgentFormTools` 会抛「成员不完整」。改成按本次启用的条目算形态成员，完整 Agent 模式才能用。手模式不创建 Agent，不受影响。
- 服务器配置里可以写 `plugins.enable` / `plugins.disable` 在种子之上增减内置插件。自写插件照旧走自写插件底座，不经过这份清单。
- 现有的 `host` 这个 Profile 不新增、不改名。种子是它的一种默认清单。

## 6. 两种模式怎么定

- 规则只有一条：配置里有模型就是完整 Agent，没有就是手。安装脚本默认不配模型，所以装完是手。
- 加模型：`actspace-agent model add`（写配置并重启服务）。加完这台服务器就变成完整 Agent，桌面端重新连接后看到的类型跟着变。
- 配了模型之后，服务器仍然会回应手的调用，但桌面端默认不用它当手。设置里每台 Agent 服务器有一个「同时当作手」开关，默认关。
- 手模式不自进化：没有模型，`plugin-manager` 的工具也不交给桌面端（见 7.1）。

没有模型也能启动，要改这些地方：

| 位置 | 现在 | 改成 |
|---|---|---|
| `packages/host/agent-host/src/config.ts` | `providers` 不能为空，`defaultModel` 必填，每个 `keyEnv` 环境变量必须存在 | 允许没有 `providers`，此时不要求 `defaultModel` |
| `packages/llm/llm-service/src/service.ts` | 一条路由都没有就抛错 | 允许零路由启动；真去请求模型时报「这台服务器没有配置模型」。这个服务在 Host 和 Harness 各有一份，改的是同一处 |
| `apps/cli/src/runtime-v2/host.ts` | 固定造一条 `default` 路由；模型端口和工具端口都拿 `defaultModel` | 没有模型时不造路由、不建模型适配器；`defaultModel` 改成可选（模型端口传空就是空列表） |
| `packages/context/context-compaction/src/plugin.ts` | 挂载时就找路由，零路由抛「需要一条可用路由」 | 改成压缩时才找路由 |
| `agent-host` 的 `sessions.create`、`tasks.submit` | 创建后立即配置默认模型 | 没有模型时拒绝，错误说明原因 |
| `agent-host` 的 `host.describe` | 用 `providers`、`defaultModel` 拼返回值 | 没有模型时 `models` 为空、`role` 为 `hand` |

`agent-factory`、`auto-review`、`image-inspection` 挂载时只要求模型服务存在，路由要用时才找，零路由不影响。Host 那一侧除了模型服务本身，没有别的插件依赖模型；模型端口没有模型时本来就退回空列表。

## 7. 手：连接之后发生什么

### 7.1 手有哪些工具

规则：**服务器 Harness 里注册了什么工具，手就有什么工具**，再去掉两类：

- 需要模型的：`subagent-tools` 的 `agent`、`agent_fork`、`send_message`、`list_subagent_models`。
- 改 Harness 自己的：`plugin-manager` 的 `harness_inspect`、`plugin_edit_start`、`plugin_edit_submit`、`plugin_edit_discard`。
- 把文件交给用户看的：`filesystem-read` 的 `present`。文件在服务器上，桌面端的交付卡片打不开它。

去掉哪些不写死工具名，由插件在清单里声明（`hand: false`）。没有声明的默认交出去。

按种子清单算，一台刚装好的手最多有这 14 个工具：

| 插件 | 工具 |
|---|---|
| `filesystem-read` | `read_file`、`list_directory` |
| `filesystem-search` | `grep`、`glob` |
| `filesystem-write` | `write_file`、`edit_file`、`delete_file` |
| `shell-tools` | `bash` |
| `web-tools` | `web`、`web_search`、`web_fetch` |
| `background-tasks` | `task_list`、`task_output`、`task_stop` |

- `web_search` 要有搜索服务可用才注册（设置里配了智谱、Tavily、TinyFish、Exa 任一个的 Key，或打开了 DeepSeek 搜索）。网页插件的 Host 端口用 `available()` 回答，没有可用的搜索服务就不注册 `web_search`，手的清单里也就没有它。`web_fetch` 不要 key。
- `web` 这个工具只在聊天模式可用，`web_search`、`web_fetch` 只在计划和 Agent 模式可用。按「模式原样照搬」，Agent 模式下桌面端看到的是后两个。

后台任务的三个工具必须在里面：`bash` 跑超过 30 秒会转成后台任务，只回一个输出文件路径，Agent 要靠 `task_output` 去看结果。

一台当过完整 Agent、自己长出过工具的服务器，被「同时当作手」时，长出来的工具也按同一条规则交出去（第 15 节第 6 条）。

### 7.2 怎么提供给桌面 Agent

连上之后桌面端做四件事：

1. **取清单。** 调 `hand.tools`，拿到每个工具的名字、说明、参数格式、效果（读 / 写 / 执行）、并发属性，以及整份清单的摘要值。
2. **注册代理工具。** 每个远端工具在本机的 Tool Runtime 里注册成一个代理工具。从这一步起，它和本机工具一样出现在发给模型的工具列表里。Agent 循环每一步都会重读工具列表，所以连上或断开后下一步就生效，不用重开会话。
3. **告诉模型这些工具在哪台机器上。** 写在每个代理工具自己的说明里：服务器名字、系统和架构、工作区路径、有没有沙箱。不另加一段上下文：工具清单本身就随连接状态增减，说明跟着工具走，离线时一起撤掉。
4. **订阅变化。** 服务器的工具清单变了会发 `hand-tools-changed` 事件，桌面端重新取清单，对比摘要，增删代理工具。

代理工具的写法：

| 项 | 规定 |
|---|---|
| 名字 | `<前缀>__<原工具名>`，例如 `ubuntu-dev__bash`。本机的 `bash` 不变 |
| 前缀 | 配对时由服务器名字生成：只留小写字母、数字、`-`，最长 16 个字符，和已有的连接不重复；生成不出来就用 `h1`、`h2`。之后改服务器的显示名字，前缀不变，历史记录里的工具名才对得上 |
| 长度 | 整个名字超过 64 个字符的工具不交给模型，在设置页的工具清单里标出来 |
| 说明 | 原说明前面加一句「在服务器 ubuntu-dev 上执行」 |
| 参数格式、效果、并发属性 | 原样照搬服务器的 |
| 模式 | 原样照搬（计划模式下只有只读工具可用，和本机一样） |

为什么是「每个远端工具一个代理工具」，而不是别的做法：

- 不用「一个通用的 `remote_call(server, tool, args)`」：模型拿不到每个工具的参数格式，调用质量差；工具行和审批卡也认不出是什么操作。
- 不用「给本机工具加一个 `on: 服务器` 参数」：它要求服务器和本机的工具一模一样。服务器会自己长，两边一定会不一样。

谁能看到代理工具：

- 设置里这台手的「给本机会话使用」开着，所有本机会话的主 Agent 都能看到。没有会话级的单独开关（新建会话不提示手，见第 12 节）。
- 现在主 Agent 只能看到两类工具：Agent 形态成员插件在清单里静态声明的工具，以及 `custom.` 开头的自写插件的工具。代理工具是运行时才知道的，所以要加第三条：**成员插件在清单里声明「工具在运行时登记」（`contributions.dynamicTools`），它登记的工具都放行**。负责代理工具的插件 `tool-remote-hand` 是主 Agent 形态的成员。
- 子 Agent 也能用（第 15 节第 8 条）。`general` 预设和 fork 出来的子 Agent 继承主 Agent 当前允许的工具，主 Agent 能看到代理工具，它们就自动能用，`subagent` 包不用改。`explore` 预设是固定的四个本机只读工具（`preset.ts`），要在它后面加上「父允许集里只读的运行时工具」，探索子 Agent 才能读远端。
- 子 Agent 没有审批能力，只能复用父会话已有的授权。所以远端调用在子 Agent 里要问时会直接失败，和本机工具在子 Agent 里的行为一样。
- 放行运行时工具要改四处：`agent-form.ts` 的成员加动态标志、`main-agent-form.ts` 从清单带出 `dynamicTools`（`defineMainAgentForm` 现在要求工具名非空，要放宽）、`agent-factory-plugin.ts` 的 `registerMainTools` 跟着 `registry.onChange` 增删、`agent-mode-policy.ts` 按工具自己声明的模式放行。

桌面端的落点：

- 新插件 `tool-remote-hand`（新包，放在 packages/hand 下），在桌面端的 Harness 里加载。它通过一个新的 Host 端口拿数据，写法照 `deep-search` 的端口（`available()` + `createPorts()`）。
- 远端连接由服务插件 `packages/connections/connections/src/` 管理，桌面通过 `apps/desktop/src/main/remote-hosts/desktop-adapter.ts` 转发。
- 端口给出三样东西：当前有哪些手和它们的工具清单、清单变化的通知、对某台手调用一个方法（内部走已有的 `HostClient.call`）。

### 7.3 一次调用的全过程

```text
模型发出 ubuntu-dev__bash { command: "systemctl restart app.service" }
  │
  ▼ 本机 Tool Runtime 准入
代理工具的权限判断 ── hand.evaluate ──▶ 服务器用自己那个 bash 的权限规则判断
  │                                      （按服务器的工作区、敏感文件规则、命令规则）
  │ ◀── 允许 / 要问（原因、风险、显示用的摘要）/ 拒绝 ──
  ▼
要问 → 本机现有的审批流程：审批卡（带服务器名）、自动审核、本会话允许
  │
  ▼ 通过
代理工具的执行体 ── hand.call（带 callId、已批准）──▶ 服务器执行：硬性拒绝规则 + 沙箱 + 写记录
  │ ◀── 结果（状态、摘要、给模型的输出、详情、产物引用）──
  ▼
本机会话写 tool/result，工具行显示结果
```

要点：

- **判断在服务器，决定在桌面。** 「这次调用要不要问」只有服务器算得出来（路径是不是在它的工作区里、命令是不是危险的），所以先让服务器判断。「问谁、答应不答应」在桌面端，走本机会话现有的审批流程，包括自动审核——自动审核用的是桌面端的模型，服务器没有模型也不受影响。
- 代理工具的权限判断本身可以是异步的（现有的权限契约允许 `evaluate` 返回 Promise），所以不需要改 Tool Runtime 的准入流程。
- **服务器信任已配对设备带回来的「已批准」**，不再问第二遍。它仍然做三件事：硬性拒绝（写 `.git`、读私钥、命令硬拒绝规则）、沙箱、记录。
- **服务器有自己的上限。** 桌面会话的权限模式（默认 / 完全访问 / 自动审核）会随调用带过去，服务器再按自己配置的上限 `hand.permissionCeiling` 压一次。默认上限是「默认」：桌面开了完全访问，远端的命令仍然在沙箱里跑，要出沙箱仍然要问（第 15 节第 7 条）。必须先压再交给 Tool Runtime：`bash` 看到「完全访问」会直接在沙箱外跑。自动审核模式在服务器上一律按「默认」处理，审核由桌面端做。
- **「本会话允许」记在服务器的手会话里。** 只有服务器认识自己的路径和命令前缀。桌面端把这个决定带回去，之后同类调用 `hand.evaluate` 直接回「允许」。本机的授权流程怎么接上这一步，细节待补。
- 审批记录和工具调用记录里要多一项「在哪台服务器」。现在的审批链路没有这个字段，工具调用的投影也没有。新增 `origin: { serverId, serverName, tool }`，界面用 `tool` 按原工具的样子显示（`Read 路径`、`Grep …`），用 `serverName` 加服务器标签。

### 7.4 服务器这一边

现在工具只能从 Agent 循环里调用。手需要一个不经过模型的入口，这是这一版服务器侧真正新增的东西。

- 新插件 `hand-service`（新包，放在 packages/hand 下），由 Host 加载。它向 Host 取 main Harness 的租约，从里面拿到 Tool Runtime（和 `ManagedRuns.inspectCapability` 现在读 browser 工具的方式一样）。工具插件在 Harness 启动时只注册一次，不需要先有会话就能列出清单。
- **手会话**：每个「设备 + 桌面会话 id」一个，第一次调用时创建。它是一个没有模型对话的会话，作用有三个：
  - 满足 Tool Runtime 的要求：调用必须绑定一个 Agent 作用域（`bindAgentScope`），作用域里允许的工具就是 7.1 算出来的那些。
  - 存「本会话允许」的授权。
  - 记日志。写的记录和 Agent 循环写的一样：`tool/call`、`tool-workflow/run-start`、`tool/result`、`permission/*`。这样现有的读日志的代码（恢复、轨迹）不用改就能读。
- `turnId`、`stepId`、`callId` 用桌面端传过来的，两边的记录能对上。
- 手会话不出现在 `sessions.list` 里（桌面端的远程会话列表不显示它们）。
- 执行环境：工作区用服务器配置里的工作区（第 15 节第 10 条）；产物存在服务器，桌面端要看时用已有的 `artifacts.describe`、`artifacts.read` 取。
- 一次 `hand.call` 只执行一个调用。并发由桌面端本机的调度按工具的并发属性安排。

沙箱：

- **为什么要改：** 命令沙箱的模板要求「工作区可写，但 `.git/hooks`、`.git/config` 不能写」（`packages/sandbox/sandbox/src/policy.ts`），防止沙箱里的命令埋下以后在沙箱外执行的钩子。Landlock 只能列允许的路径，做不到「允许的目录里再禁掉一块」，所以 nono 在 Linux 上把「禁写」报为不支持，命令沙箱整个判为不可用，每条 `bash` 都要问、批准后在沙箱外执行。
- **改成（第 15 节第 13 条，做法 B）：Linux 上命令沙箱不再要求禁写，改为「检查还原」。**
  - Linux 的命令沙箱模板去掉 `.git/hooks`、`.git/config` 的禁写要求，换成一个「守护路径」清单，内容不变。macOS 不变，仍由系统禁写。
  - 沙箱服务每次在沙箱里跑命令前，对每个可写根目录下的守护路径拍一份快照：`.git/hooks` 里每个文件的内容和权限位、`.git/config` 的内容。`.git` 是指向别处的文件时（工作树），守护它指向的那个 git 目录及其公共目录。
  - 命令进程结束后（包括转成后台任务的命令跑完时）对比快照。有新增、修改、删除，就还原成快照的样子，并在工具结果里写明改了哪个路径、已经还原。
  - 还原失败时，结果标成失败，并写明哪个路径没还原成功。
  - 为什么够用：钩子就算在同一条命令里被触发，也是在沙箱里执行的；命令结束就被还原，留不到沙箱外。
  - 这一层做在沙箱插件里，所有在沙箱里跑的命令都经过它。以后本机的 Linux 桌面也直接受益。
  - 管不到的地方：和 macOS 的禁写一样，只守护每个可写根目录这一层的 `.git`，工作区下面子目录里的仓库不在内；命令正常结束后还活着的子进程（如 `cmd &` 起的服务）不杀，它们之后的改动不还原。
- 这样服务器上的 `bash` 在沙箱里执行，只能写工作区和临时目录，按本机同样的规则决定要不要问。
- 文件工具不经过沙箱，靠工作区边界和敏感文件规则。
- 服务器把沙箱状态写进手的工具清单（`sandbox: true | false`，由手服务读沙箱服务的 `status("tool")`）。没有沙箱时审批卡写明「这台服务器没有沙箱」。现在沙箱状态只写进启动诊断，没有接口带给客户端。

### 7.5 断线、取消、长命令

| 情况 | 行为 |
|---|---|
| 调用途中断线 | 服务器继续执行并把结果记下来。桌面端等重连（最多 30 秒），连上后用 `hand.result` 按 `callId` 取结果 |
| 30 秒内没连上 | 本机这次调用的结果是「结果未知」（现有的 `outcome-unknown` 状态），告诉模型：连接断了，不确定是否执行完 |
| 重发 | `hand.call` 按 `callId` 去重。同一个 `callId` 再发一次，拿到的是同一次执行的结果，不会执行第二遍 |
| 手离线时模型调用它的工具 | 立即失败：「服务器离线，命令没有执行」 |
| 手离线超过 60 秒 | 撤掉它的代理工具（说明随之撤掉）。恢复后重新注册 |
| 用户停止 | 本机的取消信号转成 `hand.cancel`，服务器中止那次执行 |
| 命令跑得久 | 和本机一样：超过 30 秒转后台任务，回输出文件路径，之后用 `task_output`、`task_stop` |
| 结果很大 | 服务器已有的上限照旧（给模型的输出 256 KiB，超出部分存成产物）。一帧 1 MiB 的限制够用 |

执行过程中的进度不转发，后台任务完成的通知也不转回桌面会话（第 15 节第 9 条）。

### 7.6 工具清单变了

手模式下清单只在两种时候变：服务器升级了，或者改了 `plugins.enable` / `plugins.disable` 后重启。两种都会断开重连，桌面端重连后重新取清单。「同时当作手」的完整 Agent 自进化长出新工具时，靠 `hand-tools-changed` 事件。

## 8. 协议新增

协议号保持 `actspace-host/1`。

| 新增 | 内容 |
|---|---|
| `hand.tools` | 返回 `{ digest, sandbox, workspaceRoot, tools: [...] }` |
| `hand.evaluate` | 输入会话引用、工具名、参数、权限模式；返回允许 / 要问 / 拒绝 |
| `hand.call` | 输入会话引用、`callId`、`turnId`、`stepId`、工具名、参数、是否已批准、是否本会话允许；返回执行结果 |
| `hand.cancel` | 按 `callId` 取消 |
| `hand.result` | 按 `callId` 取已经记下来的结果，或者接上还在执行的那一次 |
| 事件 `hand-tools-changed` | 走已有的 `host.observe` 通道 |
| `host.setModel` | 已删除（2026-12-13）。现在由 `modelConnections.applyRemote` 写模型连接，立刻生效、不重启，见[设计 5.1](agent-seed-deploy-and-remote-model.md#51-协议) |
| `host.describe` 新增字段 | `role: "hand" \| "agent"`、`hostName`、`platform: { os, arch }`、`capabilities.hand`、`capabilities.setModel` |

兼容规则（现在代码里是协议号全等，没有成文规则，这里定下来）：**加方法、加字段不升协议号，客户端按 `host.describe` 的 `capabilities` 判断对面会不会。** 旧桌面端连新服务器：看不到手，其余照常。新桌面端连旧服务器：`capabilities.hand` 不存在，不当它是手。

## 9. 连接与配对

- **IP + 端口直连，明文 `ws://`。** 去掉「非回环地址必须配 TLS」的限制（`agent-host` 的 `config.ts`、`server.ts` 各一处），TLS 变成可选。桌面端的地址校验（`remote-hosts/registry.ts` 的 `validateEndpoint`）接受 `ws://`。已有的 SSH 隧道方式保留。
- 安装后默认监听 `0.0.0.0:4317`。
- **连接码**：`actspace://192.168.1.20:4317/K7QD-M2XP`。安装脚本和 `actspace-agent pair` 都打印它。地址取默认路由所在网卡的 IP；云服务器的公网 IP 不在网卡上，用 `actspace-agent pair --address 公网IP` 指定，或者粘贴时在桌面端填公网地址（[设计第 4 节](agent-seed-deploy-and-remote-model.md#4-粘贴连接码内网地址)）。
- **SSH 隧道码**：`actspace+ssh://别名:4317/K7QD-M2XP`，`pair --ssh-alias 别名` 在直连码之后多打印一行，两行共用一个配对码；手机端不能用。形式和别名规则见[设计第 3 节](agent-seed-deploy-and-remote-model.md#3-部署命令打印的内容)。
- **配对码缩短**到 8 位（去掉容易看错的 `0 O 1 I L`），10 分钟有效，只能用一次。因为变短了，加一条：同一个配对码输错 5 次作废。按来源限速已经有了。
- 服务器的显示名字默认取主机名，不用填。
- 配对成功后和现在一样：桌面端拿到设备凭据，加密存在本机；服务器只存凭据的哈希。

风险要写明：明文连接下，同一网络里的人能看到凭据和内容。局域网可以接受。服务器在公网时，在加密层做出来之前（V4），用云厂商安全组只放行自己的 IP，或者继续用 SSH 隧道。安装脚本在检测到公网地址时打印这句提醒。

V2 的手机浏览器也走同一个 `ws://` 地址，来源检查放开成 `"*"`、网页用 http 打开、这一版没有推送，见 [Web / PWA 客户端规范（手机端）](../frontend/front-web-pwa客户端规范.md)。

桌面端的添加流程见[设置页规范 §9](../frontend/front-设置页规范.md#9-agent-服务器)：先给出要运行的命令，再粘贴连接码，连接方式（直连 / 走 SSH）在桌面端选（[设计 4a](agent-seed-deploy-and-remote-model.md#4a-在桌面端选连接方式)）。

## 10. 完整 Agent 的远程面板

远程会话现在只有对话。这一版补三个面板，其余不补：

| 面板 | 内容 |
|---|---|
| 子 Agent | 子 Agent 列表和各自的过程 |
| 后台任务 | 后台命令和后台 Agent 的列表、输出、停止 |
| 上下文 | 上下文占用和组成 |

做法：协议加一个读取方法（`sessions.panel`，参数是会话和面板名），返回的数据形状用本机面板已有的类型；变化通知复用已有的 `session-changed` 事件，收到后重新读。停止后台任务走已有的 `tasks.command`。三个面板各自需要哪些字段，细节待补。

## 11. 安装与分发

用户在服务器上只跑一行：

```sh
curl -fsSL <安装脚本地址> | sh
```

| 项 | 做法 |
|---|---|
| 发布 | 发到 npm，一个包（组织名发布时定）。仓库内部的包都打进这一个包里，不逐个发布 |
| 国内下载 | 全部走 npmmirror：包本身、安装脚本（放在包里，用 npmmirror 的「取包内文件」地址）、Node。不依赖 GitHub，不自建下载源。`latest` 可以代替版本号（302 跳到具体版本，跳转缓存 10 分钟）；安装脚本先解析出具体版本号，后面都用带版本号的地址 |
| Node | 脚本下载 Node 22 到 `~/.actspace/runtime/`，只给 ActSpace 用，不动系统里的 Node。版本从 `cdn.npmmirror.com/binaries/node/index.json` 取最新的 v22（镜像的 `latest-v22.x` 别名是旧的，不用），按同目录的 `SHASUMS256.txt` 校验 |
| 沙箱程序 | nono（钉在 0.80.0，上游只在 GitHub 发布，只有 glibc 构建，Alpine 用不了）由我们重新打进 npm 平台子包（linux-x64、linux-arm64），作为可选依赖，npm 自动只装对应平台的。启动时按包路径找到它；现在只认仓库检出目录和 `ACTSPACE_NONO_PATH` |
| Python | 不带。工具里需要时用服务器自己的 `python3` |
| 位置 | 程序和数据都在 `~/.actspace/` 下，命令 `actspace-agent` 链接到 `~/.local/bin/` |
| 默认配置 | 不配模型（手），工作区 `~/workspace`（安装时创建），监听 `0.0.0.0:4317` |
| 开机自启 | 写 systemd 服务并启动。普通用户用用户级服务；linger 没开时先自动开，开不了就打印那一条命令后退出，不半途写服务；root 用系统级服务 |
| 装完打印 | 版本、模式、工作区、连接码 |
| 之后的命令 | `actspace-agent pair`（可加 `--address`、`--ssh-alias`）、`model add`（Anthropic 可加 `--auth-scheme`）、`status`、`devices`、`revoke`、`upgrade`、`uninstall` |
| 搜索 key 等密钥 | 都在服务的 `secrets.json` 里，服务不从环境变量读（见 [SECURITY](../../SECURITY.md)「密钥与环境变量管理」）。模型 key 由 `model add` 或桌面下发写入。安装脚本不建 `~/.actspace/env`，systemd 服务也不用 `EnvironmentFile` |
| 换下载源 | 环境变量 `ACTSPACE_REGISTRY`，默认 npmmirror，海外服务器可以改成 npm 官方 |

现在 `pnpm package:agent-cli` 已经能打出纯 JS 的包（约 18 MB），这一版在它的基础上加发布配置、平台子包和安装脚本。

## 12. 桌面端界面

界面保持轻。方向已选（2026-12-01），已实现的界面用 `?mock=hands` 打开：

| 地方 | 定下来的样子 |
|---|---|
| 添加服务器 | 两步：给出要运行的命令，再粘贴连接码；自动拆出地址，连接方式「直连 / 走 SSH」在这里选。2026-12-09 重新设计，去掉了「手动填写地址」「通过 SSH 隧道」两张表单，见[设置页规范 §9](../frontend/front-设置页规范.md#9-agent-服务器) |
| 设置页「Agent 服务器」 | 一个列表，名字后面跟「手」或「Agent」标签。手这一行有「给本机会话使用」开关；Agent 这一行有「同时当作手」开关（默认关） |
| 手的工具清单 | 默认收起。点「N 个工具」展开，再点收起。只看不改，清单由服务器决定 |
| 新建会话 | 输入框下面和现在一样，不提示手。「运行位置」菜单只列完整 Agent；手不在里面，因为用手的时候会话在本机 |
| 对话里的远端工具行 | 服务器名只在**执行中**挂在行尾，执行完成后淡出。鼠标停在完成的行上，提示「在 ubuntu-dev 上执行」。**失败的行保留服务器名** |
| 远端调用的审批卡 | 等审批时，工具名后面显示服务器名。批完卡片消失：允许就变成一行执行中的工具行，拒绝就变成「已拒绝」行，不带服务器名 |
| 重新打开历史会话 | 成功的远端行不带服务器名，失败的带 |

所以工具行的投影里要带上 `origin`（7.3），界面按「执行中 / 失败」才显示它。

## 13. 要改的地方

| 位置 | 改动 |
|---|---|
| `packages/core/runtime/src/plugin-catalog.ts` | 种子清单；插件清单的 `hand` 声明 |
| `apps/cli/src/runtime-v2/host.ts` | 按种子清单传 `disabledPlugins`；没有模型时不造路由 |
| `packages/host/agent-host` | 配置允许没有模型；去掉 TLS 强制；短配对码和连接码；`host.describe` 新字段；`hand.*` 方法的分发；`sessions.panel` |
| `packages/llm/llm-service` | 零路由启动 |
| 新包 `hand-service`（放在 packages/hand 下） | 手服务：工具清单、手会话、判断、执行、去重、取消 |
| 新包 `tool-remote-hand`（放在 packages/hand 下） | 桌面端代理工具插件 |
| `packages/core/agent`、`packages/core/runtime` | 主 Agent 工具放行规则加「运行时登记的工具」；主 Agent 形态按启用条目裁剪；`bootProfileRuntime` 加 `disabledHostEntries` |
| `packages/context/context-compaction` | 压缩时才找路由 |
| `packages/sandbox/sandbox` | Linux 命令沙箱模板去掉禁写要求、加守护路径；沙箱里跑命令前后的快照、对比、还原 |
| `packages/subagent/subagent` | `explore` 预设加远端只读工具 |
| `packages/web/tool-web`、`agent-host` 的工具端口 | 没有搜索 key 时不注册 `web_search` |
| `packages/util/shared/src/host-protocol` | 新方法、新事件、`host.describe` 的共享类型 |
| `apps/desktop/src/renderer` | 设置页、添加流程、工具行和审批卡的服务器标签、远程会话三个面板 |
| `scripts/` | npm 发布、平台子包、安装脚本 |
| `docs/design-docs/agent-plugin-runtime/agent-host-guide.md` | 实现后按新行为重写启动和配对部分 |

- `apps/cli/src/runtime-v2/host.ts` 为服务装配工具环境和授权范围。

## 14. 核实结果

2026-12-01 读代码和实测核实，结论已写进正文：

| # | 问题 | 结论 | 写在 |
|---|---|---|---|
| 1 | 关掉种子之外的条目，启动会不会失败 | 挂载不失败；但主 Agent 形态有三个必需成员被关，创建主 Agent 会抛错，要按启用条目裁剪；只能用 `disabledPlugins`，不能用组合补丁 | 第 5 节 |
| 2 | 零路由时挂载会不会失败 | `compaction-runtime` 会，改成用时才找路由；其余不会 | 第 6 节 |
| 3 | Host 一侧还有谁依赖模型 | 只有模型服务本身和 `agent-host` 的配置、RPC、CLI 启动代码 | 第 6 节 |
| 4 | npmmirror 能不能用 `latest` | 能，302 跳到具体版本；Node 镜像的 `latest-v22.x` 别名是旧的 | 第 11 节 |
| 5 | 子 Agent 能不能用代理工具 | `general` 和 fork 自动继承；`explore` 要加；子 Agent 不能审批 | 7.2 |
| 6 | nono 在服务器上能不能用 | 文档写 Landlock 要内核 5.13+；**Linux 上命令沙箱整体不可用**（不支持禁写 `.git/hooks`） | 7.4、第 15 节第 13 条 |
| 7 | `web_search` 要什么配置 | 要搜索服务的环境变量 key；没 key 现在也会注册，要改 | 7.1、第 11 节 |

## 15. 决定记录

2026-12-01 用户确认（「按照你的建议来」）。

| # | 问题 | 决定 |
|---|---|---|
| 1–4 | 设计稿四个部分各选哪个方向 | A 一行连接码；甲 一个列表，工具清单可收起；甲 新建会话不提示手；甲 服务器名只在执行中和等审批时显示，完成后淡出，失败行保留 |
| 5 | 代理工具名 | `<前缀>__<原工具名>`，例如 `ubuntu-dev__bash` |
| 6 | 自己长出来的工具算不算手的工具 | 算，规则只有一条 |
| 7 | 服务器权限上限的默认值 | 「默认」：桌面开了完全访问，远端命令仍然进沙箱，出沙箱仍然要问。Linux 的沙箱做法见第 13 条 |
| 8 | 子 Agent 能不能用远端工具 | 能，做法见 7.2。和本机工具一样，子 Agent 里要问的调用会直接失败 |
| 9 | 后台命令完成后要不要通知桌面会话 | 不通知，Agent 用 `task_output` 查 |
| 10 | 手用哪个工作区 | 服务器配置里的工作区，安装时默认 `~/workspace`；桌面端不能改。不用家目录：Linux 沙箱做不到「可写目录里再禁读 `~/.ssh` 等」，家目录当工作区时沙箱起不来（2026-12-02 验收发现）。工作区和禁读路径重叠时 Host 启动就报错 |
| 11 | npm 包名和组织名 | 发布时用户给组织名；发布前用户登录一次 npm |
| 12 | 服务器上怎么看手的调用记录 | 这一版只保证记下来；查看命令以后再加 |
| 13 | Linux 上 `bash` 的沙箱 | B：沙箱不禁写 `.git`，命令跑完检查还原（7.4）。A（这一版不做沙箱）、C（另套一层让系统禁写）不做 |
