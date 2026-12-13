# 服务边界 V1 服务独立 — 执行过程

## 基本信息

- **关联计划**　[V1 服务独立](../../exec-plans/active/20261212-service-boundary-v1/README.md)。前置验证见 [P0](../../exec-plans/active/20261212-service-boundary-p0-verify.md)。
- **执行模式**　夜间，按包编排。分支 `refactor/server-desktop-boundary`。
- **开始时间**　2026-12-12 15:11（北京时间，按 V1 放行记录）。下文一并记入此前的 P0 验证。
- **结束时间**　执行中。A 至 E 均已通过独立复验。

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

三份独立验收对 `5b88ed5c` 的结论均为**不通过**。D 从 `7aeaff9f` 开始核验，在 `5b88ed5c` 重查差集并复跑。第二轮由执行者修复并自测。当时 E 正在接入。后续独立复验见步骤 10。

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

当时 E 继续步骤 8 的接入，负责删除旧处理器、桌面插件 IPC 中的 `myAgentId` 和迁移提示。桌面切换和实测结果见步骤 12。

### 步骤 10　2026-12-12　第二轮独立复验

三包复验的都是 `f9cc7c13`，结论均为**不通过**。共列出 17 项必改。下表的「部分」沿用步骤 9 的编号。新问题与第三轮修复逐项对照见步骤 11。报告和日志均相对 `tmp/service-boundary/`。不同命令有重叠，不累加。

| 包和报告 | 首轮问题复核 | 本轮独立验证 |
| --- | --- | --- |
| B　`v1-b-verify2.md` | 必改 8 项已修，B1、B8 部分。3 项建议已修，权限和诊断部分测试受限 | 原 3 个反例通过。新增 4 个反例都失败。配对用模拟管理响应，另 3 项读真实临时存储。见 `v1-b-verify2/{forget,timer,prompt,pair}.log` |
| C　`v1-c-verify2.md` | 必改 7 项已修，C1、C2、C9 部分。建议 2 项已修，引擎准入部分 | 新增 7 项必改。实测账本、收件箱、调度和协议分发。传输和执行器用替身。见 `v1-c-verify/round2/` |
| D　`v1-d-verify2.md` | 必改 4 项已修，D3、D5、D7 部分。建议 2 项已修，快照暂存隔离部分 | 138 个方法名齐全。8 组独立实验中，任务回程和提前拒绝两组符合预期，另 6 组复现问题。见 `verify-d/round2/probes.log` |

| 命令 | 独立验收结果 |
| --- | --- |
| B　`pnpm --filter @actspace/agent-cli --filter @actspace/agent-host test`、`pnpm test:release-scripts` | 联合命令失败。Host 139 通过、39 受限。单跑 CLI 44 通过。发布 8/8。客户端 171 通过、1 跳过，设置 10 通过 |
| B　`pnpm test:agent-host:process`、`node --test tmp/service-boundary/d2-integration.test.mjs` | 进程 18 通过、1 跳过，含桌面服务 9 项。联调 3/3。另测启动 5 通过、10 受限，连接 1、订阅 42 通过。全包因本地套接字受限提前结束 |
| C　`pnpm --filter @actspace/agent-service --filter @actspace/runtime --filter "./packages/session/*" --filter @actspace/roster --filter @actspace/remote-runner test`、`pnpm --filter "./packages/*/*" test` | 获准重跑。12 包 851 项通过，含 Runtime 306 项。全包 98 个项目，96 个有测试，4627 通过、14 跳过。见 `c.log`、`batch.log` |
| D　`pnpm --no-bail --filter @actspace/agent-host --filter @actspace/tool-space --filter @actspace/tool-space-remote test --no-cache` | 首次 211/252。单跑管理 7/7 后，合计 218 通过、34 未覆盖。另 11 包复跑后 386 通过。浏览器 20 通过、4 受限。看板 1、模拟引擎 2、订阅联调 1 通过。定向 66 项已包含 |
| D　`pnpm check:packages` | 退役旧宿主前通过。103 份包清单、77 个插件和 85 页生成文档 |

#### B 第二轮独立复验未能验证的

1. Host 联合命令和 Runtime 定向命令各按原命令申请提权一次。自动审批均以当前环境禁止提权执行为由拒绝，没有绕过。macOS 进程启动时间读取受限时，`packages/session/session-persistence-jsonl/src/process-start.ts:6–32` 无法确认写者，另有回环监听 `EPERM`。Host 未跑通 `admin` 7、`bootstrap` 16、`origin` 2、`server` 6、`static` 6、`tls` 1、`upload-auth` 1。Runtime 未跑通待应用变更、逐级回退、上次启动崩溃、运行时冲突、只读批准组合和空闲后加载等 10 项，另有临时目录清理 `ENOTEMPTY`，见 `runtime.log:148–179`。这些环境失败未计为产品缺陷。
2. CLI、独立进程、旧订阅反例和跨包联调遇到进程核对或回环限制后，各按原命令获准重跑一次。首次受限日志带 `-sandbox`。第二批整包测试卡在本机入口的 Unix socket，未完成所有项目。以上单项结果不等于整批通过。
3. 子进程测试使用 Node 父进程。未测真实 Electron 内置 Node、父应用从同一起点计 15 秒和 35 秒、残留进程跨进程强停、签名安装、实际 systemd、Windows、SSH 和外网。服务端定时器单测用假时钟和 20 毫秒注入值，不能证明应用总期限。未模拟突然断电或专用小磁盘耗尽，未逐一验证所有工作区文件操作、审查导出及第三方异常日志。没有修改实现、测试或 E 的文件。

#### C 第二轮独立复验未能验证的

- 未接触 EV、EV2、真实密钥、模型提供方或外部引擎账号。没有真实双机重启、远端审批或实际模型执行次数的数据。传输、回执和登录状态使用替身。来访实验使用内存绑定，磁盘重开由包内测试补充。
- 未制造真实断电、盘满、两服务抢锁或 PID 同秒复用，未向存量进程发信号。macOS 的 `ps lstart` 精度到秒，同秒复用仍有残余风险。未做各系统原生沙箱、直接后台及前台转后台后强杀服务的完整实验。
- 组合测试跳过 cordis-adapter 1、client 1、sandbox-nono 8、engine-driver 4，未计入通过。未覆盖 E 的桌面交互、旧审批卡、界面过滤、重连显示和各统计页面。未修改实现、测试或配置。

#### D 第二轮独立复验未能验证的

- 计划 D 中 `agent-host/src/test/bootstrap.test.ts` 16 项因 `Cannot identify writer` 受阻。另有 `origin.test.ts` 2 项、`server.test.ts` 6 项、`static.test.ts` 6 项、`tls.test.ts` 和 `upload-auth.test.ts` 各 1 项无法监听回环地址。`tool-space/src/test/entrance.test.ts` 2 项无法监听本地套接字。合计 34 项。额外的 `tool-browser` 中 `browser-bridge-service.test.ts` 1 项和 `socket-transport.test.ts` 3 项出现监听 EPERM 或随后的超时。见 `blocked.log`。没有绕过监听限制。仅 admin 和 harness-control 两组不监听的测试在获准后单独复跑。
- 未运行联调脚本中需监听的配对重连删除及恢复组合两项。未做真实远端、实际浏览器、模型或桌面交互。未把实施方的通过记录计入本次结果。
- 静态声明核对不能替代全部插件组合启动。模拟账本未覆盖落账及进程重启，模拟上游未覆盖真实传输时序，内存索引未覆盖全量入库，插件编辑端口模拟未覆盖真实插件构建、部署和回滚。

### 步骤 11　2026-12-12 20:39　第三轮修复和旧宿主退役（`f6a36747`）

以下为执行者自测。依据是 `v1-{b,c,d}-report.md` 的「第三轮」和 B、D 的「第三轮追加」。与 E 并行时按文件和主题认领。此提交删除 `packages/host/desktop-app`。Runtime 删除对应 Profile 和服务视图，CLI 删除旧禁用项。英语学习开关归 Host，标题文本在运行时登记。桌面主进程切换另见步骤 12。

#### B　进程和装配

| 第二轮发现 | 第三轮处理和回归 |
| --- | --- |
| 删除 Space 时配置还在，密钥已被清掉 | 归档后，遗忘操作用 `transact` 一次发布渠道路由、托管订阅、普通订阅和引用。失败回滚内存，成功后再等在途投递结束。注入提交失败，重开核对原值。上游删除入口查源码，反例从真实订阅服务执行 |
| 定时来源空转也每 30 秒使设置过期 | 游标独立存入 `plugins/subscription/cursors.json`。同值不写，游标变化不换设置版本。固定时钟连续跑两轮，再用原版本保存设置 |
| 系统提示词保存失败，版本已变且没通知 | 正文和设置在同一队列替换。发布失败还原原文或移除新增正文。分别阻断两次替换，核对重开、重试和过期拒绝。设置已改名但目录同步未确认时保留两代密钥 |
| 简写配对报错前已经签码 | 先用 `pair-endpoint` 查地址和端口。客户端先验入口和目标。签发与监听变更串行，核对预期端点才签码。关闭或端点过期时签发数不变 |

启动和清理同时失败时保留进程标记和目录锁，停止回退，不发布恢复态。CLI 无注入时读随包清单，两种临时布局分别验证版本。订阅、连接和恢复联调进常规进程测试。追加修复 8 处服务取用，独立导出 `@actspace/agent-host/admin`。附件分叉校验归属和摘要，保留原名，副本换编号，失败回收。

| 命令 | 执行者结果和证据 |
| --- | --- |
| 步骤 10 的 B 联合命令、`pnpm test:release-scripts`、`pnpm test:agent-host:process` | Host 35 文件 187 项、CLI 14 文件 52 项、发布 9 项通过。进程 33 通过、1 跳过。见 `b3-host-final.log`、`b3-release2.log`、`b3-process-allowed.log` |
| `node --test scripts/test/service-domains.test.mjs`、桌面持锁子进程定向测试 | 13/13 和 1/1。设置 11/11，提示词 2/2，8 包类型检查通过。见 `b3-domains-final.log`、`b3-child.log`、`b3-settings-final.log`、`b3-types-final.log` |
| `pnpm --no-bail --filter "./packages/*/*" test` | 96 包通过、1 包失败。Runtime 327 通过、1 失败。C 修正完成回执仍注册取消监听的问题后，定向 4/4。B 的整批仍记失败。见 `b3-batch4.log`、`b3-lifecycle-final.log` |
| `pnpm check:service-access`、`pnpm test:service-access` 和追加分包测试 | 1975 文件通过，测试 16/16。独立管理入口 1、附件 18、真实分叉 1、CLI 子进程 1 通过。追加后 Host 190、CLI 52 通过。Runtime 整包 322/331，4 文件 9 项超时。单工作进程复跑这 4 文件 18/18。见 `b3-extra-*.log` |

**B 第三轮遗留（报告原文）**

- 复验列出的两项部分、四项新发现和三项建议均已处理。上述整批及文档检查仍须在合并树确认。
- 进程实测由 Node 父进程驱动，没有实开 Electron、实际 systemd、SSH、跨平台安装、签名发布或外部模型服务。标题文本已核对注册，未调用模型生成标题。磁盘耗尽用例缺专用环境。
- 提示词与版本覆盖可捕获的文件操作失败以及重开。未模拟两次文件替换间突然断电或强杀。若连还原也失败，保留备份待恢复。目录同步未确认时可能保留无引用密钥值，优先保证已有引用仍可读。

#### C　实例和重启

| 第二轮发现 | 第三轮处理和回归 |
| --- | --- |
| 对端已确认取消，未领取的续跑通知仍能叫醒执行端 | 停止或取消时同批撤信。重开补齐只写到结局的记录。保留无关来信。确认取消后再放行，未新增执行 |
| 取得资源前停止，在线服务器没收到请求 | 本机落盘后立即按任务号核对远端。启动和重连也补查。跨插件副本共用同一目标的确认。超时或离线报错，保留目标 |
| 首发意图落盘前中断，离线重启丢失恢复 | 建会话、翻页、更新和观察中断都保留原编号和正文。接通并订阅后只提交一次。已停止的不再提交 |
| 同版本改名和清默认模型会死锁 | 设置先于名册。两种并发顺序都验一笔成功、一笔冲突，后续写入仍完成 |
| 清默认后仍以首个模型公布可运行 | 只认明确指定且在列表内的默认模型。设置变化后在线刷新。清空后拒绝默认创建，独立绑定仍可用。创建和提交共用引擎准入 |
| 协调者已读中断后收不到最终结果 | 按原轮次和结局去重。完成、失败或取消另投一封，不解除主动暂停 |
| 远端三次未完成已暂停，代理还等第四次 | 核对完整续跑链和远端暂停状态。以失败结果带回暂停原因，释放运行位置。快照缺末项时不确认 |

执行者另补跨组件回归。无法核实启动时间的进程登记移到 `.json.unverified`，只供排查。已完成的回执不再注册取消监听。

- 步骤 10 的 C 组命令重跑 12 包 879 通过。Runtime 331、任务服务 116、会话 357、名册 50、远端代理 25。见 `v1-c-round3/c2.log`。
- `pnpm --filter "./packages/*/*" test` 第二次 4659 通过、14 跳过。第三次 4667 通过、14 跳过、1 失败。重启后找不到已批准的文本包哈希。全量构建后原断言通过，未定位具体产物。最终 `v1-c-round3/batch4.log` 记录 97 个项目、95 个有测试，4668 通过、14 跳过、0 失败，含 Runtime 331 项。此命令不含仓库脚本和 Web。
- 8 包编译通过。额外用 `tsc --noEmit` 严格检查测试文件仍报 42 条，均在本轮未改行。Space 验收 20、RPC 模拟参数 1、代理夹具 10、Space 旧夹具 11。包级配置排除了测试文件。见 `v1-c-round3/type-tests-final.log`。

**C 第三轮遗留（报告原文）**

- 计划要求的 C 组和组合测试均通过。附加的生成文档校验与测试夹具严格类型检查仍有上文列出的失败，未改其他包的生成物和无关夹具。
- 覆盖限于服务、真实账本和本机回环或受控传输。未连接 EV、EV2、模型提供方或外部引擎账号，未做真实双机断电、桌面交互、各系统沙箱强杀和孤儿进程回收实验。未确认的远端停止会报告失败，等待后续重连核对。
- macOS 的 ps lstart 只精确到秒，同秒 PID 复用仍有风险。无法确认启动时间的登记保存在 .json.unverified 供排查，不再用于发信号。

#### D　协议补全

| 第二轮发现 | 第三轮处理和回归 |
| --- | --- |
| 无索引时搜索翻页重复或漏项 | 非空搜索只走全文查询。缺端口拒绝。按更新时间降序、编号升序分页。用 JSONL、SQLite 和 Host 验跨组三页不重不漏 |
| 有索引时返回内部手会话 | 在分组、计数和截断前排除手会话。核对列表、浏览和搜索结果 |
| 同时等快照，一端流量会撤掉另一端 | 按链路、上游编号、代次和来源 epoch 暂存。单来源限 4096 条或 8 MiB，整条链路限 256 个来源或 32 MiB。单来源发 4097 条只撤该路 |
| 撤订同步抛错后不再重试 | 同步抛错和异步拒绝都在原链路退避重试，间隔从 250 毫秒到 30 秒。开订和消费配对码前核对撤订能力 |
| 自进化设置发布失败仍生效并通知 | Host 将设置与版本放进同一份草稿。成功才调度和通知。注入失败后核对原版本、调度和零事件 |
| 插件启停先应用编辑，后发布版本 | 先原子保存目标、版本和禁用清单，再执行编辑。明确拒绝就还原。结果不明保留目标并报 `RECOVERY_BLOCKED`，下次就绪按原版本重放。恢复禁用或回退优先。失锁后由下一任接手 |

按实际组合逐名核对方法。本机启用英语学习的组合覆盖 D 的 138 项。两万任务回归加入真实续跑关系和跨设备排队切换。回环实测一端断开，另一端继续收。另修显式选择浏览器后仍处于等待状态的问题。

编排方批准 D 修改共享契约。`sessions.panel` 的 `childFacts` 按子智能体编号返回模型、累计用量和活动。保留零用量，不传正文、思考和工具参数。E 一次读取，渲染进程不改。已有快照的 1000、10000 条会话各读面板 5 次，归档事件、会话页、全量读取和存储访问均为 0。首次建立快照不在断言内。

- `pnpm --filter @actspace/agent-host --filter @actspace/tool-space --filter @actspace/tool-space-remote test` 通过 187、57、17 项。连同其他分包，Vitest 去重 887 项通过。`node --test scripts/test/service-domains.test.mjs` 和 `node --test scripts/test/host-blocked-process.test.mjs` 分别 14、3 项通过。见 `d3-required-current.log`、`d3-extra-final.log`、`d3-domain-current.log`、`d3-node-final.log`。
- 追加面板后计划三包改为 190、57、17 项通过。共享包 498、投影缓存 19、任务服务 116、Runtime 定向 4 项通过。见 `d3-panel-*.log`。与前一轮不相加。

**D 第三轮遗留（报告原文）**

- D 复验的部分项、新发现和建议均已处理。仓库生成文档检查仍待主会话复跑。单一来源 4097 条溢出已验证隔离。若整条链路的未知来源数或总字节达到保护上限，尚未匹配的观察可能需要一并重同步。
- 浏览器切换使用真实本地套接字和模拟桥接程序，未启动 Chrome 或桌面界面。插件编辑端口使用夹具，使用真实设置文件和持久化中间状态重开验证恢复，未在真实插件构建部署中途杀进程。CLI 使用临时数据和模拟模型，没有访问外部服务。

### 步骤 12　2026-12-12 20:46　E 切换桌面主进程（`b6f91e7f`）

依据 `v1-e-report.md`。**桌面主进程已改成转发，进程内内核已删除。** 当时 B、C、D 第三次独立复验和 E 首次独立验收进行中。以下是 E 的交付和自测记录。

#### 启动、转发和退出

- 主进程取得启动权，用 `process.execPath`、`ELECTRON_RUN_AS_NODE=1` 和 `host serve --desktop --replace` 拉起服务。每个新子进程用新令牌，只经 Node IPC 发送。核对回环地址、进程归属、数据根、状态和 epoch 后用 `auth.local` 认证。重连复用当前令牌，连续最多重试 3 次，稳定 30 秒后重置。
- 本机和远端共用 `DesktopRpc`。远端只转发一次。主进程保留原生对话框、更新、快捷键和窗口。删除旧连接注册表、模型写入链和凭证存储。服务失败时不回到进程内运行。受阻时可以取消、停用问题插件或回退后重启。
- 设置按 `SETTINGS_OWNERS` 分流，桌面只存 7 个客户端字段。组合修订号核对两端冲突。名册列表、初值和变更过滤 `agt_main`，显式指定的普通实例保留归属。子智能体面板读 `childFacts`。渲染进程未改。Web 只改了 6 个测试文件。
- 按代次隔离观察。重提前先查原提交号，按已确认偏移续传附件。输入附件每个上限 20 MiB，会话图片上限 25 MiB，每块 256 KiB，核对分块和整体。退出从同一单调时钟起算，服务 15 秒、桌面 35 秒。强停前复查子进程身份。

#### 构建和测试

| 命令 | 执行者结果和证据 |
| --- | --- |
| `pnpm --filter @actspace/desktop build:electron`、`pnpm --filter @actspace/desktop test` | 构建通过。定向 6 文件 231 项通过。桌面单跑 3482 通过、5 跳过，追加恢复和子会话测试后全仓运行中 3485 通过、5 跳过。迁出的 11 个领域测试文件 52 通过、1 跳过。旧主进程测试清单 68 项，未确认旧断言全部等价迁移。见 `e-focused.log`、`e-desktop-final.log`、`e-moved2.log`、`e-retired-tests.txt` |
| `pnpm typecheck`、`pnpm build`、`pnpm test:agent-host:process` | 均退出 0。进程 34 通过、1 跳过。未设 `ACTSPACE_UPLOAD_FAULT_DIR`，未测磁盘写满。见 `e-tc-final.log`、`e-build-final.log`、`e-process-final.log` |
| `pnpm gen:contract-matrix`、`pnpm test:contract-matrix`、`pnpm check:docs`、`pnpm check:hot-path-reads`、`pnpm check:scale-tests` | 通过。矩阵 5/5。规模检查 11 个入口，6 个待补。B 早先报 31 处旧桌面路径，E 更新后通过。见 `e-matrix-tests.log`、`e-docs-last.log`、`e-scale-last.log` |
| `pnpm check:home-layout`、`pnpm check:ipc-channels`、`pnpm install --offline --frozen-lockfile --lockfile-only --ignore-scripts` | 通过。注册检查覆盖 224 个通道，含 201 个调用、4 个发送和 19 个事件。未在窗口逐个触发。见 `e-home3.log`、`e-ipc3.log`、`e-frozen.log` |
| `pnpm check:packages` | E 报告时失败。102 份包清单、76 项插件、加载器和共享模块通过。官方技能参考 5 份过期、1 份应删。见 `e-packages-last.log`。提交 `b6f91e7f` 已更新这 6 处，报告没有更新后的整条命令结果 |
| `pnpm --filter @actspace/web typecheck`、`pnpm --filter @actspace/web test` | 类型检查通过。测试 175 通过、1 失败。见 `e-web.log` |
| `pnpm test` | **失败**。两次见 `e-test.log`、`e-test-final.log`。后一次工作区并发为 2。脚本 316 通过、11 失败、1 跳过。包测试 99 包通过、3 包失败。CLI 52 项通过 |

#### 当时仍在修的 4 项

| 项目 | 失败原因和复查入口 |
| --- | --- |
| 脚本 142、170 | 分别加载 connections 副本和全部 Host 副本。声明检查已过，加载时无法从 `host.cjs` 具名导入 `HostClient` |
| 脚本 171 | 损坏的 `stats-read-model` 触发回退。重新装配缺 `actspace.host.methods`，真实 Host 仍为 `blocked` |
| Web 1 项 | `connection/test/hosts-store.test.ts` 的配对限速失败。旧判断用 `RATE_LIMITED`，服务返回 `LIMIT_EXCEEDED` |

脚本复验命令为 `node --test --test-name-pattern='^connections:|^all Host entries|^a copy whose apply' scripts/test/host-roundtrip-process.test.mjs`。见 `e-copies-rebuilt.log`、`e-start-pending.log` 和 `e-start-nested.log`。后两份用临时 Node 加载钩子记录异常链。

其余脚本中，1、4 对应已更新的插件参考。22、137、158、251、238、308 已定向通过。另两个失败包中，harness-repo 历史测试复跑 4/4。Runtime 两个超时文件单线程通过，文本包重启断言在完整构建后通过。见 `e-history-retest.log`、`e-runtime-retest.log`、`e-context-rebuilt2.log`。全仓复跑见 V2 步骤 4。

#### 打包和实机证据

所有者指定本轮只验 ad-hoc。用 `ACTSPACE_MAC_CODESIGN_IDENTITY="" ACTSPACE_MAC_ADHOC_SIGN=true ACTSPACE_MAC_NOTARIZE=false pnpm package:desktop` 生成应用、DMG 和压缩包。早期严格校验失败。裁剪两条工作区自链接，重签嵌套应用和框架，保留 nono 原签名。最终 `codesign --verify --deep --strict --verbose=2 dist/desktop/ActSpace.app` 退出 0。见 `e-package5.log`、`e-signature5.log`、`e-sign-verified5.log`。

`pnpm dev:log` 在临时目录拉起开发应用。CDP 检查空列表、名册、设置和首页。验后向本次实例发 TERM，监听任务退出 1，无残留。见 `e-dev3.log`、`e-dev3-empty.json`、`e-dev3-remaining`。

所有者允许 Computer Use 验收自行启动的本分支构建。执行者用临时数据根、桌面目录和工作区。`gpt-6.1-sol` 只操作第四次打包的临时副本，主进程 94928、服务 95263。副本按最后的裁剪和签名步骤处理，见 `e-sign-trial4.log`。未打开安装版。原生截图、辅助功能树和退出回执在 `native_check` 会话。文件截图均来自 CDP，原图未入库。

| 验收点 | 结果 | 方法和证据 |
| --- | --- | --- |
| 握手与隔离 | 通过 | 原生副本核对进程和临时目录，服务就绪。见 `e-native-identity`、`e-native-roots`、`e-native-pids`、`e-native.log` |
| 新会话与名册 | 通过 | CDP 用回环模型发消息，新会话出现。名册有两个外部引擎，无默认记录。见 `e-cdp-first.json` |
| 审批 | 通过 | 原生窗口拒绝 pwd，看到拒绝结果。CDP 另验重启后无待审批。见 `e-cdp-restored.json` |
| 流式刷新重订 | 通过 | 原生窗口运行中按 Cmd+R，同一会话恢复。中途见第 1–4 段，终态 10 段各一次，回到空闲。CDP 另见 `e-cdp-reconnect.json`。刷新未中断服务进程 |
| 工具进度 | 通过 | 原生窗口看到写入和已编辑，临时文件内容已核对。CDP 从预加载桥收到两个进度事件。见 `e-native-file`、`e-finalui-progress.json` |
| 25 MiB 会话图片 | 通过 | CDP 经预加载桥读取临时 PNG 产物。RPC 测试按 100 块重组，逐字节相同。未走输入框上传。见 `e-native-image.json`、`e-image.log` |
| 服务重启和设置恢复 | 通过 | CDP 经桌面发起重启。过早查询有一次连接被拒。新 epoch 就绪后会话、设置和列表恢复。后续改为先等旧进程退出。见 `e-cdp.log`、`e-cdp-restored.json` |
| 旧代理观察 | 通过 | CDP 接第二个回环 CLI，建会话、观察并提交。收到增量、日志更新和完成事件。移除后连接数为 0。见 `e-native-peer.json`、`e-native-remove.json`、`e-finalui-restart.json` |
| 退出无残留 | 通过 | 原生 Cmd+Q 退出码 0。核对应用、子树和回环夹具均退出。`e-native-remaining` 为空 |

#### 包内 Node 和回环测量

Electron 内置 Node 首轮跑 `scripts/test/desktop-service.test.mjs` 和 `scripts/test/desktop-forwarding.test.mjs`，10 项通过。最终包内 Node 跑服务测试 3/3，覆盖就绪前后断管、认证、SQLite 和 esbuild。转发脚本只改模块路径指向最终包，2/2 通过。重启后 epoch 变化，按原提交号查到同一任务。见 `e-package5-node.log` 和下表。

空目录、单会话、模拟模型。每类读取串行采样 20 次。下表单位为毫秒。首增量从提交算到首条 live 或 projection，不能当作首个模型文字的耗时。

| 证据 | 首增量 | 列表中位数 / P95 | 面板中位数 / P95 | 子进程退出 / 外层回调 |
| --- | ---: | ---: | ---: | ---: |
| `e-electron-node.log`、`e-deadlines.log` | 25 | 0.47 / 0.76 | 0.33 / 0.63 | 15018 / 35001 |
| `e-final-electron.log` | 33 | 10.22 / 31.47 | 1.35 / 5.88 | 15016 / 35004 |
| `e-package5-forwarding.log` | 16 | 0.49 / 0.90 | 0.30 / 0.43 | 15015 / 35002 |

退出计时用真实卡死的测试子进程。外层故意卡住清理任务，记录回调，未实际调用 `app.exit`。最终应用已验严格签名和包内 Node。最后生成的 DMG 未挂载安装。Developer ID 加固和公证未覆盖。

### 步骤 13　2026-12-12 20:49　E 首验时系统重开应用，访问了真实目录

以下时间为北京时间。依据是 `tmp/service-boundary/v1-e-verify.md` 和编排方通报。下文证据路径都相对 `tmp/service-boundary/`。

- **经过**　脚本启动隔离主进程 16383 和服务 16390。20:49:55 按 Cmd+Q 后正常退出。Computer Use 为确认窗口消失，又调用了 `getAXState`。20:49:58.116 系统收到重启请求。20:49:58.119，launchd 拉起仓库里的 `dist/desktop/ActSpace.app`，PID 20528，父进程 1。
- **影响**　系统重开没有继承隔离环境。据编排方通报，这次启动访问了真实的 `~/.actspace` 和 `~/Library/Application Support/ActSpace`。启动失败前创建了 `host.json`、`host-launcher/`、`host-admin/` 和 `tmp/english-learning-audio`。这次启动不算通过。
- **处置**　立即停用窗口操作。核对分支路径、启动时间和 PID 后，只向 20528 发 SIGTERM。20:51:11 已查不到该进程。验收人没有进入真实目录复查、删除或修复。目录由所有者处理。
- **新增规则**　按 `EXEC-RULES.md`，只用自己的脚本启动本分支构建。`HOME`、`ACTSPACE_HOME`、`ACTSPACE_DESKTOP_DATA_DIR` 都指向 `tmp/` 下新建的目录。每次调用 Computer Use 前先核对 PID 仍存活，只操作该进程已有的窗口。禁止用 Computer Use、Dock、`open -a` 或系统重开启动。退出后只从系统查进程，不再查询窗口或辅助功能状态。
- **复查**　脚本另起隔离进程 20547 和服务 20553。20:55:51 按 Cmd+Q 后退出码 0。未再查询界面。20:57:54 按 PID、路径和端口查无残留。见 `verify-e/{pids,window.log,ax-reopen.log,ui/pids,ui/window.log,ui/exit.log}`。

### 步骤 14　2026-12-12　E 首次独立验收不通过

在 `b6f91e7f` 上验收。原生操作由 `gpt-6.1-sol` 执行。原图未入库。其余用 CDP、IPC 和回环服务另验。

| 验收点 | 结果 | 方法和证据（相对 `verify-e/`） |
| --- | --- | --- |
| 握手、工具进度、审批 | 通过 | 第二个隔离窗口显示工作区。原生发送任务，看到写文件进度，打开差异，拒绝命令。审批请求和结束各一次。见 `ui/window.log`、`ui/approval.png`、`ui/events.jsonl` |
| 流式刷新、退出 | 通过 | 原生看到 E02 后按 Cmd+R。E01 至 E12 最终各一次。退出见步骤 13。见 `ui/timeline.log` |
| 服务崩溃重连、图片、普通远端观察 | 通过 | CDP 读到换代和任务完成。预加载读 25 MiB 产物，RPC 共 100 块，摘要一致。回环重启保留会话号。见 `ui/crash.log`、`ui/image.log`、`ui/peer.log` |
| 旧代理重启后观察 | 失败 | 回环对端只接收一次，本机任务完成，重启后渲染投影缺整条助手回复。见 `proxy/journal.log`、`history/check.log` |

`node --test --test-concurrency=1 scripts/test/desktop-forwarding.test.mjs scripts/test/desktop-service.test.mjs` 通过 12/12。包内 Node 通过 3/3。临时签名严格校验通过。七项必改中，前六项见步骤 15。第七项旧代理观察交 V2。

### 步骤 15　2026-12-12 21:37　B、C、D 第四轮，E 第二轮（`65601646`）

各包按 `v1-*-report.md` 修复。B、C、D 对照 `verify3` 和 `verify4`，E 对照首验和 `verify2`。以下数字各自统计，不累加。

**B 订阅删除和回执**　第三次复验有两项必改。删除 Space 占着订阅队列等邮件投递，回执进不了队列。清理失败后恢复还会带回已无密钥的订阅。`im/subscription` 先发布清空状态，退出设置和订阅两个队列后再等该 Space 的投递。发布后清走内存记录，清理孤立游标，拒绝迟到写入。

- `node --test --test-name-pattern='^Space deletion|^Deleted subscription' scripts/test/service-domains.test.mjs` 通过 5 项。`pnpm test:agent-host:process` 42 通过、1 跳过。
- 第四次复验不通过。以上两项和游标残留都已修。新增一项必改。游标清理失败让已经发布的创建请求报错。重试会创建两条订阅，同一周期投递两次。

**C 停止与续跑**　第三次复验有六项必改。第 1、2、6 项由 C 处理。调序后按目标任务领信、撤信和选择远端观察。再次停止时，即使本地已结束也要确认远端结果。新结果可唤醒普通失败的协调者，保留主动暂停。

- C 计划组 12 包 889 项通过。`pnpm --filter "./packages/*/*" test` 4692 通过、14 跳过。见 `v1-c-round4/batch.log`。
- 第四次复验不通过。第 2、6 项已修。第 1 项仍失败。B 排到 A 前面时，信箱跳过 A 的通知，日志却拒绝领取后面的信。
- 第 3、4、5 项和 E 第 7 项按 `v2-carryover.md` 转给 V2。旧代理持续遇到服务错误会卡住，短期限流会永久结束恢复，三次中断后还会等不存在的续跑。调用方在半句时重启还会丢整条回复。V2 要逐项重验。

**D 订阅容量和插件启停**　第三次复验有两项必改。多路等待快照会互相挤占缓冲。合法长名插件在编辑前就被拒绝，后续开关受阻。`connections` 在开订前预留额度。每路最多 4096 条或 8 MiB。每条链路最多同时等 8 路，给 Host 留 1 路。超额只拒绝新请求。插件只截短临时编辑名前缀。确认未编辑就回滚并清除目标，应用结果不明才保留。旁聊和子会话面板也排除内部手会话。

- `pnpm --filter @actspace/agent-host --filter @actspace/tool-space --filter @actspace/tool-space-remote test` 分别通过 192、57、17 项。
- `v1-d-verify4.md` 通过。两项必改和两处手会话检查均通过。五路合计超过 32 MiB 时第五路仍收到 72、73。七路在快照前全断开时，要等上游答复才释放名额。未在真实套接字上压满缓冲，未实等超时或在生产插件编辑中途杀进程。

**E 搜索、离线、复制、冲突和撤订**　主进程修了六项。本机搜索不再发给远端。第 51 个结果可沿游标取回。恢复远端离线缓存。复制向前翻到首段。模式冲突返回结构化的 `AGENT_MODE_CONFLICT`。限流后重试撤订。

- `pnpm --filter @actspace/desktop test` 3493 通过、5 跳过。`node --test scripts/test/desktop-forwarding.test.mjs` 通过 2/2。
- 第二次复验不通过。首轮六个原例都通过。第 1、2、4、5 项已修。第 3 项迟到的旧页会覆盖新页。第 6 项在同一连接恢复观察时仍会漏撤临时订阅。

**步骤 12 的四项失败**　B 修正插件副本的模块解析。连接和工作区清单补上方法与配置端口依赖。原三个进程用例复跑 3/3，见 `b3-copies-roundtrip.log`。E 获准改 Web 配对限速识别，只认 `LIMIT_EXCEEDED`。`pnpm --filter @actspace/web test` 36 文件 176 项通过。见 `e-web-followup-test.log`。

### 步骤 16　2026-12-12 21:58　B、C 第五轮（`0a818abe`）

**B**　订阅发布成功后，清游标、读凭据、刷新来源失败都不改写提交结果。发布前失败仍回滚。按原回复号读投递结果，恢复时重建待处理数，删除排空期间拒绝重复归档。

- `node --test scripts/test/subscription-publication.test.mjs` 旧实现 0/4，修后 4/4。CLI 52、Host 204、发布脚本 10 项通过。进程 61 通过、1 跳过。
- `v1-b-verify5.md` 通过。一项必改和三项后续均已修。单删和删 Space 后各建一条，恢复后每路只投递一次。邮件收发和下游用替身。手动推进时钟，只验下一次刷新或重启。未验长期故障或外部服务。

**C**　信箱和日志按同一规则筛选当前任务能领的信，再按入箱次序领取。链结束时只撤本链未读通知。服务、日志、Agent 分别通过 120、153、26 项。Space 95 通过、16 个旧名册用例失败。Runtime 351 通过、1 个插件副本用例失败。共享模块清单和插件身份检查也未过。V2 换夹具、补登记后重跑，见 V2 步骤 4。

`v1-c-verify5.md` 不通过。调序问题已修。新增一项必改。超时取消只写完 `operation-start` 就中断，重开后旧通知无人能领，候选清单也有残留。

### 步骤 17　2026-12-12 23:33　C 第六轮，E 第三至五轮（`e4da3879`）

**C**　`agent-service` 从操作开始就登记待撤通知。重开补撤，不重跑操作。所有任务和信件都处理完并刷盘后才移出候选清单。原探针依赖已删的运行器。执行者从 `0a818abe` 隔离提取服务包，只叠加本轮测试和修复。账本用例从 35 通过、4 失败到 39 全过。共享树 `pnpm --filter @actspace/agent-service --filter @actspace/session-journal test` 分别通过 123、152 项。

`v1-c-verify6.md` 通过。超时前后截断重开 18 次无残留。原 50 个截断样本全过。补撤时再中断，另验 31 个截断点、93 次重开。用真实 JSONL 前缀，未做物理断电或磁盘故障实验。

**E 第三轮**　`remote-hosts/session-cache.ts` 在同一查询内保留较大日志序号。临时观察按真实连接归属释放。移除再加主机拒收迟到页，全文检查每页游标。定向 42 项通过。桌面类型检查当时受 V2 接口变更影响未通过。`v1-e-verify3.md` 确认第 6 项和两条后续通过。第 3 项仍失败。编辑重发后序号从 44 降到 32，离线重开仍显示旧的 44。

**E 第四轮**　同一查询改比更新时间和重写标记。定向 47/47。`v1-e-verify4.md` 确认同一查询通过。跨页仍失败。正常时钟下，新首页能接上旧早期页。离线翻页和复制读到已替换的提问。模拟时钟回拨 24 组全错。同毫秒同序号且标记在窗口外时，12 组错 7 组。

**E 第五轮**　V2 A 提供 `historyGeneration`。主进程按服务和会话只读最高代次。读页或观察发现新代次就让旧页、面板和子会话缓存一起失效。拒收迟到的旧代响应。只在同代同查询内比序号。缺页拒读，复制不跨代拼接。

- `pnpm --filter @actspace/desktop typecheck` 通过。`pnpm --filter @actspace/desktop exec vitest run src/main/test/{session-cache,remote-host-panels,service-bridge,service-observations}.test.ts` 通过 63/63。转发子进程 1/1。回环跨页 16/16，组合 147/147，含时钟回拨和同毫秒。见 `e5-cross-final.log`、`e5-matrix-final.log`。
- 原探针有的要求读回旧页或接受迟到响应，原样运行退出 1。执行者另用副本改为断言换代、拒收和缺页失败。以上为自测。未验真实窗口、剪贴板写入和签名打包。第 3 项等独立复验。

编排方确认 A 已通过独立复验。B、C、D 的通过结论限于各自复验范围。V2 B 已自测四项旧代理问题，C 界面合入 `b920bbab`。见 [V2 执行记录](../20261212-service-boundary-v2/execution-process.md)。

### 步骤 18　2026-12-13　E 第六次窄复验通过（`1e08dcca`）

第五次复验中，离线缓存原五项通过。首次看到 `historyGeneration` 却会撤掉在途的面板和预览读取。修后首次建立代次保留在途读取。已知代次变大时仍拒收旧结果。

第六次以 `b920bbab` 加缓存修复作对照。首次读到 0 和 1 都不再误报。受控回放 193 组。原五项再过，覆盖离线翻页和复制文本、缺页拒读、跨代和同代迟到、中止重开。用回环双服务、真实 IPC 处理器和 jsdom。未开窗口。见 `v1-e-verify5.md`、`v1-e-verify6.md`、`verify-e/verify6/first.log`。

P0 第 4 项留下的判断编号过期见 [V3 步骤 8](../20261212-service-boundary-v3/execution-process.md)。分支全量检查见 [V2 步骤 16](../20261212-service-boundary-v2/execution-process.md)。

## 遇到的问题

- 实验 3 第二轮重连反复配对，触发限流。第三轮每组只配对一次，改用 `auth.resume`。10 组恢复连接 182 次。双 Host 两端各中止 93 次，82 个逻辑写入点都覆盖了写入前后。`node tmp/service-boundary-p0/exp23/audit.mjs recover-m2L8kJ` 核账通过。
- 实验 4 原报告在监听回环时遇到 `EPERM`，退出 2。编排方在沙箱外用原命令补跑，步骤 1 采用补跑结果。
- A 收紧转发结果时出现循环类型，拆开直接成员与转发成员后通过。测试遍历类型过宽，改用 `BridgeSpec` 约束。误在包内执行的根脚本已回根目录重跑。
- 并行初期 `pnpm check:docs` 报设置插件 README 与旧构建清单不符，共 3 项。B 刷新装配清单和产物后，B、C 均报告文档和包检查通过。
- 默认 Harness 一度暴露多余模块，无来访端口时也缺 `tools.space.visitors`。B 缩到允许列表，D 补空执行器表，B 重建内置源码和组合。D 的 `d-identity.log` 曾报 C 的三个跨包值导入。C 改用类型导入，D 将模块级 WeakMap 改为每个 Host 自有登记表，后续 B、C 的插件身份检查通过。
- 并行构建期间出现临时文件缺失和超时。B、C 降低并发或分开重跑，D 单独复跑 Space。保留原期限和断言。C 提出的图像检查保留旧模型问题由 B 修复并补测。

## 跳过或推迟的事项

- B 第三次复验另留两项。系统提示词两次替换之间若进程退出，重开会读到新正文和旧版本。最终校验被拒前，运行时也可能读到随后撤回的正文。见 `verify-b/round3/prompt-exit.log`、`prompt-read.log`。第五次复验只判订阅相关修复。
- C 第三次复验另记名册写入失败后只更新一部分、创建冲突后查询断线、中断通知已读后取消未开跑续跑没有第二封信。见 `verify-c/round3/{models,remote,wake}.log`。第六次复验只判撤信和候选清单。
- E 第二轮另修恢复弹框跨代操作和移除主机后的迟到面板。首验还记录上传中断后换号、混合设置部分保存、缺失会话的返回值、预览编号和强杀后残留的写锁。见 `v1-e-verify.md` 的后续项。未在窗口逐一操作全部 226 个桥成员。

- 四项旧代理问题转入 V2 B。未实测真实语音播放、系统剪贴板和 Developer ID 签名。
- 本轮未连 EV、EV2、真实模型提供方或外部引擎，未实装 systemd 或验证真实 SSH。原生沙箱及跨平台进程清理的验证边界见步骤 6。
- V2 用正式实现复验切换、归档、收据和裁决落盘前中止。V3 复验只有判断编号过期而人工按时答复的情况。

## 待用户确认

**C 手工添加的文本模型**　当前在工具能力为 `unknown` 时仍允许选择，界面保留未知。撤销凭证立即下线，明确不支持的能力不推断为可用。待确认是否保留这一选择规则。

所有者已定本轮只验 ad-hoc。步骤 13 涉及的真实目录由所有者处理。

## 夜间模式补充记录

- 用户已批准设计、计划和执行，授权执行者决定包内技术细节。客户端包和 Web 测试范围见步骤 3、8。
- P0 只在隔离目录操作，用临时 Electron 副本做本地签名。回环使用试验身份和固定模型，按记录的 PID 中止试验进程。未接入真实服务、模型或用户数据。
- 沙箱阻止本机回环和 Unix 套接字监听时，执行者仅申请对应测试命令放行并复跑。B 用本机缓存离线安装与部署，下载 0。C 的 macOS 进程身份读取及原生 Seatbelt 残留实验提权遭自动审批拒绝，环境禁止这类提权，未将模拟清理计作实机通过。
- 编排方已合入至 `b920bbab`。所有者允许在已启动的本分支窗口用 Computer Use 验收。步骤 13 记录了误触真实目录的事故和新增限制。执行结束后再写验收摘要。
