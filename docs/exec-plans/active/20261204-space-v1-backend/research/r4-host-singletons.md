# R4：Host / 运行时 / 桌面主进程里「只有一份」的插件和服务

调查范围：只读。仓库 `/Users/wakeup-jin/.herdr/worktrees/actspace-agent/multe-agent-v1`。路径均相对仓库根，行号以当前工作树为准。
口径：「只有一份」= 不由某个 harness 装载、进程级装一次。代码里有三条通道，下面分三张表。

| 通道 | 在哪登记 | 谁读它 |
| --- | --- | --- |
| A. 目录里 `loaders: host` 的行 | `packages/core/runtime/src/plugin-catalog.ts:99-121`，生成 `packages/core/runtime/cordis.yml`（头部注明「生成，勿手改」） | Host 的 Cordis 加载表，启动时各装一次 |
| B. Host 端口表（`actspace.host.*`、`host.*`） | `packages/core/runtime/src/startup/boot.ts:169-227`（`providedHostServices`）+ 桌面 `apps/desktop/src/main/runtime-v2/desktop-host-adapter.ts:103-145` / 命令行 `apps/cli/src/runtime-v2/host-adapter.ts:51-66`、`host.ts:26-35` 传进来的 `hostServices.services` | harness 插件通过「共享服务」读，清单是 `packages/core/runtime/src/harness/default-harness.ts:38-43`（`DEFAULT_HARNESS_SHARED_SERVICES`） |
| C. 不是插件的进程级对象 | `AgentRuntimeService`（`harness/agent-runtime-plugin.ts:38-41`）、`boot.ts` 的进程守卫、桌面主进程 `apps/desktop/src/main/index.ts:47-66` | 总装配和桌面外壳 |

共同原因：Host 一侧的东西当年按「一个进程一个 Agent 运行时、一个 `main` harness」设计，`main` 写死在多处（见 C 表）。

## A. 目录里 `loaders: host` 的行（22 行，`plugin-catalog.ts:99-121`）

「harness 里怎么用」一列的依据：这些服务出现在 `DEFAULT_HARNESS_SHARED_SERVICES`（`default-harness.ts:38-43`）里的，harness 插件能直接取；不在里面的，只有 Host 自己和应用层用。

| 名字 | 位置 | 为什么只有一份 | harness 里的插件怎么用 | 难点 | 建议 |
| --- | --- | --- | --- | --- | --- |
| actspace-runtime | `plugin-catalog.ts:99`；`startup/cordis-entry.ts:15-23` | 把 Host 端口表逐项发布进 Cordis 根（`ctx.provide`） | 间接：所有 `actspace.host.*` 都从它发布 | 端口表是整个进程一张，没有 agent 维度 | 端口表按 Agent 生成一份「视图」：公共端口原样转发，带状态的端口（见 B 表）换成按 Agent 的适配层 |
| session-journal | `:100`；`session/session-journal/src/plugin.ts:28` | 事件编解码注册表，所有启用插件的 codec 在 boot 时汇总（`boot.ts` 的 `discoverPluginCodecs`） | `session.journal` 在共享清单里 | 编解码决定磁盘上日志格式，所有 Agent 的会话共用；`harness-control/README.md` 明确拒绝运行中改事件编解码 | 拆成「全局编解码契约（只追加，不改旧类型）」+「每个 Agent 的行为」。Agent 的插件要新事件类型：走追加，重启生效，写明原因 |
| session-persistence | `:101`；`session/session-persistence/src/plugin.ts` | 会话存储的统一接口，依赖 journal 和 storage | 通过 `session.runtime` 间接用 | 同上，跟磁盘格式绑定 | 保持全局接口；Agent 副本只替换「行为」，不换接口 |
| session-jsonl | `:102`；`session/session-persistence-jsonl/src/plugin.ts:14-27`、`writer-lease.ts:37-82` | 存储根目录是 `<dataRoot>/sessions`；每个会话目录一把 `.writer-lock` 目录锁（`mkdir` 抢占 + 心跳 + 过期回收） | 不直接用（经 session.runtime） | 同一个会话目录只能一个写者；两个 store 实例写同一会话会抢锁，报 `SESSION_WRITER_LOCKED` | 存储实例保持一份，按 `ownerAgentId` 路由；锁本来按会话，不按进程，所以每个 Agent 各装一个存储也不会撞（只要会话不重叠）。不必复制，需要时按 Agent 目录分根 |
| session-projection | `:103`；`session/session-projection/src/plugin.ts:38` | UI 和 Agent 读的状态投影，注册表在 Host（todo 投影等往里注册） | `session.projection` 在共享清单里；tool-todo 的投影是 Host 行 | 投影构建器注册表是全局 Map，没有 agent 维度 | 注册表按 harness id 记「谁注册的」，会话读取时用它所属 Agent 的那一份 |
| session-runtime | `:104`；`core/runtime/src/session/session-plugin.ts:24-46`、`session-controller.ts` | 会话控制器：打开的会话表、清扫、固定（pin）、释放门（release gate） | `session.runtime` 在共享清单里，harness 里很多插件用 | 它本身按 sessionId 分，已经是「全局资源」；难点只是 `acquire("main")` | 保持一份，不复制。解耦点在上层：按会话归属取 harness |
| session-checkpoint-policy | `:105`；`session/session-checkpoint-policy/src/plugin.ts:15` | 检查点策略，Host 级屏障 | `session.checkpoint` 在共享清单里 | 无状态，难点小 | 可直接做成按 Agent 的副本（纯行为） |
| llm-service | `:106`（`loaders: host + harness`）；`llm/llm-service/src/plugin.ts:7`、`service.ts:157` | 路由表和凭据来自 Host 端口 `actspace.host.llm`；同时每个 harness 里也有一份（目录唯一同时两边的行） | `actspace.host.llm`、`llm.auxiliary-requests` | 路由（桌面里 `default`/`utility`/`auto-review` 三条，`desktop-host-adapter.ts:113-137`）绑在设置里的模型表上，不是 Agent 的 | 已有「全局资源 + 每 harness 一份」的形态，是现成样板。Agent 的模型放 `agent.json`，用「路由 id → 模型」映射，不改适配器 |
| todo-projection | `:107`；`todo/tool-todo/src/projection-plugin.ts` | 往 session.projection 注册待办视图 | 无（UI 用） | 只是注册，靠 Host 一侧的注册表 | 随投影注册表按 Agent 记名，按 harness 装即可 |
| core-agent（agent.registry） | `:108`；`core/agent/src/plugin.ts:8-10`、`registry.ts:8`（`#agents` Map） | 实时 Agent 身份与作用域登记，键是运行中的 `main:<sessionId>` | `agent.registry` 在共享清单里；子智能体、工具插件都读 | 登记的是「会话里的运行实例」，不是名册 Agent；两个 id 容易混（02 号文档 §2 已说明） | 保持一份实例登记表；名册另建 `roster`，不要往这里塞 |
| context-texts | `:109`；`context/context-texts/src/registry.ts:12-13、18-35、38-45、64-67` | 文本登记表：`register` 同 id 取最后一个（`.at(-1)`）；`registerBundles` 只认最后一个批次 | `context.texts` 在共享清单里；context-files 往里登记包文本（`context-files/src/plugin.ts:13-16`），compaction、disclosure 等登记默认文本 | **最大的冲突点**：多个 Agent 各有自己的 `context/` 文本包时，「最后一个批次生效」会互相覆盖 | 必须改成按 Agent 分：每个 harness 一个注册表实例（Host 里 `Map<agentId, ContextTextRegistry>`），或读取时带 agentId 过滤批次 |
| agent-runtime | `:110`；`harness/agent-runtime-plugin.ts:38-41、172-183、261-263` | 进程里的执行总管：`runs`、`subagents`、`backgroundTasks`、`harnesses`（见 C 表） | `actspace.host.agent` 端口 + `actspace.host.subagents` / `actspace.host.background-tasks` 的后端 | 一个对象管所有 harness 的生命周期 | 见 C 表。拆成「公共调度 + 每 Agent 的 harness 句柄」 |
| hand-service | `:111`；`hand/hand-service/src/plugin.ts:44-45`、`service.ts:284` | 服务器把工具交给连上来的桌面端；只在远程 Host（`options.hand`）里启用 | 无（`handExcluded` 标记哪些工具不交出，`plugin-catalog.ts:142、155、158、159`） | 它按连接的设备分，不是按 Agent | 保持全局；要让某个 Agent 有自己对外的手，可按 Agent 过滤交出的工具 |
| headless-runner | `:112`；`host/headless/src/plugin.ts:15`、`runner.ts:37` | 命令行一次性运行入口；桌面默认 `enabled:false`（`boot.ts:184`） | 无 | 进程级一次性任务 | 保持全局，不需要复制 |
| agent-host | `:113`；`host/agent-host/src/plugin.ts:7-9` | 远程 Host 的应用操作入口，只有给了 `actspace.host.remote` 才起 | 无 | 同桌面接线，只是外壳 | 保持全局 |
| desktop-app | `:114`；`host/desktop-app/src/plugin.ts:13-17` | 桌面接线，没有 `actspace.host.desktop` 就休眠 | 无 | 外壳 | 保持全局 |
| english-learning | `:115`；`english-learning/english-learning/src/plugin.ts:13-16` | 要桌面语音端口 `actspace.host.speech`；往全局文本登记表里登记 | 无 | 受 context-texts 全局表影响 | 这是 Host 行里最容易搬进 harness 的一个：能力部分（语音端口）留 Host，行为部分按 harness 装 |
| side-chat | `:116`；`side-chat/side-chat/src/plugin.ts:55-58` | 侧边对话，往全局文本表里登记 | 无 | 同上 | 同上，按 harness 装 |
| session-transcript | `:117`；`session/session-transcript/src/plugin.ts:290-293` | 每轮结束写 Markdown；读 `session.storage` | 工具通过它读历史（共享清单未列，但 02 号文档 §7 要按 Agent 控制读权限） | 读权限要按 Agent，现在是全局 | 保持服务，加「按 ownerAgentId 过滤」的读取适配层 |
| stats-read-model | `:118`；`stats/stats-read-model/src/plugin.ts:20-33` | SQLite 读取模型 + worker 线程，数据在 `<dataRoot>` 下，全局读所有会话 | `stats.read-model` 在共享清单里（`stats-query` 工具） | 单文件库，不适合每 Agent 一份 | 保持一份，按 `ownerAgentId` 过滤查询；Agent 的工具副本只能看自己的 |
| harness-evaluation | `:119`；`harness-evolution/harness-evaluation/src/plugin.ts:22-26` | 用 Harbor 评估候选版本；数据 `harness/evolution/` | 无（走 `HARNESS_EVALUATION` 服务，`agent-runtime-plugin.ts:28`） | 评估目录和基线是全局的 | 评估目录按 `agents/<agentId>/` 分子目录 |
| harness-engineer | `:120`；`harness-evolution/harness-engineer/src/plugin.ts:52-54` | 调度 Harness 工程师；自进化页服务 | 无 | 状态文件 `harness/evolution/state.json` 全局 | 同上，按 Agent 分状态 |
| harness-engineer-prompt | `:121`；`.../prompt-plugin.ts:52-55` | 只给工程师会话加系统提示词，往全局文本表登记 | 无 | 同 context-texts | 随文本表按 Agent 分 |

## B. Host 端口表里的服务（不是目录行，没有 manifest）

| 名字 | 位置 | 为什么只有一份 | harness 里的插件怎么用 | 难点 | 建议 |
| --- | --- | --- | --- | --- | --- |
| 模型列表 `actspace.host.models` | `boot.ts:188`；桌面 `desktop-host-adapter.ts:111`、`model-port.ts`；命令行 `host-adapter.ts:54`、`host.ts:29` | 数据来自设置里的模型表和连接 | subagent 工具列模型、选模型（`SubagentManager.models`，`agent-runtime-plugin.ts:117`） | 单例是「设置」，不是进程资源 | 保持一份，加按 Agent 的「默认模型」解析（02 号文档 §4 已定模型放 `agent.json`） |
| 模型连接 `actspace.host.model-connection` | `desktop-host-adapter.ts:112`；`harness-evaluation/src/plugin.ts:24` | 同上；含密钥 | harness-evaluation 用它解析默认模型 | 密钥不能分发给 Agent 副本 | 保持全局，只暴露「解析」接口，不暴露密钥 |
| LLM 路由与凭据 `actspace.host.llm` | `desktop-host-adapter.ts:113-137`；`credential-resolver.ts`；`llm-adapter.ts` | 凭据解析器 + 三条路由绑设置 | llm-service（Host 与每个 harness 里各一份） | 同上 | 全局资源，已是适配层形态 |
| 审批 `host.approval` / `toolEnvironment.approvalBroker` | `desktop-host-adapter.ts:98、108`；`runtime-v2/approval-broker.ts:5`；`apps/desktop/src/main/approval-registry.ts:35-36`（`pending` Map） | 弹卡片要走一个渲染窗口，待审批表按进程 | `tools-approval` / `auto-review` 是 harness 插件，但通过 `ToolPreparedEnvironment.approvalBroker` 发请求（`core/tool-runtime/src/prepared-execution.ts:295、406、448`）；`agent-factory-plugin.ts:256` 还会包一层预算 | 审批请求要带「是哪个 Agent」，界面才能显示；现在请求里只有 sessionId、agentRunId | 全局资源（弹窗）+ 每 Agent 的适配层：适配层给请求加 `ownerAgentId`，并按 Agent 记「本会话已批准」 |
| 沙箱端口 `actspace.host.sandbox` | `boot.ts:186`；`desktop-host-adapter.ts` 经 `tool-host-services.ts:14`；`sandbox/sandbox/src/node-ports.ts:10-20` | 无状态，只是 `spawn` / `run` + nono 路径 + `secretsPath` | `sandbox`、`sandbox-nono`、`sandbox-seatbelt` 本来就是 harness 插件（`plugin-catalog.ts:125-127`，`admitOnHost:true`） | 难点不在单例，在信任边界：`sandbox/src/plugin.ts:7-10` 禁止候选组合改沙箱配置，Agent 若有自己的副本，副本不能把沙箱关掉 | 端口保持一份（纯函数）。Agent 副本沿用现在的「配置只能来自 Host 端口」规则；改行为走审批 |
| 文件系统 / 进程授权 `actspace.host.filesystem`、`.process` | `tool-host-services.ts:16-17`；`core/runtime/src/startup/host-services.ts:36-47`（`lifetime` 资源拥有者）；`FilesystemHostGrant`、`ProcessHostGrant` | 一个工作区根 + tmp 根 + 随包 Python；`lifetime` 在 Host 关闭时统一清理 | `tool-fs-*`、`tool-shell`（harness 插件，`admitOnHost`） | `workspaceRoot` 现在是整个 Host 一个；Agent 在不同工作区要各自的授权 | 授权本来就是「Host 给的授权单」，按 Agent 各发一张即可；`lifetime` 保持 Host 持有 |
| 工具端口：web / deep-search / document / image-generation / image-inspection / remote-hand | `tool-host-services.ts:18-43`；命令行 `agent-host/src/node-ports/tool-host-services.ts:51-56` | 端口工厂 `createPorts` 带设置读取（密钥、可用性），文档解析缓存「每个 harness 一个」 | 对应的 harness 工具插件 | 已经是「每个 harness 调一次 `createPorts`」，没有进程级状态（文档缓存除外，本来就按 harness） | 已满足「全局设置 + 每 harness 一份端口」，复制副本不需要改 |
| 浏览器 `actspace.host.tools.browser` / `host.browser` | `desktop-host-adapter.ts:57、109`；`runtime-v2/browser-capability.ts`；`apps/desktop/src/main/browser-bridge-service.ts:146-151`（`agent-browser-bridge.sock`）、`:283-301` | 一个 Chrome 扩展 ↔ 一个 unix socket；`runtime-registry.ts:118-146` 轮询并重配 | `tool-browser`（harness 插件，默认关） | 外部单例：一个浏览器、一个 socket。多个 Agent 同时操作同一个浏览器会抢标签页 | 全局资源保持一份；适配层给每个 Agent 一个标签页分组，用 `endTurn`（`runtime-registry.ts:689`）按 sessionId 清理 |
| 提示词端口 `actspace.host.prompt` | `boot.ts:181`；`desktop-host-adapter.ts:140`；`context/prompt/src/plugin.ts:12-34` | 用户级 `AGENTS.md`、`skills/`、`prompts/` 是 `<dataRoot>` 下全局的 | `prompt-runtime`、`context-rules`、`context-skills` | 数据本来就是用户全局的；Agent 要有自己的规则和 Skill（`context/`）要叠在它上面 | 全局来源 + 每 Agent 叠加层（02 号文档 §3 的 `agents/<agentId>/context/`） |
| 子智能体 `actspace.host.subagents` | `boot.ts:171-175`、`createSubagentHost`（`boot.ts:368` 起） | 是一层转发，后端是 `AgentRuntimeService.subagents` | `tool-subagent`、`subagent-codex`、`subagent-claude-code` | 转发的目标是进程里唯一的 `SubagentManager` | 管理器已按 sessionId 分状态，保持一份即可；`acquireRun` 要用会话所属 Agent 的 harness（`agent-runtime-plugin.ts:86`） |
| 后台任务 `actspace.host.background-tasks` | `boot.ts:176-180`；`background-tasks/background-tasks/src/registry.ts:36-37、240-256` | 一个 `BackgroundTaskRegistry`，`Map` 键是 taskId，列表按 sessionId 取 | `tool-shell`、`tool-background-tasks`、`context-background-tasks` | 键已含 session，复制副本没有冲突 | 保持一份。副本不需要自己的登记表，只要不绕开它 |
| 会话编解码 `SESSION_CODEC_HOST_PORT_ID` | `boot.ts:182`（`pluginCodecs`） | boot 时一次性汇总 | session-journal | 同 A 表 | 同 A 表 |
| 会话 Host 配置 `actspace.host.session` | `boot.ts:134-142、183`（`runtimeHost`）；`session-plugin.ts:14-22` | 数据目录、运行时 id、`agentForm`（主 Agent 的工具清单）、渲染白名单 | 共享清单里；许多插件取 `dataRoot` | `agentForm` 是整个进程一个，在 boot 时按 `disabledHarnessEntries` 裁出（`boot.ts:149`、`main-agent-form.ts:28-33`） | 表单按 Agent 算：每个 Agent 的 harness.yml 启用的包决定它自己的表单 |
| Agent 运行时端口 `actspace.host.agent` | `boot.ts:198-227`；`agent-host-port.ts:62-84` | 带 `installation`、`pluginEdits`、`pluginEditRoots`、`launch`、`pinnedHarness`、`observeHarnessMount` 等，全是「这一个 main」 | agent-factory 和默认 harness | 一堆字段里混着公共和「这个 Agent 的」 | 拆开：公共部分（installation、diagnostic）留着，`launch`、`pinnedHarness`、`pluginEdits` 按 Agent 一份 |
| 其他 | `actspace.host.chat-settings`（`desktop-host-adapter.ts:107`）、`actspace.host.speech`、`actspace.host.desktop`、`actspace.host.remote`、`host.artifacts`（`DesktopArtifactStore`，`:75`）、`actspace.host.headless`（`boot.ts:184`） | 设置读取、外壳标记、产物库按 sessionId 分 | 压缩阈值、桌面标记等 | 无冲突 | 保持全局 |

仓库里没有 MCP 的实现（`packages`、`apps` 下没有 mcp 相关源文件，只有资源监控和一个界面 mock 里出现这个词），所以没有 MCP 条目。

## C. 不是插件的进程级对象和硬编码

| 名字 | 位置 | 为什么只有一份 | 难点 | 建议 |
| --- | --- | --- | --- | --- |
| 进程独占守卫 `runtimeClaimed` | `core/runtime/src/startup/boot.ts:42、100-105、267、360-364` | 一个进程只能启一个运行时，第二次抛 `RuntimeProfileConflictError` | 阻止同进程里再起一套 Host | 不动它：Agent 的 harness 是同一个运行时里的另一套 harness，不是另一个运行时 |
| `AgentRuntimeService.harnesses`（`HarnessControl`） | `harness/agent-runtime-plugin.ts:41、172-183`；`harness-control/src/service.ts:24、83、91、106、137-151、168、209-218` | 只有一个 `HarnessControl`，`"main"` 在 service.ts 里写死（`HarnessGenerations` 本身支持多个 id） | 状态文件 `harness/state/selections.jsonl`、`harness/artifacts` 都是全局一份（`home-layout.ts:31-34`） | 按 harness id 装多套，状态文件按 Agent 分（02 号文档 §9 已列）。生成、租约、空闲都按 id |
| `ManagedRuns` 写死 `main` | `harness/managed-runs.ts:39、48、61` | 每轮开始取 `acquire("main")` | 这是「按会话归属取 harness」的接缝 | 改成按 `ownerAgentId` 解析（02 号文档 §4） |
| `SubagentManager` | `agent-runtime-plugin.ts:82-129` | 一个管理器，状态按 sessionId 分，`acquireRun` 取父会话所在 harness | 子智能体要继承 Agent 的 harness | 保持一份，已经按会话取租约 |
| `BackgroundTaskRegistry` | `agent-runtime-plugin.ts:70` | 见 B 表 | 无 | 保持一份 |
| `EvolutionApproval` / `pluginEdits` / `PluginEditRoots` | `agent-runtime-plugin.ts:137、147-170`；`harness-evolution/plugin-manager/src/roots.ts:14-26`；`boot.ts:168、206` | 自写插件仓库 `harness/repo` 是一个 git 仓库，`harness.yml` 一份；`PluginEditRoots` 是一张可写目录表 | 02 号文档 §3 要拆成 `agents/<agentId>/harness.yml`；roots 表要按 Agent | 仓库保持一个，按 Agent 目录分；`PluginEditRoots` 每个 Agent 一张 |
| 启动器选择 + `hostPatch` | `core/runtime/src/startup/launch.ts:29-170`；`profiles/host-selection.ts:19-40`；`profiles/composition.ts:80-120` | 启动器只读一份已批准状态（`readApprovedState(dataRoot)`）；Host 行可以被一个**全局**的 `hostPatch` 替换（`replace` / `disable` / `replace-config`，不能 `insert`），改完要重启 | 这是现在「改整个应用共用的插件」的唯一路径，范围是全局 | 保留这个机制做「重启生效」的底座，但 `hostPatch` 改成按 Agent 的补丁，并且 Host 行不再替换，而是在 Agent 的 harness 里装副本（要继续解耦，见 §E） |
| 插件开关与设置 | `apps/desktop/src/main/plugins/plugin-switches.ts:13-41`；`index.ts:218-226、260-266`；`desktop-host-adapter.ts:76-82、163` | 启动时读一次 `settings.tools.plugins`，改了要重启；`customPluginsDisabled` 也一样 | 开关是应用级 | 02 号文档 §5 已定：这两项保持全局，对所有 Agent 生效 |
| 桌面主进程服务 | `apps/desktop/src/main/index.ts:47-66、211-216、232-253` | `SettingsService`、`ModelStoreService`、`ModelRuntimeService`、`ProviderNetworkService`、`BrowserBridgeService`、`PythonRuntimeService`、`LocalUpdateService`、`RemoteHostRegistry`、`RemoteHandDirectory` 各一个 | 都是用户级设置或外部资源 | 保持全局，不做每 Agent 副本 |
| 桌面 `DesktopRuntimeRegistry` | `apps/desktop/src/main/runtime-v2/runtime-registry.ts:68`；`index.ts:254` | 桌面端与运行时之间唯一入口（创建会话、任务命令、浏览器重配等） | 所有 IPC 都经过它 | 保持一个，新增 `ownerAgentId` 参数 |
| 远程 Host 壳 | `packages/host/agent-host/src/bootstrap.ts:44-47、72-80`、`admin.ts:17`、`auth.ts` | 管理锁 + 监听端口 + 设备配对，进程级 | 端口、锁天然唯一 | 保持全局，不复制 |
| 统计记录器 | `boot.ts:166`（`HarnessStats`）；`harness-evolution/harness-stats/src/recorder.ts:32` | 一个记录器，挂载观察按 harness 挂（`observeMount`） | 无 | 已按 harness 记，保持一份 |

## D. 单例资源盘点：哪些复制了会撞

| 资源 | 类型 | 冲突点 | 处理 |
| --- | --- | --- | --- |
| 进程守卫 `runtimeClaimed` | 进程全局变量 | 同进程起第二个运行时会抛错 | 不起第二个运行时 |
| 会话写锁 `.writer-lock` | 文件锁（每会话目录） | 同一会话两个写者 | 按会话路由，不按 Agent 复制存储 |
| 浏览器 socket `agent-browser-bridge.sock` | 外部 unix socket | 一个浏览器一个 socket，多 Agent 抢标签页 | 全局资源 + 按 Agent 的标签页分组 |
| 远程 Host 的监听端口、管理锁 | TCP 端口、文件锁 | 起第二个 Host 会端口冲突 | 不复制 |
| 全局文本登记表（`registerBundles` 取最后一个批次、同 id 取最后一个） | 内存里的共享可变登记表 | 多个 Agent 的 `context/` 互相覆盖 | 每 Agent 一张表（最需要先改） |
| 自写插件仓库的 `harness.yml`、`harness/state/selections.jsonl`、`harness/artifacts` | 磁盘上的全局状态文件 | 多 Agent 写同一份 | 按 `agents/<agentId>/` 分 |
| 投影、codec 登记表 | 内存里的共享可变登记表 | 会按「谁注册」去重失败 | 登记时带 harness id |
| nono 沙箱二进制 | 只读资源路径 | 无（不是单例资源，是同一个文件） | 无 |
| 审批待办表（`approval-registry.ts:36`） | 进程内 Map | 请求不带 Agent，界面分不出来 | 适配层加 `ownerAgentId` |
| 统计读取模型 SQLite | 单文件库 + worker | 每 Agent 一份库会重复读所有会话 | 保持一份，查询按 Agent 过滤 |

## E. 插件目录和元数据里有没有「会话侧 / Host 侧」字段

有两处，含义不同：

1. **目录行字段 `loaders`**（`plugin-catalog.ts:59-68`）：`"host" | "harness"` 的数组，真正决定在哪里装。`llm-service` 是 `["host","harness"]`（`:106`）。`hostCatalogIds()`（`profiles/composition.ts:67-69`）按它取 Host 行；`isHarnessToolPlugin`、`harnessEntriesOffByDefault`、`harnessEntriesMissingHostCapabilities`（`plugin-catalog.ts:184-233`）按它筛 harness 行；`admitOnHost`（`:73`）表示 harness 行的 manifest 也要被 Host 组合准入做能力检查（沙箱、文件、web、shell 等）。
2. **manifest 的 `display.scope`**（`composition/cordis-adapter/src/manifest.ts:11-13、58`）：`"global" | "session"`，只用来在「扩展 › 插件」页里分栏，校验时只接受这两个值。**界面并不直接用它**：`apps/desktop/src/main/plugins/plugins-ipc.ts:65` 写的是 `entry.loaders.includes("host") ? "global" : display.scope`，也就是 Host 行一律显示成全局。两个字段会不一致：例如 `hand-service` 标 `global` 且是 Host 行；`tool-remote-hand` 标 `session` 且是 harness 行；`subagent`（管理器）标 `global` 但不是目录行（库）。
3. 还有**服务定义的 `scope`**（`composition/cordis-adapter/src/service-contract.ts:67、102`）：`"root" | "agent" | "session" | "invocation"`，默认 `root`，是服务生命周期的描述，不决定装在哪。
4. 另外 harness 仓库的补丁分「Host 侧 / harness 侧」：`harness-repo/src/composition.ts:63-79、136-144` 把自写插件拆成 `harness` 和 `host` 两个补丁，`ChangedEntry.side` 取值 `"harness" | "host"`（`:268`），`composition.ts:373` 对 Host 侧一律判「重启应用后加载」。
5. 没有「这个条目需要装几份 / 能不能每 Agent 一份」的字段，也没有「依赖哪些全局资源」的声明（只有 `injects` 和 `host.required` 能力名）。

## F. 解耦建议（按类，不是按条目）

用户已定「所有插件都能改」，所以下面都不写「不能改」，写要拆成什么。

1. **纯行为、没有共享状态的 Host 行 → 直接按 harness 装**：`session-checkpoint-policy`、`todo-projection`、`english-learning`、`side-chat`、`harness-engineer-prompt`。它们只是往某个 Host 注册表里登记东西；先把注册表加上 harness id，再把这些行挪到 `loaders: harness`（或同时两边，像 `llm-service`）。
2. **带共享登记表的 → 先把登记表改成「按 agentId 分」，再谈复制**：`context-texts`（最先做，`registry.ts:12-13、64-67` 的「最后一个批次生效」）、`session-projection`、`PluginEditRoots`、`agent.registry`（保持实例登记，名册另建）。
3. **全局资源 + 每 Agent 适配层**：审批、模型连接与路由、浏览器、提示词端口、文件系统/进程授权、工具端口。资源保持一份，适配层加 `ownerAgentId`，密钥、socket、弹窗都留在全局。工具端口 `createPorts` 已经是每 harness 一次，不用动。
4. **引擎和磁盘契约 → 不复制引擎，复制「行为」**：`session-journal`（codec）、`session-persistence(-jsonl)`、`session-runtime`、`stats-read-model`。拆成「全局契约/存储 + 按 Agent 路由」。Agent 想要不同行为（例如检查点策略、读历史的规则）走适配层或副本行为插件，事件类型要增加就走「只追加」的 codec 并重启。
5. **总装配**：`AgentRuntimeService` 保持一个公共调度；`HarnessControl` 从写死 `main` 改成 `Map<agentId, harness>`，状态文件按 `agents/<agentId>/`；`ManagedRuns` 三处 `"main"` 改按 `ownerAgentId` 解析。这三项已经在 02 号文档 §9 列出。
6. **取代全局 `hostPatch`**：现在改 Host 行只能走全局 `hostPatch`，范围是整个应用，重启生效（`profiles/composition.ts:76-94`、`composition.ts:373`）。按用户的决定改成：Host 行里能搬的（上面第 1、2 类）搬进 harness，之后复制一份就是普通的「改 harness 里的包」；搬不动的（第 4 类）用适配层；`hostPatch` 机制只留给第 4 类的「追加 codec」。
7. **元数据要补的字段**：目录行加一个「依赖的全局资源」和「是否按 Agent 装载」的声明（`loaders` 之外），让插件页能显示每个插件现在是全局一份还是每 Agent 一份，并且让 `display.scope` 不再被 `plugins-ipc.ts:65` 覆盖。

## G. 依据与未验证部分

- 以上行号均来自本次阅读；没有跑测试，没有改任何仓库文件。
- 没有逐个打开所有 harness 插件核对它们读了哪些 Host 服务；「harness 里怎么用」以 `DEFAULT_HARNESS_SHARED_SERVICES`（`default-harness.ts:38-43`）和 `injects` 为准。
- `hand-service` 内部的 `HandHarness`（`hand/hand-service/src/service.ts:284` 附近）是否也写死了 `main`，没有深入看。
- `session-transcript` 的读权限现状只看了插件入口，没有读 `render.ts`。
