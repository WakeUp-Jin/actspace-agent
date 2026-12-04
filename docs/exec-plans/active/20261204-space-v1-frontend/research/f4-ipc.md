# F4 调查：Space V1 前端 IPC 怎么接

调查日期 2026-12-04，分支 `feat/multi-agent-v1`（HEAD e1ea05ba）。只读调查，没改任何仓库文件。
路径都相对仓库根。行号带 `~` 的是约数（读的时候记的范围），执行时请以 grep 结果为准。

结论先说：

1. 加一个 IPC 域要改 8 类文件，最近的完整范例是「Harness 自进化」（`harnessEvolution`），清单见第 1 节。
2. 桌面端本地会话没有 observe/unobserve，只有「全局推送事件 + 快照读 + `setObserved` 保留提示」。真正按 `subscriptionId` 订阅的只在 Host 协议里（给远程适配器用）。Space 实时推送建议照资源监控的 `watch` + 快照 + 推送 + 窗口关闭自动退订做，见第 2 节。
3. `ProfileServices` 现在只登记了 `space.roster`，缺 `space.service`、`space.board`、`im.subscription`，执行者要补，见第 3 节。
4. 新建会话的 IPC 入参还没有 `agentId`；列表项类型已经带 `ownerAgentId`/`space`。需要改的点见第 4 节。
5. 密钥只进不出：订阅账号的密钥走 SettingsStore 的 `providerCredentials`，读回来只有 `hasSecret`，见第 6 节。

---

## 1. 新增 IPC 的七步对应到文件

规范原文：`docs/design-docs/frontend/front-preload-bridge与mock规范.md`（七步：通道常量、契约、主进程注册、入参校验、mock 默认、调用方、`pnpm check:ipc-channels`）。

范例域：`harnessEvolution`（提交 d8f34baf 做 shared、main、guards、契约测试；68f5ed6a 做渲染端页面）。

| 步 | 做什么 | 范例里的文件（行号） | Space 要新建或改的文件 |
|---|---|---|---|
| 1 通道常量 | 在共享通道表加常量 | `packages/util/shared/src/runtime-v2/fixed-renderer.ts` 119-132（evolution 通道）；表名 `RUNTIME_FIXED_RENDERER_CHANNELS`（文件共 150 行） | 同文件加 `agents.*`、`spaces.*`、`subscriptions.*` 通道；Space 推送事件也在这里加（对照 `sessionLive`） |
| 2 契约 | 在 `desktopBridgeContract` 加域，用 `invoke` / `invokeWithDefault` / `event` / `send` / `local` 构造器 | `packages/util/shared/src/desktop-bridge/contract.ts` 157-173（`harnessEvolution`）；`events` 在 274-292；`sessions` 在 96-144，`create` 在 120；`resourceMonitor` 在 38-46（watch 模式） | 加 `agents`、`spaces`、`subscriptions` 三个域；推送事件加进 `events` |
| 3 主进程注册 | 在 main 用 `createIpcRegistrar` 注册 handler（顺序：发送方检查、guard、中间件、handler） | `apps/desktop/src/main/harness-evolution/harness-evolution-ipc.ts`（47 行，有 `notify` 和 `dispose`）；`apps/desktop/src/main/ipc/registry.ts`（78 行） | 新建 `apps/desktop/src/main/space/space-ipc.ts` 等；在 `apps/desktop/src/main/index.ts` 284-287（evolution 接线处）旁接线，在 392-412（shutdown 步骤）加 dispose |
| 4 入参校验 | 手写 guard（不用 zod），登记到 `IPC_INPUT_GUARDS` | `apps/desktop/src/main/ipc/guards.ts`（360 行）：evolution 在 168-181，sessions 在 205-236（`create` 在 225），`providers.setKey` 在 309，`modelConnections.create` 在 318 | 加三个域的 guard；`sessions.create` 的 guard（225）加 `agentId`、`space` |
| 4b guard 测试 | 每个有入参的通道一条用例 | `apps/desktop/src/main/test/ipc-guards.test.ts`：`CASES` 表、`NO_INPUT_SPECS`（无入参的通道登记在这里） | 加用例 |
| 5 mock 默认 | 渲染端 mock 的默认 handler | `apps/desktop/src/renderer/src/mock/handlers.ts`、`create-mock-bridge.ts`、`mock-db.ts`、`harness-evolution-fixture.ts`（数据） | 加三个域的默认 handler，数据放新 fixture |
| 5b 场景 | `?mock=<scenario>` 选场景 | `mock/scenarios/index.ts`、`mock/scenarios/harness-evolution.ts` | 加 `space` 场景（见第 7 节） |
| 6 调用方 | 渲染端 api 封装 + hook | `apps/desktop/src/renderer/src/api/harness-evolution.ts`、`api/bridge.ts`、`api/events.ts`；hook `components/harness-evolution/use-harness-evolution.ts` | 新建 `api/agents.ts`、`api/spaces.ts`、`api/subscriptions.ts` 和订阅 hook |
| 7 检查 | `pnpm check:ipc-channels` | `scripts/check-ipc-channels.mjs` | 跑一遍，见第 5 节 |

preload 和 mock 共用 `buildBridge`，所以第 2 步写好契约，preload 不用另加；`packages/util/shared/src/test/desktop-bridge-contract.test.ts` 和渲染端 `test/desktop-bridge-contract-types.test.ts` 会校验契约形状，改契约后要跑。

另一个可参考的通道来源：`RESOURCE_MONITOR_CHANNELS`、`ENGLISH_LEARNING_CHANNELS`、`HOST_IPC` 也是共享表，说明新域也可以单独建一张表再并进来。

---

## 2. 实时「域级 observe」的可抄做法

先说结论：桌面端本地会话没有 observe/unobserve。

| 模式 | 位置 | 做法 | 能不能直接抄给 Space |
|---|---|---|---|
| 本地会话 | `apps/desktop/src/main/runtime-v2/fixed-renderer-ipc.ts` `sessionLive` 推送约 320-328；`setObserved` 约 358；`dispose` 约 368；`runtime-registry.ts` `setObservedSessions` 约 482 | 全局推一条 `sessionLive` 事件；快照用读接口；`setObserved` 只是 LRU 保留提示，不是订阅 | 不适合：Space 有成员、看板、订阅三类变化，要按 Space 分，不能全局广播 |
| Host 协议 | `packages/host/agent-host/src/rpc.ts` 约 117-137、`observation.ts`；远程适配器 `apps/desktop/src/main/remote-hosts/desktop-adapter.ts` 的 `activate`、`#startObservation`、`#observe` | `host.observe` / `sessions.observe` / `host.unobserve`，带 `subscriptionId`、游标、缓冲 | 只给远程 Host 用，桌面本地不走 |
| 资源监控 | `apps/desktop/src/main/resource-monitor/monitor-controller.ts`：`watch` handler 约 92，`attachMainWindow` 约 108-114，`watchPage` / `unwatchPage` 约 132-143；渲染端 hook `components/settings/resources/use-resource-watch.ts`；契约 `contract.ts` 38-46 | `watch(boolean)` 返回快照；之后推送事件；窗口关闭、页面卸载自动退订 | 最像：显式订阅 + 快照 + 推送 + 清理 |
| 自进化 | `harness-evolution-ipc.ts` 的 `notify`；`runtime-registry.ts` 530-565（订阅与重新绑定）、约 700-760（`#boot` 里重新绑定观察者） | 服务变了只通知渲染端，渲染端重新读；Host 重启后在 `#boot` 里重新挂观察者 | 重绑逻辑必须抄 |

### 建议的 Space 实时设计（供执行者拍板前参考）

| 项 | 建议 |
|---|---|
| 入口 | `spaces.observe({ spaceId })`（或 `spaces.watch(spaceId, on)`）：返回快照，之后推 `spaceChange` 事件，事件带 `spaceId` |
| 先注册再读快照 | 先在服务上 `observe(spaceId, listener)` 注册，再读快照，防止两步之间丢事件；事件带顺序号时渲染端可丢弃旧于快照的 |
| 三个来源合一 | 一次观察同时订阅 `SpaceService.observe`（`SpaceChange`）、`SpaceBoardService.observe`（`BoardChange`）、`SubscriptionService.observe`（`SubscriptionChange`）、名册 `RosterChange`；类型都在 `packages/util/shared/src/space/*.ts` |
| 退订 | 主进程按 `webContents` 记观察集合，窗口 `closed`/`destroyed` 时清掉（照 `monitor-controller.ts` 约 108-114）；渲染端 hook 卸载时调 `unobserve` |
| Host 重启 | 服务引用会换，观察者要在 `#boot` 重新绑定（照 `runtime-registry.ts` 约 700-760 的 evolution 重绑）；绑定前先退掉旧的 `Unsubscribe` |
| 渲染端 hook | 照 `use-resource-watch.ts`：挂载时 `watch`，拿快照 setState，订阅 `api/events.ts` 里的事件，卸载时退订 |

---

## 3. main 怎么拿到运行时和 profile 服务，Host 重启或回退时怎么换引用

| 问题 | 答案（文件:行） |
|---|---|
| 取服务的入口 | `apps/desktop/src/main/runtime-v2/profile-service.ts`：`profileService(profile, id)`，类型由 `ProfileServices` 约束（文件里有 `ProfileServicesStayTyped` 检查） |
| `ProfileServices` 在哪 | `packages/core/runtime/src/startup/profile-services.ts`，键表 `PROFILE_SERVICE_KEYS`。**现在 Space 相关只登记了 `space.roster`** |
| 缺口 | `space.service`、`space.board`、`im.subscription` 都没登记；服务 id 在 `packages/util/shared/src/space/service-ids.ts`。执行者要在 `ProfileServices` 和 `PROFILE_SERVICE_KEYS` 补上（这是 core 包的改动，要在计划里写明 owner） |
| CLI 里的同类用法 | `apps/cli/src/runtime-v2/host.ts` 60-75：`profileService(profile, "space.roster")` 取名册，装进 Host 的 `agents` 端口 |
| 桌面端怎么拿 profile | `runtime-registry.ts` 约 835 `requireProfile`；已有的取服务例子：172 `statsReadModel`、182 `pluginEdits`、193 `contextTextBundles` |
| 引用怎么换 | 服务是懒取的（用时才 `profileService(...)`），不要把服务引用存进模块变量或闭包。观察者（订阅了服务的 `Unsubscribe`）在 `runtime-registry.ts` `#boot`（约 700-760）重新绑定；`dispose`（约 610-640）里退订 |
| 回退 | 桌面「启动失败回退」重建 Host 时同样走 `#boot`，所以只要观察者绑定写在 `#boot` 里就同时覆盖重启和回退 |
| 订阅密钥端口 | `runtime-registry.ts` 约 812 把 `subscriptionSecrets` 传给 Host；`apps/desktop/src/main/index.ts` 263 创建；端口名 `actspace.host.subscription` 在 `apps/desktop/src/main/runtime-v2/host-ports.ts`、`desktop-host-adapter.ts` |

---

## 4. 会话创建、列表、摘要：加 `agentId` 入参和 `ownerAgentId`/`space` 字段要改什么

分支上已经有的：

| 已有 | 位置 |
|---|---|
| `SessionListItem` 带 `ownerAgentId?`、`space?` | `packages/util/shared/src/session-list.ts` 11-13 |
| 列表分页类型带归属 | `packages/util/shared/src/session-list-page.ts` 37-43 |
| 运行时类型 | `packages/util/shared/src/runtime-v2/runtime.ts` 24 |
| 投影带归属 | `packages/util/shared/src/runtime-v2/projection.ts` 57-58、390-391 |
| 共享的归属类型 | `packages/util/shared/src/space/`：`SessionOwnershipInput = { agentId?, space? }`、`SessionSpaceRef`、`SessionOwnership` |
| 后端 `createMainSession` 第 6 个可选参数 `ownership` | 见后端计划决策记录；Host RPC 实际用法见 `packages/host/agent-host/src/rpc.ts` 128-140 |
| Host RPC `sessions.create` 已接 `agentId`，并调 `refuseNewSession` | `rpc.ts` 134；端口类型 `packages/host/agent-host/src/lifecycle.ts:8`；CLI 实现 `apps/cli/src/runtime-v2/host.ts` 67-72（只有全局 Agent 能新建会话，局部 Agent 要先升全局） |

还缺的（IPC 这一层要改）：

| # | 缺什么 | 位置 | 做法 |
|---|---|---|---|
| 1 | `SessionCreateInput` 没有 `agentId` | `packages/util/shared/src/ipc/sessions.ts:71` | 加 `agentId?: string`（要不要加 `space` 由界面是否直接建 Space 会话决定；Space 会话由 Space 服务建，界面通常不传） |
| 2 | guard 不认 `agentId` | `apps/desktop/src/main/ipc/guards.ts:225`（`sessions.create`） | 加可选字符串、限长（Host 里是 128） |
| 3 | 桌面 `createSession` 没有归属参数 | `apps/desktop/src/main/runtime-v2/runtime-registry.ts` 234-253 | 加第 6 个参数透传到 `createMainSession` |
| 4 | `create` handler 不透传 | `fixed-renderer-ipc.ts` 159-181 | 把入参的 `agentId` 交给 `registry.createSession` |
| 5 | 远程路由 | `apps/desktop/src/main/session-gateway.ts`（远程路由中间件） | 远程 Host 的 `sessions.create` 要带 `agentId`（Host RPC 已接受） |
| 6 | 摘要映射 | `fixed-renderer-ipc.ts` 约 753 `toSessionListItem` | 确认 `ownerAgentId`、`space` 已映射（类型已有，需检查是否真填） |
| 7 | `SessionMeta` 没有归属字段 | `packages/util/shared/src/session/events.ts:215`；构造处 `packages/client/client/src/sessions/chat.ts` 约 61-99 | 若聊天头部要显示「这是哪个 Agent 的会话」，要在这里加；否则前端可以用列表项的字段 |
| 8 | 渲染端 mock | `mock/mock-db.ts`、`handlers.ts` 的会话创建 | mock 的 `sessions.create` 要接 `agentId`，列表项要能带 `ownerAgentId`/`space`，才能验证 UI |
| 9 | 渲染端 api | `api/sessions.ts`、`session/desktop-session-bridge.ts` | 创建会话的封装加 `agentId` |

未确认：`refuseNewSession` 的定义是接口（`lifecycle.ts:8`），实现只有 CLI 里一处（`apps/cli/src/runtime-v2/host.ts`）。桌面端本地 Host 如何实现这个端口没有核实，要在执行前确认桌面是否也走同一个 Host 启动层。

---

## 5. 四个检查脚本

| 命令 | 脚本 | 检查什么 | Space 相关要注意 |
|---|---|---|---|
| `pnpm check:ipc-channels` | `scripts/check-ipc-channels.mjs` | 通道常量、契约、main 注册、guard 四边一致，没有孤儿通道、重复通道 | 每加一个域都会碰到；`test:scripts` 总命令也包含它（`package.json` 34） |
| `pnpm check:renderer-bridge` | `scripts/check-renderer-bridge-access.mjs` | 渲染端只能在 `api/` 里碰 bridge，组件和 hook 不能直接 `window.xxx` | 新 hook 必须经 `api/spaces.ts` 等封装 |
| `pnpm check:frontend-tokens` | `scripts/check-frontend-design-tokens.mjs` | 样式用设计 token，不写裸值 | 新界面组件要过 |
| `pnpm check:frontend-theme` | `scripts/check-frontend-theme-colors.mjs` | 主题颜色用法（亮暗两套） | 新界面组件要过 |
| （相关）契约矩阵登记 | `scripts/contract-matrix/source-registry.mjs` | 契约来源登记 | 如果新增了共享契约文件，可能要登记；执行时跑 `pnpm test:scripts` 看是否报缺 |

在 `package.json` 里的位置：`check:frontend-theme` 79、`check:frontend-tokens` 80、`check:ipc-channels` 88、`check:renderer-bridge` 89。

---

## 6. 订阅密钥怎么存、哪个 IPC 避免明文回读

| 问题 | 答案 |
|---|---|
| 存在哪 | SettingsStore 的 `secrets.json` 里共用的 `providerCredentials` 字典，键 `subscription:account:<id>` 和 `subscription:subscription:<id>` |
| 代码 | `apps/desktop/src/main/settings/facades/subscription-secrets.ts`（门面）、`settings/secrets-file.ts`、`settings/service.ts`；`apps/desktop/src/main/index.ts:263` 创建 `subscriptionSecrets` |
| 怎么进 Host | 经 Host 端口 `actspace.host.subscription`（`host-ports.ts`、`desktop-host-adapter.ts`）；订阅模块不直接读写 `secrets.json`（后端计划批 2 决策） |
| 明文只进不出 | `packages/util/shared/src/space/subscription.ts`：`SourceAccount.hasSecret`（84）、`SubscriptionRecord.hasSecret`（114）只给布尔；`SourceAccountInput.secret`（95）：不给 = 保持、空串 = 清除；`SubscriptionInput.secret`（127）同规则 |
| 回读 | `listAccounts()` 返回 `SourceAccount`，没有密钥字段；`list(spaceId)` 返回 `SubscriptionView`，同样只有 `hasSecret` |
| 日志和测试结果脱敏 | `packages/im/subscription/src/service.ts`：`test` 229-245，`#redact` 603 |
| 自动生成密钥 | `SourceField.generate`（subscription.ts 20）：空着保存时由订阅模块生成 32 字节十六进制，界面显示「重新生成」，不回读 |
| 对 IPC 的含义 | `subscriptions.saveAccount`、`subscriptions.create/update` 入参允许带 `secret`（明文只进）；返回值只用 `SourceAccount` / `SubscriptionView`。**不要新增「读密钥」通道**。guard 要限长，且 `secret` 不能出现在 `invoke` 的日志里（对照 `guards.ts:309` `providers.setKey` 的写法） |
| 参考文档 | `docs/SECURITY.md` 14、135 行 |

webhook 签名密钥生成后用户需要复制到对方平台：这是唯一的「展示一次」场景，V1 界面清单怎么处理要看 `docs/design-docs/多智能体协作/front-space-V1-接口与界面清单.md`；本调查没有核实这一点。

---

## 7. 渲染端测试和浏览器 mock 验证

| 项 | 做法（文件） |
|---|---|
| mock 合并顺序 | 默认 handler、场景 handler、调用方覆盖，三层依次合并；没实现的成员会 reject（`mock/create-mock-bridge.ts`、`mock/handlers.ts`） |
| 场景注册 | `mock/scenarios/index.ts` 登记；`mock/scenarios/harness-evolution.ts` 是范例；浏览器里 `?mock=<scenario>` 选场景；入口 `mock/install-mock-bridge.ts` |
| 时间 | `mock/clock.ts`（假时钟，推送事件、「刚刚」之类用它） |
| 数据 | `mock/mock-db.ts` + `mock/harness-evolution-fixture.ts` 的写法；Space 要新建 fixture：几个 Agent（全局和局部）、一个有协调 Agent 和 Worker 的 Space、看板任务、订阅（有已连接、出错两种状态）、一条待决策的提议 |
| 单测 helper | `test/helpers/bridge.ts`；`test/mock-bridge.test.ts` 检查 mock 与契约一致 |
| 契约类型测试 | 渲染端 `test/desktop-bridge-contract-types.test.ts`；共享 `packages/util/shared/src/test/desktop-bridge-contract.test.ts` |
| 场景表要更新 | `docs/FRONTEND_VERIFICATION.md` 有场景表，加了 `space` 场景要补一行 |
| 现有 Space demo | `apps/desktop/src/renderer/src/components/space/**`（49 个文件），是先前 demo 阶段的界面，接真数据时要决定替换还是改造 |
| 推送事件在 mock 里怎么发 | 照 `mock/scenarios/harness-evolution.ts`，用 mock 的 emit 在假时钟下推 `spaceChange`；`api/live-events.ts` 和 `api/events.ts` 是订阅入口 |

建议验证步骤（给执行者）：

1. `pnpm check:ipc-channels`、`pnpm check:renderer-bridge`、`pnpm check:frontend-tokens`、`pnpm check:frontend-theme`。
2. 渲染端和 shared 的契约、mock 测试。
3. 桌面 main 的 `ipc-guards.test.ts`。
4. 浏览器开 `?mock=space`，看成员、看板、订阅状态变化是否随 mock 推送刷新。
5. Electron 真机检查留给用户（项目惯例）。

---

## 8. 没核实或有风险的地方

| 项 | 说明 |
|---|---|
| 行号 | 带 `~` 的是约数；`runtime-registry.ts` 和 `fixed-renderer-ipc.ts` 的行号最容易漂移 |
| 桌面端 `refuseNewSession` | 只确认了接口和 CLI 实现；桌面本地 Host 是否也装了 `agents` 端口没核实 |
| `toSessionListItem` 是否已映射归属 | 类型有，映射代码没逐行核对 |
| `SessionMeta` 要不要加归属 | 取决于前端是否需要，不是必须 |
| 工作树端口 | Host 可选端口 `worktrees` 由桌面实现（后端计划批 3），前端 IPC 一般不直接碰 |
| webhook 密钥展示 | 见第 6 节末尾 |
