# 服务边界 V1 服务独立 — 执行过程

## 基本信息

- **关联计划**　[V1 服务独立](../../exec-plans/active/20261212-service-boundary-v1/README.md)。前置验证见 [P0](../../exec-plans/active/20261212-service-boundary-p0-verify.md)。
- **执行模式**　夜间，按包编排。分支 `refactor/server-desktop-boundary`。
- **开始时间**　2026-12-12 15:11（北京时间，按 V1 放行记录）。下文一并记入此前的 P0 验证。
- **结束时间**　执行中。A 已提交，B、C、D 并行实现，E 等待联调。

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

### 步骤 2　2026-12-12 15:28　A 交付共享契约

交接报告为 `tmp/service-boundary/v1-a-report.md`。提交 `5ee4aaa3` 只涉及 `packages/util/shared` 下 24 个文件。渲染进程入口和通道不变。下列结果只覆盖共享契约。

| 包内位置 | 交付 |
| --- | --- |
| `src/desktop-bridge/contract.ts`、`routes.ts` | `desktopBridgeRoutes` 覆盖 29 组、226 项。137 项同名调用，29 项由适配器翻译，23 项拆开做，20 项留在 Electron，2 项只在预加载层，13 项接 Host 主题，2 项接会话主题 |
| `src/host-protocol/` | 原 41 个方法去掉 `host.setModel`，保留 40 个，新增 168 个，共 208 个。定义具名参数、结果、登记策略，以及启动、设备、恢复、事件、转发、设置和传输类型 |
| `src/runtime-v2/`、`src/ipc/` | 支持模型连接编号和清除选择。日志用 `session/model-set`，快照用 `modelSelection`。同步名册和模型相关的桥类型 |
| `contract-tests/host-protocol.types.ts`、`src/test/service-boundary.test.ts`、包配置及 README | 增加全表类型检查、编译反例和 9 个运行时用例。类型检查覆盖测试，发布构建排除测试 |

#### A 的七项决定

1. **方法表。** 保留 `HOST_METHODS`，只从 `HOST_METHOD_SPECS` 生成。协议层检查方法名和请求外壳。全局插件按方法名登记一次，负责验参并提供能力版本。`bridge` 复用桥签名，`rpc` 单列签名。无参用空对象，标量按 `field` 包装，配置写带 `expectedRevision`。
2. **握手和进程控制。** 握手、事件、模型方法有不兼容改动，协议升到 `actspace-host/2`。双方报程序版本和实际能力版本。缺能力回 `MISSING_CAPABILITY`。Node IPC 用 `DesktopHostStart` 和 `DesktopHostStartupResult`，本机用 `auth.local` 认证。恢复走 `recovery.status`、`recovery.disable`、`recovery.rollback` 和 `host.restart`。正常退出用 `host.shutdown`。替换只交本机 HostAdmin 核对 `HostReplacementRequest`。
3. **转发。** `hosts.call` 只转一跳，按目标方法约束参数和结果。订阅按连接、编号和代次隔离，撤订带代次。外层用入口握手的 `epoch`。仅在 `sourceHostId` 和 `sourceEpoch` 相同时比较原 `cursor`，允许跳号。重连换代，先取快照和输出起点。`HostEvent` 用于校验前输入，发布用 `HostNotification`。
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

### 步骤 3　2026-12-12　B、C、D 并行，E 等待联调

共享包已冻结。缺字段时把文件、类型、原因和改动要求记入 `tmp/service-boundary/contract-requests.md`，由编排方交 A 处理。以下是交接事项，尚未验收。

| 负责人 | 接手范围和检查点 |
| --- | --- |
| B | 接 Host、CLI 的握手、启动令牌、独立恢复、设备、监听、退出和锁替换。去掉旧模型整份写入和重启。设置插件按归属和版本写。更新 Host 与进程测试。**追加 `packages/client/client`**，在 `src/host/client.ts` 和 `client.test.ts` 接程序版本、能力表、本机认证和事件来源校验 |
| C | 先在 `packages/session/session-journal/src/core-codecs.ts` 登记 `session/model-set`，再接保存、清除、投影和恢复。落实默认实例、公布过滤、删除检查、`applyRemote`。续跑排到队首，复验停止、叫醒和统计 |
| D | 在 Host 的 `rpc.ts`、`observation.ts`、`live-output.ts`、`desk.ts` 接登记、订阅、工具进度和任务回程，去掉 `host.setModel` 和旧错误消息解析。接连接插件单跳转发、释放订阅、Space 选路及语音合成和分块 |
| E | 按路由接桌面适配、网关和 IPC 参数检查。合并设置，过滤列表、初值和变更里的默认实例。删整份模型替换、读密钥和等重启路径。接本地播放、系统打开、33 毫秒合并和重连。**Web 仅可改 `apps/web/src/test/helpers/` 的协议名常量**。把 `fake-host.ts` 里的旧值改为 `actspace-host/2` |

## 遇到的问题

- 实验 3 第二轮重连反复配对，触发限流。第三轮每组只配对一次，改用 `auth.resume`。10 组恢复连接 182 次。双 Host 两端各中止 93 次，82 个逻辑写入点都覆盖了写入前后。`node tmp/service-boundary-p0/exp23/audit.mjs recover-m2L8kJ` 核账通过。
- 实验 4 原报告在监听回环时遇到 `EPERM`，退出 2。编排方在沙箱外用原命令补跑，步骤 1 采用补跑结果。
- A 收紧转发结果时出现循环类型，拆开直接成员与转发成员后通过。测试遍历类型过宽，改用 `BridgeSpec` 约束。误在包内执行的根脚本已回根目录重跑。
- 第二批并行期间，`pnpm check:docs` 在包说明检查报 3 项差异。`packages/settings/README.md` 标为全局、默认开，`packages/README.md` 也标为全局。检查器读到的构建清单把它归为库，无默认开关。归 B 核对登记和构建产物后复验。单独运行 `node scripts/check-current-docs.mjs` 通过。

## 跳过或推迟的事项

- 本机无有效签名身份。ad-hoc 常规校验通过，额外的深度严格校验失败。Developer ID 加固包待用户确认，E 复验严格签名、完整启动退出和协议恢复。
- A 未做跨包编译、进程联调、Web 测试、回环性能、真实播放或 Electron 交互验收。B、C、D 先分测再联调，E 切换后做整体验证。编排方收尾时汇总 history。
- V2 用正式实现复验切换、归档、收据和裁决落盘前中止。V3 复验只有判断编号过期而人工按时答复的情况。

## 夜间模式补充记录

- 用户已批准设计、计划和执行，授权执行者决定包内技术细节。A 没有新增待确认的产品问题。编排方补定客户端包和 Web 测试助手的归属，见步骤 3。
- P0 只在隔离目录操作，用临时 Electron 副本做本地签名。回环使用试验身份和固定模型，按记录的 PID 中止试验进程。未接入真实服务、模型或用户数据。
- 编排方提交了 P0 文档和 A 的共享契约。执行过程随计划更新，执行结束后再写验收摘要。
