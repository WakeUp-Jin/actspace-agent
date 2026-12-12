# 服务边界 V1 服务独立 — 执行过程

## 基本信息

- **关联计划**　[V1 服务独立](../../exec-plans/active/20261212-service-boundary-v1/README.md)。前置验证见 [P0](../../exec-plans/active/20261212-service-boundary-p0-verify.md)。
- **执行模式**　夜间，按包编排。分支 `refactor/server-desktop-boundary`。
- **开始时间**　2026-12-12 15:11（北京时间，按 V1 放行记录）。下文一并记入此前的 P0 验证。
- **结束时间**　执行中。服务端已实现，B、C、D 正在独立复验。桌面主进程尚未切换，E 未开始。

## 执行时间线

### 步骤 1　2026-12-12　P0 验证四个前提

三位执行者在 `tmp/service-boundary-p0/` 下分目录运行。表中路径相对该目录。本机复验从仓库根目录运行 `node tmp/service-boundary-p0/<脚本名>`。P0 只写临时原型和证据。设计和计划的更新见 `c24a4bd5`、`91659b9c`。

| 实验和文件 | 实测结果 | 原型和后续 |
| --- | --- | --- |
| 1 启动。`start.mjs`，`exp1/report.md` | 两轮各 273 项断言、2 项失败，均退出 1。两种进程都能握手、运行 SQLite 统计线程和随包的 esbuild。父应用在就绪前后退出，`utilityProcess` 都留下 Host 锁。接任务后还留下会话锁，缺中断记录。内置 Node 能释放锁、记中断 | 只用 `ELECTRON_RUN_AS_NODE=1` 和 Node IPC。先监听断开，再装配，退出逆序释放。模拟清理卡住时，服务 15 秒、应用 35 秒从同一次退出算。最小组合独立恢复只验了原型 |
| 2 会话。`space.mjs`，`exp23/report.md` | 双 Host 实测不通过，退出 1。普通会话隔离正常。本机成员四次操作都误走 Desk，返回 `NOT_MEMBER`。甲运行时乙排队，甲读到乙的上下文 | 按会话选工具、按运行中的任务取回程的原型通过。D 接完整调用并复验 |
| 3 恢复。`recover.mjs`，`exp23/report.md` | 原生 `wake({resumePaused:true})` 仍跳过非空队列，普通提交把甲排在乙后。第三轮恢复原型和核账均退出 0。组件 901 项、双 Host 1,497 项，共 2,398 项断言、372 次进程中止 | 原型先续甲再跑乙，两份结果各计一次用量，四封信各领一次。补投取消通知、离线归档丢确认、叫醒内部中止都已复验。接管调度、切换、归档同步和收据仍由脚本提供 |
| 4 观察和审批。`watch.mjs`，`exp4/report.md` | 编排方补跑后通过，退出 0。组件和回环 WebSocket 各 182 项，共 364 项断言。直传来源的 `epoch` 会丢掉转发增量。分开入口和来源后两端都收到。两台设备同时答只存一个决定，换工具后旧答复失效 | 订阅映射、版本收据、判断编号用原型。回环复验结果见 `exp4/run-mv3oUl/result.json` |

**放行依据**　P0 实测复现了旧实现的缺口，也排除了工具进程。选定方案的原型通过后，编排方放行 V1。正式实现仍需各包复验。

### 步骤 2　2026-12-12 15:28　A 交付首轮共享契约

交接报告为 `tmp/service-boundary/v1-a-report.md`。提交 `5ee4aaa3` 只涉及 `packages/util/shared` 下 24 个文件。渲染进程入口和通道不变。下列结果只覆盖共享契约。

| 包内位置 | 交付 |
| --- | --- |
| `src/desktop-bridge/contract.ts`、`routes.ts` | `desktopBridgeRoutes` 覆盖 29 组、226 项。137 项同名调用，29 项由适配器翻译，23 项拆开做，20 项留在 Electron，2 项只在预加载层，13 项接 Host 主题，2 项接会话主题 |
| `src/host-protocol/` | 原 41 个方法去掉 `host.setModel`，保留 40 个，新增 168 个，共 208 个。定义具名参数、结果、登记策略，以及启动、设备、恢复、事件、转发、设置和传输类型 |
| `src/runtime-v2/`、`src/ipc/` | 支持模型连接编号和清除选择。日志用 `session/model-set`，快照用 `modelSelection`。同步名册和模型相关的桥类型 |
| `contract-tests/host-protocol.types.ts`、`src/test/service-boundary.test.ts`、包配置及 README | 增加全表类型检查、编译反例和 9 个运行时用例。类型检查覆盖测试，发布构建排除测试 |

#### A 首轮的七项决定（第二轮更新见步骤 4）

1. **方法表。** 保留 `HOST_METHODS`，只从 `HOST_METHOD_SPECS` 生成。协议层检查方法名和请求外壳。全局插件按方法名登记一次，负责验参并提供能力版本。`bridge` 复用桥签名，`rpc` 单列签名。无参用空对象，标量按 `field` 包装，配置写带 `expectedRevision`。
2. **握手和进程控制。** 握手、事件、模型方法有不兼容改动，协议升到 `actspace-host/2`。双方报程序版本和实际能力版本。缺能力回 `MISSING_CAPABILITY`。Node IPC 用 `DesktopHostStart` 和 `DesktopHostStartupResult`，本机用 `auth.local` 认证。恢复走 `recovery.status`、`recovery.disable`、`recovery.rollback` 和 `host.restart`。正常退出用 `host.shutdown`。替换只交本机 HostAdmin 核对 `HostReplacementRequest`。
3. **转发。** `hosts.call` 只转一跳，按目标方法约束参数和结果。订阅按连接、编号和代次隔离，撤订带代次。外层用入口握手的 `epoch`。仅在 `sourceHostId` 和 `sourceEpoch` 相同时比较原 `cursor`，允许跳号。重连换代，先取快照和输出起点。首轮 `HostEvent` 用于校验前输入，发布用 `HostNotification`。第二轮已统一类型。
4. **会话和图片。** 桥的 `sessions.setObserved` 按集合差调用 `observe`、`unobserve` 和 `output`。进度走 `live`，快照含待审批项。侧边对话按 `parentSessionId` 取组合，Desk 回程带任务编号。会话图片按制品编号读，25 MiB 分 100 块，每块 256 KiB。普通上传仍限 20 MiB。
5. **英语试听。** `englishLearning.previewSpeech` 入队即回状态。服务保管密钥、合成语音。试听和朗读只向所属连接发 `speechReady`。客户端用 `readSpeech` 分块取 MP3，验摘要、播放，再用 `finishSpeech` 回报。停止时两边都停，完成、超时或断开后释放音频。
6. **设置。** `SETTINGS_OWNERS` 划分 V4 全部 29 项。客户端管 `general` 下的 `performanceMonitoring`、`showTurnCodeChanges`、`simplifyThinking`、`englishLearning`（只记上次选择）、`shortcuts`，以及 `tools.showFileChangeStats`、`activity.usage`。其余 22 项归服务。主题、缩放、强调色在 V4 外，归客户端。两边各有版本，`SettingsSaveResults` 分别记结果。写服务设置取目标版本，冲突后重读。
7. **名册和模型。** `agents.list` 用 `scope: "published"` 取可公布的实例。桌面过滤默认记录，编号由 C 定。桥的 `hosts.setModel` 交入口 `modelConnections.applyRemote` 按目标版本热更新，只报 `write` 阶段。模型省略时保持，传 `null` 时清除。

#### A 的验证

以下为 A 在新建的 `ACTSPACE_HOME` 和 `ACTSPACE_DESKTOP_DATA_DIR` 下报告的结果。前三项是计划要求的检查。

| 命令 | 结果 |
| --- | --- |
| `pnpm --filter @actspace/shared typecheck` | 通过。`--listFilesOnly` 确认包括编译期用例，覆盖参数与结果错配、缺版本、混写设置、缺来源或代次和递归转发 |
| `pnpm --filter @actspace/shared test` | 通过。48 个文件、477 个用例。Vite 提示现有 CommonJS 配置将来与原生加载器的兼容问题 |
| `pnpm check:ipc-channels` | 通过。201 个调用、4 个发送、19 个事件共 224 个通道。另有 2 个预加载层本地成员。226 个键无遗漏，通道无重名 |
| `pnpm --filter @actspace/shared exec tsc -p tsconfig.json` | 通过。读取产物得到 208 个方法、226 条路由和 7 个客户端字段、22 个服务字段 |
| `git diff --check -- packages/util/shared`、`pnpm exec biome lint` | 通过。无空白错误。Biome 只查本次改动的 23 个 TS 和 JSON 文件 |

### 步骤 3　2026-12-12　首轮分工与交接

首轮共享包冻结。缺字段时把文件、类型、原因和改动要求记入 `tmp/service-boundary/contract-requests.md`，由编排方交 A 处理。下表保留当时分工，Web 测试范围后续调整见步骤 8。

| 负责人 | 接手范围和检查点 |
| --- | --- |
| B | 接 Host、CLI 的握手、启动令牌、独立恢复、设备、监听、退出和锁替换。去掉旧模型整份写入和重启。设置插件按归属和版本写。更新 Host 与进程测试。**追加 `packages/client/client`**，在 `src/host/client.ts` 和 `client.test.ts` 接程序版本、能力表、本机认证和事件来源校验 |
| C | 先在 `packages/session/session-journal/src/core-codecs.ts` 登记 `session/model-set`，再接保存、清除、投影和恢复。落实默认实例、公布过滤、删除检查、`applyRemote`。续跑排到队首，复验停止、叫醒和统计 |
| D | 在 Host 的 `rpc.ts`、`observation.ts`、`live-output.ts`、`desk.ts` 接登记、订阅、工具进度和任务回程，去掉 `host.setModel` 和旧错误消息解析。接连接插件单跳转发、释放订阅、Space 选路及语音合成和分块 |
| E | 按路由接桌面适配、网关和 IPC 参数检查。合并设置，过滤列表、初值和变更里的默认实例。删整份模型替换、读密钥和等重启路径。接本地播放、系统打开、33 毫秒合并和重连。首轮 Web 例外仅限 `apps/web/src/test/helpers/fake-host.ts` 的协议名常量。第二轮又分配了事件样例，见步骤 8 |

### 步骤 4　2026-12-12 15:46　A 第二轮契约（`7aeaff9f`）

`tmp/service-boundary/v1-a-verify.md` 对首轮 `5ee4aaa3` 的独立结论是**不通过**。三条计划检查虽通过，226 项也无遗漏或重名，方法依赖和错误输入仍有缺口。A 按复验的六项必改、四组建议和 C 的四项请求修订。以下取代步骤 2 对应约定，证据见 `tmp/service-boundary/v1-a-report.md`「第二轮」。首轮复验不能当作对新提交的独立验收。

| 必改项 | 第二轮交付和决定 |
| --- | --- |
| 附件重发 | `tasks.submit` 补 `artifacts.describe/read`。无本机路径时从来源会话读回，核验后重新上传，提交只认 `uploadIds` |
| 右键菜单 | `workspaces.statFile/readTextChunk` 检查范围和整份文件，`copyTextBytes` 上限 2 MiB。`artifacts.resolvePath` 限同机，不转发 |
| Markdown 大请求 | 增加 `beginMarkdownWrite`、`writeMarkdownChunk`、`abortMarkdownWrite`。写入绑定连接和目标，`writeMarkdownFile` 用 `content` 或 `writeId` 二选一。1.5 MiB 拆成六个 256 KiB 块，编码后每帧小于 1 MiB |
| 指定来访实例 | `sessions.create` 可同时带 `agentId` 和 `spaceMember`。服务核对编号、本地来源、全局范围和可运行性，排除导入和外部引擎，默认 `agt_main` |
| 实例和引擎 | 共享 `DEFAULT_AGENT_ID`。名册读取和推送必须算出 `runnable`，落盘不存。补公布和导入范围、`busySessionIds`。引擎分报 `available`、`runnable`、`memberTools`、`approvals` |
| Desk 回程 | `DeskMethodMap` 关联消息、读写看板和收文件的参数与结果。`parseDeskReplyParams` 按 `callId` 从当前设备、任务的有效待办反查原方法，答复方不能改任务或方法 |

四组建议的处理结果如下。

1. 插件按钮的 `app.relaunch` 只调 `host.restart`，应用更新 `updates.start` 留在 Electron。
2. `HostEvent` 与 `HostNotification` 同型。未校验输入用 `unknown`。校验代次、来源、游标和具体载荷。
3. 实际预加载桥、`HostCallHandler` 和登记处理器按目标约束返回值。8 个空回执在线上用 `null`，手的动态值限 JSON。为保持渲染进程局部 mock 可编译，仅其 `DesktopBridge` 视图保留返回值联合。
4. 运行、排队或待续的会话都拦截实例删除。冷读 `sessions.liveOutput` 临时观察，按快照分页，无输出返回 `null`，只撤自己的订阅。

协议仍为 `actspace-host/2`。方法由 208 增至 **213**。Markdown 写入改走适配，桥共 **226** 项，同名 136、翻译 30、拆分 23、Electron 20、预加载 2、Host 事件 13、会话事件 2。

**验证与偏离**　重跑步骤 2 的类型检查、测试、IPC 检查和 tsc 构建均通过。48 文件 497 项通过，224 个 IPC 通道不变。回读产物核对编号、方法、路由和 Desk 解析器。17 文件 lint 和差异检查通过。额外只读检查桌面渲染进程通过，Web 失败，4 个测试文件 8 处旧事件，交接见步骤 8。没有改客户端代码。

### 步骤 5　2026-12-12　B 进程、装配与 HostClient

步骤 5 至 7 并行，合入同一提交 `5b88ed5c`。下列数字是执行者在隔离目录中的自测结果。独立复验仍在进行。

**交付与决定**　详见 `tmp/service-boundary/v1-b-report.md`，附录按 03 第 15.4 节列出 77 个插件的作用域、资源、登记和卸载。

- `apps/cli` 分手动回环、服务器 `--systemd`、桌面 `--desktop --replace`。桌面先监听 IPC 断开，再接令牌和装配。手动停止排空，断管中断。启动资格与数据目录管理锁分开，按真实目录、持有号、PID、启动时间及启动方式判定，不能确认就拒绝替换。一次性运行默认临时目录，持久化和恢复须拿锁。
- `packages/host/agent-host`、`packages/core/runtime` 先装最小组合，再按依赖装业务树。失败逆序释放，保留认证、设备和恢复控制。重建默认 Harness、内置插件、共享模块、依赖图和契约矩阵。
- `packages/settings/settings` 独占设置写入。`host.json` 只管启动，`service-settings.json` 含版本和引用，`secrets.json` 第 2 版按用途分开。校验版本、暂存密钥、原子换引用、切路由、清旧值。CLI 在线走本机管理通道，离线拿目录锁。安装和命令用 `--key-stdin`，移除模型环境密钥和旧 seed-model。
- `packages/client/client` 完成追加分工，接版本、能力、本机认证和事件校验。直连与转发均核对来源、代次和顺序，无效载荷不推进游标。`scripts` 更新安装、打包、校验和测试夹具。

| 验证 | 执行者结果 |
| --- | --- |
| `pnpm --filter @actspace/agent-cli --filter @actspace/agent-host test`、`pnpm test:release-scripts` | Host 33 文件 164 项、CLI 14 文件 41 项、发布脚本 8 项通过。CLI 发布与开发目录测试另有 10、8 项通过 |
| client 构建、类型检查及测试，settings 构建及测试 | client 23 文件 171 通过、1 跳过，settings 6 通过，含并发、权限和换钥中断 |
| `pnpm test:agent-host:process`、`pnpm test:agent-cli:process` | Host 9 通过、1 条件跳过，未模拟磁盘写满。CLI 19 通过 |
| 离线部署、`scripts/verify-service-package.mjs`、`scripts/test/desktop-service.test.mjs` | 下载 0，校验通过。Node 父进程 3 项通过，覆盖就绪前后断管、锁冲突、真实 IPC、回环认证、模型方法、SQLite Worker 和 esbuild |
| 构建和生成物 | 契约矩阵 5 项，桌面依赖图 97 个项目，目录测试 33 个 Host 条目。未跑完整逐插件复制 |

**偏离与遗留**　为使业务树坏掉后仍可恢复，密钥存储作为设置插件的私有组件，由最小组合打开。旧生命周期、回执、A11 和环境密钥用例改验续跑、停止、去重及文件凭证。用 Node 模拟应用父进程，正式应用与签名待 E。

### 步骤 6　2026-12-12　C 实例、模型与重启

**交付与决定**　`tmp/service-boundary/v1-c-report.md` 按 V1-04 的六个缺口列出测试与边界。

- `packages/space/roster` 的 9 个名册方法区分全局、全部、公布、导入。默认 `agt_main` 绑定官方 `main`，不能删或改组合。普通和协调会话默认归它，冷开附属会话跟主会话。已指定的实例消失不自动改归属。删除复查运行、排队及待续会话。
- `packages/session`、`packages/core/runtime` 记录 `session/model-set`，投影为 `modelSelection`。省略保留，`null` 清除。会话、实例、服务依次取值，默认实例共用服务默认。每轮保存实际配置，派生任务继承。续跑权限取更严者，原模型不可用退服务默认，仍不可用则报错。
- `packages/llm/llm-service` 接模型连接管理和远端应用。Host 模型端口一起更新默认、辅助和自动审批路由，已准备的请求保留旧连接。撤销凭证同步下线。引擎探测复用安装和登录判断。
- `packages/core/agent-service` 在接任务、收信和开跑前持久化候选，结局刷盘后按编号移除。`run/restart-candidates.json` 带版本和校验和，异常时重建。Space 就绪后 `agentRuntime.recoverSessions()` 统一核对账本与日志。按中断轮次去重，一次写入原任务引用、队首安排、通知号和尝试序号。实际开跑才计次，连续三次未完成停下。先存停止意图，保留主动暂停。
- 普通和自进化 `plugin_edit_submit` 审批都用 `permission/decided` 记 `deny`、`aborted` 和原因。评估通知进入工程师信箱并刷盘才清来源，失败保留，重投去重。启动统一恢复，运行期叫醒原会话。Space 保留通知协调者，统计只记一次叫醒。子智能体不单独续。
- 可写打开 JSONL 前核摘要、备份、修可恢复的坏尾行，只读不改盘。写锁核对真实目录与进程启动时间。普通及沙箱命令含前台转后台，先写 `run/bash/<随机编号>.json` 再放行。macOS、Linux、Windows 分别用 `ps`、`/proc` 和时钟频率、`StartTime`。身份不明不强杀、不抢活锁，不重放命令。
- `packages/server-agent/remote-runner` 先刷盘再发，断线按原提交号查询，确认未收才原号补交。其余情况跟踪原任务和续跑或等查询结果。

**验证**　`pnpm --filter @actspace/agent-service --filter @actspace/runtime --filter "./packages/session/*" --filter @actspace/roster --filter @actspace/remote-runner test` 单独复跑 12 包 810 项通过，Runtime 296、agent-service 112、session 335、名册 49、代理 18。构建 21 包、类型检查 23 包通过。定向复查模型 7、引擎三态 4、会话归属和模型 14、恢复和审批 14、评估通知 4、父轮 fork 1 项通过。98 文件 lint 无错误，4 个警告、42 条提示。

**偏离与遗留**　旧用例改验默认归属、统一恢复、先备份后修复、停止与暂停、原号补交及实际开跑统计。管理锁沿用 B 的实测。改前普通与继承宿主的沙箱各跑直接后台、前台转后台，四次均见残留。改后真实 Node 子进程只验证登记成功才放行，清理用注入的身份和停止函数验证。原生 Seatbelt、Linux、Windows 的完整清理仍未覆盖。

### 步骤 7　2026-12-12　D 协议、领域和回程

**交付与决定**　见 `tmp/service-boundary/v1-d-report.md`。

- 每个 Host 独立持有 `HostMethodRegistry`。全局插件登记，拒绝重名、缺能力和停机写入。会话按实际组合取租约，异步结束才释放。创建支持工作树准备及失败回收，显式来访核实名册。工具进度和产物解析已接入。
- `space-tools` 每套组合登记一次，列和执行都先认本机成员，来访 Worker 才用来访执行器。无端口仍提供空表。`desk` 从正在运行的任务快照取设备和 Space，续跑沿 `continuationOf` 找原任务。核对待办、设备、方法和结果，拒绝过期和切换任务后的旧答复。
- `packages/connections/connections` 登记 10 个方法，承接配对、SSH、手及单跳转发。远端模型只允许本机桌面对已配对目标用目标版本提交，冲突不重发。每个下游观察单独订上游。外层换入口 `epoch`、本地编号和代次，来源和真实事件游标不变。无来源事件的断线或起点超时按末次游标加一发一次重同步，随即销毁旧代次。每订阅限 4096 条或 8 MiB，起点等 60 秒。名册与 Space 监听按客户端计数。
- `packages/workspace/workspace` 登记 26 个工作区和审查方法，统一装配浏览器桥、Skill 和 Python 运行时。另接订阅、自进化、插件开关、引擎、看板、英语试听。语音只给发起连接，最多保留五分钟。实写 1.5 MiB Markdown 六块，提交前原文件不变。

**验证**　`pnpm --filter @actspace/agent-host --filter @actspace/tool-space --filter @actspace/tool-space-remote test` 分别 162、57、17，共 236 项通过。另 11 包 405 通过、4 项真实引擎跳过，浏览器 23 通过。15 包合计 **664 通过、4 跳过**，构建和类型检查通过。Runtime Space 另 12 项通过，102 文件 lint 无诊断。`pnpm check:packages` 通过。`tmp/service-boundary/d-loopback.log` 记录两个真实 WebSocket 网关、共享一条上游连接、两个 HostClient 和合成快照，验证起点顺序、跳号、独立撤订及末端释放。

**偏离与遗留**　共用校验和注销抽到纯库 `packages/connections/host-methods`，避免业务依赖 Host。看板仅由 Space 登记，避免重名。旧模型方法测试换成登记、能力和目标版本测试。上传分块没有提交号，服务只发提交中和完成，E 用分块回执算字节进度。未验证真实语音播放、外部引擎或 25 MiB 图片。

### 步骤 8　2026-12-12 17:50　第二批提交与交接

`5b88ed5c` 合入 B、C、D。**服务端已实现，桌面主进程尚未切换。三包独立复验中，E 未开始。** 已同步 V1 五篇设计、[Host 部署指南](../../design-docs/agent-plugin-runtime/agent-host-guide.md) 和[本次变更历史](../../histories/2026-12/20261212-1750-service-boundary-v1.md)。

- `pnpm --filter "./packages/*/*" test` 覆盖 98 个项目，96 个有测试。B 记录 4559 通过、14 跳过，之后补了图像检查切换默认模型的测试，同一工具前后分别取 first 和 next。C 记录 4560 通过、14 跳过。两次不相加。跳过为 cordis-adapter 1、client 1、sandbox-nono 8、engine-driver 4。bundle 和 diagnostics 无测试文件。
- 执行者报告包检查、文档、热路径、规模检查通过。103 份包清单、77 个插件、85 页生成文档。规模检查 10 个入口，仍有 7 个待补。插件身份 1017 文件、核心事件 1985 文件检查通过。
- **E 启动**　开发用 `apps/cli/dist/cli.js`，发布用 `<resources>/app/service/dist/cli.js`。确保 CLI 和依赖已构建。传 `ELECTRON_RUN_AS_NODE=1`、`ACTSPACE_HOME`、`ACTSPACE_DESKTOP_DATA_DIR`、`ACTSPACE_NONO_PATH`、`ACTSPACE_PYTHON_RUNTIME`。取得启动资格后以 `host serve --desktop --replace --config <home>/host.json` 拉起，IPC 发 `{kind:"start",token}`（32–512 字符）。收到 `listening` 核对 owner、PID、epoch，再连 `/rpc` 调 `auth.local`。应用负责超时和同起点 15 秒、35 秒退出期限。
- **E 桌面**　保留步骤 3 的桌面分工。按 `HostCallHandler` 接单跳转发，撤订带本地编号和代次。过滤 `agt_main` 的本机显示，创建保留归属。按目标设置版本改模型。适配附件重发、菜单、Markdown、上传进度、试听回报和两端停止。删除旧处理器、凭证存储及进程内内核。
- **E Web 仅限测试**　`tmp/service-boundary/EXEC-RULES.md` 第二轮补充已扩大步骤 3 的例外。除 `apps/web/src/test/helpers/fake-host.ts` 的协议名外，还可更新 `apps/web/src/**/test/` 的旧事件。A 运行 `pnpm --filter @actspace/web exec tsc --noEmit -p tsconfig.json --pretty false` 失败。`host-events.test.ts` 3 处、`SessionDetail.test.tsx` 1 处、`use-session-list.test.tsx` 1 处、`use-session-observation.test.tsx` 3 处。需补代次、来源和有类型的审批、live、projection 载荷，复跑类型检查。产品代码不动。

## 遇到的问题

- 实验 3 第二轮重连反复配对，触发限流。第三轮每组只配对一次，改用 `auth.resume`。10 组恢复连接 182 次。双 Host 两端各中止 93 次，82 个逻辑写入点都覆盖了写入前后。`node tmp/service-boundary-p0/exp23/audit.mjs recover-m2L8kJ` 核账通过。
- 实验 4 原报告在监听回环时遇到 `EPERM`，退出 2。编排方在沙箱外用原命令补跑，步骤 1 采用补跑结果。
- A 收紧转发结果时出现循环类型，拆开直接成员与转发成员后通过。测试遍历类型过宽，改用 `BridgeSpec` 约束。误在包内执行的根脚本已回根目录重跑。
- 并行初期 `pnpm check:docs` 报设置插件 README 与旧构建清单不符，共 3 项。B 刷新装配清单和产物后，B、C 均报告文档和包检查通过。
- 默认 Harness 一度暴露多余模块，无来访端口时也缺 `tools.space.visitors`。B 缩到允许列表，D 补空执行器表，B 重建内置源码和组合。D 的 `d-identity.log` 曾报 C 的三个跨包值导入。C 改用类型导入，D 将模块级 WeakMap 改为每个 Host 自有登记表，后续 B、C 的插件身份检查通过。
- 并行构建期间出现临时文件缺失和超时。B、C 降低并发或分开重跑，D 单独复跑 Space。保留原期限和断言。C 提出的图像检查保留旧模型问题由 B 修复并补测。

## 跳过或推迟的事项

- B、C、D 的独立验收结论尚未返回。整仓构建、类型检查、测试和 CI 留待后续联调。真实 Electron、回环性能、25 MiB 图片、播放与重连、原生退出和恢复待 E。
- 本轮未连 EV、EV2、真实模型提供方或外部引擎，未实装 systemd 或验证真实 SSH。原生沙箱及跨平台进程清理的验证边界见步骤 6。
- V2 用正式实现复验切换、归档、收据和裁决落盘前中止。V3 复验只有判断编号过期而人工按时答复的情况。

## 待用户确认

1. **B、E 正式签名**　本机无有效身份。P0 ad-hoc 包常规校验通过，`codesign --verify --deep --strict` 失败。待确认可用的 Developer ID 签名身份及加固运行时验证安排，再以正式包验签、启动、断管和恢复。
2. **C 手工添加的文本模型**　当前在工具能力为 `unknown` 时仍允许选择，界面保留未知。撤销凭证立即下线，明确不支持的能力不推断为可用。待确认是否保留这一选择规则。

A、D 未列新增产品问题。Web 测试范围由编排方分配，见步骤 8。

## 夜间模式补充记录

- 用户已批准设计、计划和执行，授权执行者决定包内技术细节。客户端包和 Web 测试范围见步骤 3、8。
- P0 只在隔离目录操作，用临时 Electron 副本做本地签名。回环使用试验身份和固定模型，按记录的 PID 中止试验进程。未接入真实服务、模型或用户数据。
- 沙箱阻止本机回环和 Unix 套接字监听时，执行者仅申请对应测试命令放行并复跑。B 用本机缓存离线安装与部署，下载 0。C 的 macOS 进程身份读取及原生 Seatbelt 残留实验提权遭自动审批拒绝，环境禁止这类提权，未将模拟清理计作实机通过。
- 编排方已提交 P0 文档、A 两轮契约和第二批服务实现。执行过程随计划更新，执行结束后再写验收摘要。
