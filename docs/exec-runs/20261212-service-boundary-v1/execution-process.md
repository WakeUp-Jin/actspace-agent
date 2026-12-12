# 服务边界 V1 服务独立 — 执行过程

## 基本信息

- **关联计划**　[V1 服务独立](../../exec-plans/active/20261212-service-boundary-v1/README.md)。前置验证见 [P0](../../exec-plans/active/20261212-service-boundary-p0-verify.md)。
- **执行模式**　夜间，按包编排。分支 `refactor/server-desktop-boundary`。
- **开始时间**　2026-12-12 15:11（北京时间，按 V1 放行记录）。下文一并记入此前的 P0 验证。
- **结束时间**　执行中。B、C、D 独立验收均未通过，第二轮修复已合入。E 正在接入，桌面主进程尚未切换。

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

步骤 5 至 7 并行，合入同一提交 `5b88ed5c`。下列数字是执行者在隔离目录中的首轮自测结果。独立验收和第二轮修复见步骤 9。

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

- 每个 Host 独立持有 `HostMethodRegistry`。首轮按会话取租约，异步结束才释放。独立验收发现构造器仍登记 37 项，另缺 13 项，且未按方法核对实际能力，见步骤 9 的 D1、D2。创建支持工作树准备及失败回收，显式来访核实名册。工具进度和产物解析已接入。
- `space-tools` 每套组合登记一次，列和执行都先认本机成员，来访 Worker 才用来访执行器。无端口仍提供空表。`desk` 从正在运行的任务快照取设备和 Space，续跑沿 `continuationOf` 找原任务。核对待办、设备、方法和结果，拒绝过期和切换任务后的旧答复。
- `packages/connections/connections` 登记 10 个方法，承接配对、SSH、手及单跳转发。远端模型只允许本机桌面对已配对目标用目标版本提交，冲突不重发。每个下游观察单独订上游。外层换入口 `epoch`、本地编号和代次，来源和真实事件游标不变。首轮在断线或等起点超时时自行递增游标。独立验收退回，第二轮改为保留最后的来源游标，见步骤 9 的 D5。每订阅限 4096 条或 8 MiB，起点等 60 秒。名册与 Space 监听按客户端计数。
- `packages/workspace/workspace` 登记 26 个工作区和审查方法，统一装配浏览器桥、Skill 和 Python 运行时。另接订阅、自进化、插件开关、引擎、看板、英语试听。语音只给发起连接，最多保留五分钟。实写 1.5 MiB Markdown 六块，提交前原文件不变。

**验证**　`pnpm --filter @actspace/agent-host --filter @actspace/tool-space --filter @actspace/tool-space-remote test` 分别 162、57、17，共 236 项通过。另 11 包 405 通过、4 项真实引擎跳过，浏览器 23 通过。15 包合计 **664 通过、4 跳过**，构建和类型检查通过。Runtime Space 另 12 项通过，102 文件 lint 无诊断。`pnpm check:packages` 通过。`tmp/service-boundary/d-loopback.log` 记录两个真实 WebSocket 网关、共享一条上游连接、两个 HostClient 和合成快照，验证起点顺序、跳号、独立撤订及末端释放。

**偏离与遗留**　共用校验和注销抽到纯库 `packages/connections/host-methods`，避免业务依赖 Host。看板仅由 Space 登记，避免重名。旧模型方法测试换成登记、能力和目标版本测试。上传分块没有提交号，服务只发提交中和完成，E 用分块回执算字节进度。未验证真实语音播放、外部引擎或 25 MiB 图片。

### 步骤 8　2026-12-12 17:50　第二批提交与交接

`5b88ed5c` 合入 B、C、D，交独立验收。当时桌面主进程尚未切换。已同步 V1 五篇设计、[Host 部署指南](../../design-docs/agent-plugin-runtime/agent-host-guide.md) 和[本次变更历史](../../histories/2026-12/20261212-1750-service-boundary-v1.md)。

- `pnpm --filter "./packages/*/*" test` 覆盖 98 个项目，96 个有测试。B 记录 4559 通过、14 跳过，之后补了图像检查切换默认模型的测试，同一工具前后分别取 first 和 next。C 记录 4560 通过、14 跳过。两次不相加。跳过为 cordis-adapter 1、client 1、sandbox-nono 8、engine-driver 4。bundle 和 diagnostics 无测试文件。
- 执行者报告包检查、文档、热路径、规模检查通过。103 份包清单、77 个插件、85 页生成文档。规模检查 10 个入口，仍有 7 个待补。插件身份 1017 文件、核心事件 1985 文件检查通过。
- **E 启动**　开发用 `apps/cli/dist/cli.js`，发布用 `<resources>/app/service/dist/cli.js`。确保 CLI 和依赖已构建。传 `ELECTRON_RUN_AS_NODE=1`、`ACTSPACE_HOME`、`ACTSPACE_DESKTOP_DATA_DIR`、`ACTSPACE_NONO_PATH`、`ACTSPACE_PYTHON_RUNTIME`。取得启动资格后以 `host serve --desktop --replace --config <home>/host.json` 拉起，IPC 发 `{kind:"start",token}`（32–512 字符）。收到 `listening` 核对 owner、PID、epoch，再连 `/rpc` 调 `auth.local`。应用负责超时和同起点 15 秒、35 秒退出期限。
- **E 桌面**　保留步骤 3 的桌面分工。按 `HostCallHandler` 接单跳转发，撤订带本地编号和代次。过滤 `agt_main` 的本机显示，创建保留归属。按目标设置版本改模型。适配附件重发、菜单、Markdown、上传进度、试听回报和两端停止。删除旧处理器、凭证存储及进程内内核。
- **E Web 仅限测试**　`tmp/service-boundary/EXEC-RULES.md` 第二轮补充已扩大步骤 3 的例外。除 `apps/web/src/test/helpers/fake-host.ts` 的协议名外，还可更新 `apps/web/src/**/test/` 的旧事件。A 运行 `pnpm --filter @actspace/web exec tsc --noEmit -p tsconfig.json --pretty false` 失败。`host-events.test.ts` 3 处、`SessionDetail.test.tsx` 1 处、`use-session-list.test.tsx` 1 处、`use-session-observation.test.tsx` 3 处。需补代次、来源和有类型的审批、live、projection 载荷，复跑类型检查。产品代码不动。

### 步骤 9　2026-12-12 18:53　独立验收退回 B、C、D，第二轮修复合入 `f9cc7c13`

三份独立验收对 `5b88ed5c` 的结论均为**不通过**。D 从 `7aeaff9f` 开始核验，在 `5b88ed5c` 重查差集并复跑。第二轮由执行者修复并自测。没有新的独立验收结论。E 正在接入，桌面主进程尚未切换。

下文文件名相对 `tmp/service-boundary/`。独立验收见 `v1-{b,c,d}-verify.md`，修复见 `v1-{b,c,d}-report.md` 的「第二轮」。按 `fix-claims.md` 分工，B 接设置存储和全局生命周期，C 接任务索引和模型判断，D 接协议插件、订阅和连接。测试数字按各自运行记录列出。包测试、定向测试和联调有重叠，不累加。

#### B　进程和装配

独立验收复现了前三项。日志见 `v1-b-verify/` 下的 `subscription-commit.log`、`recovery.log`、`client-resync.log`。其余问题来自源码、构建产物和测试对照。

| 必改 | 验收发现 | 第二轮修复 |
| --- | --- | --- |
| B1 | 新密钥先于订阅配置生效。连接也分开写 | `commitDomain` 与普通设置共用队列。先验版本，再用新名字存密钥。一次替换 `service-settings.json` 发布配置、引用和版本。成功才通知和清旧值，失败撤回暂存改动 |
| B2 | 停用插件会改坏上次可用的组合 | 保存和回退都复制插件表和停用列表。原实例和重开后都测了反复回退 |
| B3 | 重同步后仍能收到旧代次事件 | HostClient 先撤失效订阅再通知。仅转发内层的重同步允许游标相等。旧代次即使游标更大也丢弃 |
| B4 | 清理超时时进程还活着就可能放锁 | 逆序清理。失败时停管理轮询，保留锁和强退期限。子进程退出后另一管理器才能接管 |
| B5 | 业务模块提前导入，失败会挡住恢复 | 最小组合先启动，业务模块延后导入。注入三种导入故障，验证握手、查清单、停用、带故障重启至就绪 |
| B6 | 恢复停用和正常启用各记一份状态 | 共用 `disabledBundles`。恢复态只读清单，正常启用清除停用项。再启动检查磁盘和清单 |
| B7 | 正常启动仍迁移旧数据 | 删 Runtime 和插件管理器的入口、开关、实现及标记读取。D 删订阅迁移。连续启动检查旧文件未改、旧配置未导入 |
| B8 | 简写配对给出不可用连接码 | 取当前可配对的真实监听端点。无入口或地址冲突就拒绝。以端口 0 启动核对直连和 SSH 码 |
| B9 | 握手缺实际构建版本 | CLI 把版本传给网关和连接服务。预检、连接和重连都使用它。导入失败时仍能读到注入版本 |
| B10 | 参数校验失败后不改配置的断言变弱 | 对新目录和已有设置逐次核对文件是否存在、字节、版本和错误输出，覆盖缺钥、非法地址、参数和类型错误 |

三项建议也已处理。进程测试纳入桌面服务子进程，覆盖持锁和运行中断管。用已配对设备直连并检查五种禁止转发的方法，用合成标记核对日志和诊断。CLI 两处帮助统一了生效时间和密钥输入顺序。

| 测试 | 结果 |
| --- | --- |
| 独立验收 | Host 138 通过、26 受阻。CLI 40 通过、1 受阻。发布 8、设置 6 通过。客户端 171 通过、1 跳过。进程 2、停用 1、订阅 2、工作区 1 通过。全包提前终止 |
| 第二轮，`v1-b-round2/` | `finalb.log` 中 Host 34 文件 178 项、CLI 14 文件 44 项通过。发布 8 项通过。`process.log` 中 18 通过、1 条件跳过，含桌面服务 9 项。未配 16 MiB tmpfs。与 D 联调 3 项通过 |
| 第二轮定向 | 客户端 171 通过、1 跳过。设置 10、启动回退 13、Space 10、订阅启动 2、生命周期 2、跳过插件日志 1、契约矩阵 5 项通过。5 包类型检查通过 |
| 第二轮全包 | `packages-summary.log` 中 98 个项目，96 个有测试。4618 通过、14 跳过。Runtime 57 文件 304 项通过 |

##### B 独立验收未能验证的

1. 两条涉及回环的测试命令均遇到 `listen EPERM 127.0.0.1`。对原联合命令和补跑 CLI 的命令各请求提权一次，自动审批均以当前环境禁止提权执行为由拒绝。没有绕过。Host 未覆盖 `bootstrap.test.ts` 10 项、`origin.test.ts` 2 项、`server.test.ts` 6 项、`static.test.ts` 6 项、`tls.test.ts` 1 项、`upload-auth.test.ts` 1 项。CLI 未覆盖 `src/test/sandbox-inherited.test.ts` 的本地模拟提供方用例。逐项名称见 `cli-host.log:37–62`、`cli.log:14–16`。这些是环境阻断，未据此判定产品失败。
2. 第二批全包测试因本地入口 Unix socket 被拒，发送命令和返回码两项超时，后续项目未跑完。没有把这次执行算作全包通过。未遇到进程身份读取被拒。
3. 未做真实 Electron 内置 Node 拉起、父应用退出同一起点的 15 秒和 35 秒实测、运行中断管后的账本恢复、旧进程强停、新子进程身份核对、真实插件故障经协议恢复到就绪。当前桌面仍有自身的 35 秒计时（`apps/desktop/src/main/index.ts:426`），B 的 15 秒计时从强制停止开始。完整父端联调属 E，不据此单独判 B 失败。
4. `scripts/release-package.sh:112–118,157,204–244` 已有服务部署、资源和签名校验步骤。未实际构建签名应用、实装 systemd、运行 Windows、监听外网或联系远端。工作区仅验证了服务根目录被拒，未穷尽所有文件操作、审查导出、第三方异常和日志，不能据局部测试保证所有路径均不泄露密钥。

##### B 第二轮遗留

- 本轮十项必改和三项建议已处理，B 指定的验证无失败。清理失败时锁留给下一任核实退出后接管。若密钥暂存后丢失写入权，旧配置继续引用原值，失去写入权的进程不会再清理，可能留下未被引用的暂存值。
- 仅验证临时目录、Node 子进程、本机回环和模拟来源。未做 Electron 交互或签名、真实 systemd、SSH、远程配对、外部模型、断电或专用小磁盘故障验证。平台和性能相关条件跳过项按日志保留。没有运行整仓构建或 CI。
- 通知结果：报告完成后已执行一次 `hc send t66 "v1-b round 2 done"`，无法打开 core start lock，返回 Operation not permitted、退出码 5。按执行规则未重试或提权，由编排方轮询报告。

#### C　实例和重启

独立验收用内存存储和模拟传输截断事件、丢弃回执。`v1-c-verify/` 下的 `proxy-reconnect.log`、`proxy-stop-loss.log`、`proxy-before-intent.log`、`proxy-insert.log` 记录了发出的请求。不能据此认定远端实际执行过。

| 必改 | 验收发现 | 第二轮修复 |
| --- | --- | --- |
| C1 | 用户停止后重连仍补交，停止请求丢失后不再尝试 | 合看任务、运行和远端提交。已停止或取消观察的不再叫醒、观察或补交。丢回执只重查原目标和续跑链。缺目标或未确认超时返回失败 |
| C2 | 首发前崩溃会把重启通知当原文。插入丢回执会换号重交 | 从用户消息和已领取信件恢复原文。每次发送前固定编号、正文、上下文和游标并刷盘。先查快照，未收才按原号重发。补测前一条已完成、下一条刚领取的漏发 |
| C3 | 协议接受的来访成员被本机 Space 拒绝 | 启动前接入来访查询。按服务保存的会话、Space 和 Worker 角色核对。无需同名本机 Space，错误绑定仍拒绝 |
| C4 | 开跑只落盘部分有效行会漏输入，续跑计数退到 0 | 未领取的仍排队。已领取但缺用户消息的只补一次。续跑有 `start` 就计次。三次有无 `claim` 的 8 种组合都在 1、2、3 后暂停 |
| C5 | 服务锁和会话锁可能把活进程当成旧持有人 | 只缓存成功探测。自身身份不明不发布锁。记录残缺、身份不明、系统启动时间相同或更早都拒绝接管。活 PID 只有证实启动更晚才可能是复用 |
| C6 | 修尾行替换前未保证备份目录落盘，也未复核锁 | 同步并校验完整备份，再同步两级目录。同步修复前缀后复核原摘要和持有号。逐点注入故障，替换前保留原件，替换后仍有完整备份 |
| C7 | 恢复通知会解除协调者原有暂停 | 首投和重投沿用原通知号，都保留暂停。重连也不解除暂停 |
| C8 | 收到回执后、取得运行资源前停止，可能报成功后继续跑 | 调用链等待停止结果。已预留的先写 `stop`，排队的按任务号和版本取消。Space 等结果，工程师核对指定任务终态。落盘失败传回调用方 |
| C9 | CLI 和协议添加同一模型得两个键。选择不能往返，清默认仍公布首条连接 | 按连接与 API 名统一安装键。支持 API 名加连接、连接路径和安装键。拒绝连接不符。清默认不再补首条。实测临时会话重开清除，再重开用实例模型 |
| C10 | 启动和恢复还会改旧数据 | 删除 Space 交付回填、恢复时升级权限和名册补头像。检查旧文件不变 |

三项建议也已处理。后台命令取不到有效启动时间就不执行。没有服务默认模型时检查实例、引擎和会话独立模型。默认实例文件已有但无效时报错，保留原件。

| 测试 | 结果 |
| --- | --- |
| 独立验收 | 受限命令获准复跑。12 包 810 项通过。全包 4561 通过、14 跳过。上述反例在原断言之外 |
| 第二轮，`v1-c-round2/` | `c3.log` 中 12 包 851 项通过，无失败或跳过，含 Runtime 306 项。`all3.log` 中 98 包、96 包有测试，4627 通过、0 失败、14 跳过。cordis-adapter 和 client 各跳过 1，engine-driver 4，sandbox-nono 8。bundle 和 diagnostics 无测试文件 |
| 第二轮定向 | 代理 23、运行和远端恢复 22、写锁及修复 21 项通过。25 包类型检查通过。历史测试超时后串行重跑该包 174 项通过。Space 补通知号断言后 100 项通过。保留原时限和严格断言 |

##### C 独立验收未能验证的

- 没有访问 EV、EV2、模型提供方或真实外部引擎账号。未跑真实双端同时重启、实际远端执行次数、远端审批交互及真实客户端重连后的界面。代理请求证据止于传输边界，来访准入是在两个实际组件之间用捕获参数衔接。
- 没有制造真实掉电、盘满、PID 同秒复用、双服务抢锁或向存量进程发信号。锁和备份风险按实际分支确认。未实测各系统原生沙箱、普通及前台转后台命令在强杀服务后的全流程。组合测试有 14 项跳过，未计作通过。
- 未在桌面界面验证默认实例过滤、旧审批卡消失和再次审批，也未对所有统计展示端逐一计数。会话模型额外重开使用内存存储，不等同于跨系统进程的真实文件冷启动。
- 测试在共享工作树运行。开始时版本为 `5b88ed5c`，验收期间出现其他执行者的改动，包含主机协议文件。报告按提交中的源码定位，没有把后续未提交修改当成本次修复，也没有回退或改动它们。未做源码、测试或配置修复。

##### C 第二轮遗留

- 测试在独立临时目录和本机回环内完成。远端收发、丢回执、截断前缀、写入失败、身份变化与目录同步故障采用替身或注入。未连接 EV、EV2、模型服务或真实外部引擎账号，未做双机、真实断电、跨系统原生沙箱、Electron 交互和实际孤儿进程强杀验证。
- macOS 的 `ps lstart` 只到秒，无法用这一来源识别同秒 PID 复用。锁遇到相同时间拒绝接管。后台进程组清理仍有同秒身份精度限制。对端无记录且未确认停止时只保留核对，不能据此声称远端已经停止。
- 已按要求执行一次 `hc send t66 "v1-c round 2 done"`，退出 5，无法打开 core start lock（Operation not permitted）。按 EXEC-RULES 未重试或提权，主会话可轮询本报告。

#### D　协议补全

独立验收静态核对 138 个契约名。87 个领域方法各有一处登记。看板由 Space 登记，另有一份仅供测试的登记。Host 分发涉及的 50 项中，构造器登记了 37 项，缺 13 项。差集见 `verify-d/gaps.log` 和 `verify-d/routes-gaps.log`。

| 必改 | 验收发现 | 第二轮修复 |
| --- | --- | --- |
| D1 | 13 项有桥路由和契约，找不到处理器 | 会话补归档、换工作区和预览 3 项，侧边对话 2 项，子智能体 2 项，后台任务 2 项，上下文 4 项。逐项调用。全名见 [V1-02 第 2.1 节](../../design-docs/架构优化/服务边界-V1-02-一套协议.md) |
| D2 | 空 HostRpc 公布业务方法，拿到租约却没核对实际能力。业务启动失败查不到包 | `createHostRpc` 装配 9 个全局插件，接手 37 项并登记新增的 13 项。统一重名、策略和调用方检查。失败逆序撤销，随全局组合卸载。按方法取目标会话的服务，缺失拒绝，异步结束释放。恢复态另供只读清单 |
| D3 | 拒绝合法分页和浏览器清空，更新和审批又放过非法字段 | 支持搜索、分页、双向窗口、工具详情和上限。按模式及审批种类核参数。允许空串重选浏览器 |
| D4 | 历史根、发布目录等授权不一致，缺插件仍能按配置访问 | 文件、分块、Git、审查和建会话在使用时统一核真实路径。排除服务数据及祖先，限公开工作区和获准日期工作树例外。缺工作区服务拒绝 |
| D5 | 入口自行增加来源游标。上游撤订失败后记录已删 | 重连和等输出超时保留最后来源游标，用代次和原因表示失效。先停发，撤订失败保留记录并退避重试，确认释放或原连接失效才回收 |
| D6 | 浏览器没收到就绪，手的索引在名册和 Space 可用前就开始建 | 业务树就绪后通知浏览器，切换和重连保留状态。名册和 Space 就绪后再建首次索引和监听 |
| D7 | 空提交先换版本，实际领域写入可能失败 | 订阅六个写入口、自进化、插件启停、远端手开关和删除都进 B 的版本队列。配对先完成网络交互，再提交配置和凭据引用。业务拒绝或异常不换版。删订阅迁移、旧渠道和提案清理及标记 |

三项建议也已处理。删看板辅助登记，直接测生产 `registerSpace`。观察答复前有限暂存相邻事件，覆盖首条增量和编号复用后的旧代事件。C 加账本索引，D 缓存最近 32 条会话的任务位置，用 2 万条任务检查查找、重提和续跑回程。

| 测试 | 结果 |
| --- | --- |
| 独立验收 | 计划三包 210 通过、28 未覆盖。Host 138 通过、26 受阻，本机工具 55 通过、2 受阻，远端工具 17 通过。领域包改用系统临时目录后去重 355 通过。模拟引擎 2 通过。浏览器 19 通过、4 未覆盖。定向复跑 49 项已包含 |
| 第二轮 | `d2-required.log` 中 Host 178、本机工具 57、远端工具 17，共 252 通过。`d2-extra-green.log` 中另 12 包 436 通过、4 跳过。浏览器 24、生产看板 1 通过。Vitest 共 713 通过。另有 Node 联调 3 项通过，见 `d2-integration.log` |
| 登记和构建 | `d2-coverage.log` 静态逐名核对 138/138，无缺项或重名。运行时另测 50 项装卸、重名回滚和两套真实组合的能力差异。16 包构建和两包复建通过。包检查覆盖 103 个包、77 个目录项和 85 页生成文档 |

##### D 独立验收未能验证的

以下保留独立核验时的覆盖表和监听受阻记录。表中路径相对 `packages/`，行号对应修复前的文件。

每次测试都用新建的 `ACTSPACE_HOME` 和 `ACTSPACE_DESKTOP_DATA_DIR`。没有访问真实服务器、模型或用户凭据。按本次核验要求，监听被沙箱拒绝后没有提权重跑。

**监听受阻的具体用例**见 `blocked.log` 中的逐条名称和原日志行号。agent-host 的 `bootstrap.test.ts` 10 项、`origin.test.ts` 2 项、`server.test.ts` 6 项、`static.test.ts` 6 项、`tls.test.ts` 和 `upload-auth.test.ts` 各 1 项均报 `listen EPERM 127.0.0.1`。tool-space 的 `entrance.test.ts` 2 项无法监听 `entrance.sock`。额外的浏览器测试中，`browser-bridge-service.test.ts` 1 项和 `socket-transport.test.ts` 3 项均有 `listen EPERM`。这些项保留未覆盖状态，未据此判为产品缺陷。

| 验收点 | 结果 | 依据 |
| --- | --- | --- |
| 登记唯一、卸载 | 局部通过，整表失败 | `host/agent-host/src/test/rpc.test.ts:197–209` 断言重名报错、卸载后调用失败和调用次数。`workspace/workspace/src/test/lifecycle.test.ts:12–34,78–145` 和 `connections/connections/src/test/lifecycle.test.ts:155–184` 验证领域装卸。没有逐项装配对照整份契约的断言。 |
| 缺能力拒绝 | 模拟通过，真实组合未覆盖 | `rpc.test.ts:211–219` 用模拟钩子返回空租约，断言拒绝及异步异常后释放一次。不能验证已取得组合但缺具体能力的情况。 |
| 本机、来访、普通会话隔离 | 通过，限插件测试 | `space/tool-space/src/plugin.ts:43–78` 优先检查本机成员、会话头和角色，再看当前任务回程。`server-agent/tool-space-remote/src/tools.ts:45–58,82–85` 在异步操作前取得任务编号。同包 `src/test/seed-coexistence.test.ts:55–85` 验证四个工具各登记一次、不同会话工具集、旧路由和只有来访看板调用回到电脑。四个操作逐一跨进程执行未覆盖。 |
| 按任务取回程 | 通过，限实现和快照测试 | `rpc.ts:334–342,358–366,385` 把设备、Space 和上下文存入任务，重放时比对。`desk.ts:53–89,106–118,145–165` 按运行中任务和续跑来源恢复，切换时取消旧待办。生产任务通知会调用 `desk.track`。`desk.test.ts:69–83` 用手工快照断言排队不覆盖、续跑沿用、错设备拒绝、切换后旧调用失效。真实提交、落账、排队、恢复全链路未覆盖。 |
| 观察、撤订、连接独立 | 正常路径通过，异常路径失败 | `host/agent-host/src/test/observation.test.ts:10–41` 断言快照重读、输出起点、溢出和释放。`connections/connections/src/test/lifecycle.test.ts:87–154,244–330` 使用模拟上游，断言入口 epoch、来源主机和 epoch、游标 3 到 5、跨连接及错代撤订拒绝、原编号撤订、另一端继续和断开回收。真实套接字未覆盖。 |
| 单跳、旧协议 | 通过，限 D | `rpc.ts:184–187`、`forward.ts:74–86,141–149` 检查目标并过滤嵌套事件。连接测试第 144–154 行断言嵌套 `hosts.call` 被拒且上游零调用。D 生产 TypeScript 未见 `actspace-host/1` 或 `host.setModel`。V1 保留 desk 和 hand。工作区双路径见必须改的第 4 项。 |
| 凭据 | 已存凭据回读检查通过，另有契约例外 | `connections/connections/src/registry.ts:127–149,205–219` 将配对凭据交服务保存，`model-sources.ts:30–74,98–129` 区分公开信息和服务间写入。未发现这些已存凭据经客户端查询返回。共享桥 `desktop-bridge/contract.ts:245–246` 明确允许新生成的订阅密钥仅在创建、更新或批准提案的当次返回 `generatedSecret`。`im/subscription/src/service.ts:816–818` 和 `src/test/service.test.ts:229–268` 验证该例外及后续不可回读。若按“任何密钥从不返回”字面要求，这三项是例外。 |
| 工作区路径 | 部分失败 | 工作区生命周期测试覆盖未登记根、新登记时私有路径及祖先、越界和分块写入。未覆盖历史根、根发生变化及审查导出时再次排除私有目录。 |

- 工作区授权是静态不符合项，未用真实私有数据试读。
- 手的 Space 索引按装配顺序判断，真实进程联调未覆盖。
- 上游快照和首条增量紧邻、旧代次迟到且编号复用时缺少测试。当前没有观察到真实传输丢事件。

##### D 第二轮遗留

- Vitest 共 713 项通过，另有 3 项 Node 联调测试通过。engine-driver/src/test/live.test.ts 的 4 项需要真实外部引擎，按规则未启用。未接触用户目录、远端服务或真实凭据。
- 联调用真实设置存储、回环 WebSocket 和 HostClient，运行时、订阅来源及离线清单检查器使用夹具。未将完整 CLI 故障启动、桌面端到端或跨进程多设备实机计为通过。联调脚本留在 tmp/service-boundary，包内回归在各 src/test。
- 订阅和远端连接验证了配置、凭据引用、版本一次持久化。自进化与插件启停的独立文件写入在版本队列内执行，已测业务失败不发布版本，未验证进程在独立文件和设置文件两次落盘之间被强制终止时的跨文件一致性。

通知结果。写完报告后执行一次 `hc send t66 "v1-d round 2 done"`，退出码 5，无法打开 core start lock（Operation not permitted）。依执行规则未重试或提权，供主会话轮询。

#### 第二轮交接

B、C、D 均报告热路径和规模检查通过。C 改用事件范围迭代后复跑。规模检查仍有 7 个入口待补。并行重建曾导致插件和代理读到旧产物，刷新后复跑。B、C 的全包结果取自各自工作树当时的运行。

E 继续步骤 8 的接入。删除会话、侧边对话、子智能体、后台任务、上下文面板和路径的旧处理器。清掉桌面插件 IPC 中的 `myAgentId` 和迁移提示。真实父进程退出计时、签名和桌面联调仍待验。

## 遇到的问题

- 实验 3 第二轮重连反复配对，触发限流。第三轮每组只配对一次，改用 `auth.resume`。10 组恢复连接 182 次。双 Host 两端各中止 93 次，82 个逻辑写入点都覆盖了写入前后。`node tmp/service-boundary-p0/exp23/audit.mjs recover-m2L8kJ` 核账通过。
- 实验 4 原报告在监听回环时遇到 `EPERM`，退出 2。编排方在沙箱外用原命令补跑，步骤 1 采用补跑结果。
- A 收紧转发结果时出现循环类型，拆开直接成员与转发成员后通过。测试遍历类型过宽，改用 `BridgeSpec` 约束。误在包内执行的根脚本已回根目录重跑。
- 并行初期 `pnpm check:docs` 报设置插件 README 与旧构建清单不符，共 3 项。B 刷新装配清单和产物后，B、C 均报告文档和包检查通过。
- 默认 Harness 一度暴露多余模块，无来访端口时也缺 `tools.space.visitors`。B 缩到允许列表，D 补空执行器表，B 重建内置源码和组合。D 的 `d-identity.log` 曾报 C 的三个跨包值导入。C 改用类型导入，D 将模块级 WeakMap 改为每个 Host 自有登记表，后续 B、C 的插件身份检查通过。
- 并行构建期间出现临时文件缺失和超时。B、C 降低并发或分开重跑，D 单独复跑 Space。保留原期限和断言。C 提出的图像检查保留旧模型问题由 B 修复并补测。

## 跳过或推迟的事项

- B、C、D 修复后尚无独立复验结论。整仓构建、类型检查、测试和 CI 留待后续联调。真实 Electron、回环性能、25 MiB 图片、播放与重连、原生退出和恢复待 E。
- 本轮未连 EV、EV2、真实模型提供方或外部引擎，未实装 systemd 或验证真实 SSH。原生沙箱及跨平台进程清理的验证边界见步骤 6。
- V2 用正式实现复验切换、归档、收据和裁决落盘前中止。V3 复验只有判断编号过期而人工按时答复的情况。

## 待用户确认

1. **B、E 正式签名**　本机无有效身份。P0 ad-hoc 包常规校验通过，`codesign --verify --deep --strict` 失败。待确认可用的 Developer ID 签名身份及加固运行时验证安排，再以正式包验签、启动、断管和恢复。
2. **C 手工添加的文本模型**　当前在工具能力为 `unknown` 时仍允许选择，界面保留未知。撤销凭证立即下线，明确不支持的能力不推断为可用。待确认是否保留这一选择规则。

第二轮 B、C、D 均未新增产品决策。以上两项仍待确认。Web 测试范围已定，见步骤 8。

## 夜间模式补充记录

- 用户已批准设计、计划和执行，授权执行者决定包内技术细节。客户端包和 Web 测试范围见步骤 3、8。
- P0 只在隔离目录操作，用临时 Electron 副本做本地签名。回环使用试验身份和固定模型，按记录的 PID 中止试验进程。未接入真实服务、模型或用户数据。
- 沙箱阻止本机回环和 Unix 套接字监听时，执行者仅申请对应测试命令放行并复跑。B 用本机缓存离线安装与部署，下载 0。C 的 macOS 进程身份读取及原生 Seatbelt 残留实验提权遭自动审批拒绝，环境禁止这类提权，未将模拟清理计作实机通过。
- 编排方已提交 P0 文档、A 两轮契约、第二批服务实现和第二轮修复。执行结束后再写验收摘要。
