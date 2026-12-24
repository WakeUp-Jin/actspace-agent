# ActSpace v2 插件 Runtime ABI 设计规范

本文固定插件 Runtime 的信任边界、组合语义、生命周期和失败行为。字段与 TypeScript API 以包 exports 和 schema 为准，当前启动 API 见 [Runtime 与 Composition](agent-target-runtime-architecture.md)。

## 1. 目标与适用范围

ActSpace v2 使用 DSH 维护发布的 `@deepseek-ai/cordis` 系列承载插件生命周期，在其上定义 ActSpace 自有的插件 ABI。该 ABI 供 `actspace.host` 和 `actspace.headless` 两个后端 Profile 使用。桌面端管理的独立服务和 CLI 启动的服务都走前者。Context 只供受信任的同进程代码持有，不进入 renderer，不跨 IPC，也不写入 Session。

本文只规范 v2 后端插件 Runtime：允许的来源、执行代码前必须声明什么、贡献如何注册与卸载、Host capability 和固定前端如何限制插件，以及启动校验和关闭的共同语义。Session 事件 payload、Tool、Prompt、LLM 和 Agent 的领域 ABI 由各自规范负责，它们必须服从本文的身份、生命周期和 Host ceiling。

## 2. 固定所有权边界

| 层 | 拥有 | 不拥有 |
|---|---|---|
| Trusted Boot | 插件 ABI 版本、来源与信任校验、root Cordis Context、组合解析、Startup Validation、诊断、Profile 启动结果发布与关闭 | 具体工具、Prompt、Provider 或产品工作流 |
| Cordis Runtime | Fiber、Service 依赖、Effect、激活与可等待卸载 | ActSpace Session 格式、Host 权限、安全沙箱或产品兼容策略 |
| ActSpace 领域 Provider | Session、Prompt、Tools、LLM、Agent Registry、Agent Loop 等领域语义 | 绕过 Trusted Boot 扩大 Host 能力 |
| Host Adapter | 进程环境、credential resolver、审批交互、TTY / IPC / stdout 和进程退出 | 第二套插件装载器、Agent Loop 或 Session writer |

普通插件不能替换 Trusted Boot、插件 ABI、Host ceiling 或 Profile 生命周期边界。Base Profile 中的领域 Provider 可以替换，但不能无替代地缺失。

## 3. v2 信任模型与允许来源

v2 只执行**明确受信任、同进程**的后端插件代码。允许来源限定为：

| 来源 | 接纳条件 |
|---|---|
| ActSpace 内置插件 | 随应用制品发布，版本和内容进入构建 provenance |
| 本地路径插件 | 由用户或发行配置显式选择；启动时解析真实路径并记录内容身份，不从扫描目录自动执行未知代码 |
| npm 插件 | 使用精确包版本安装到 ActSpace 管理的 runtime directory，记录 lockfile integrity 和解析后的实际入口 |

“受信任”表示 ActSpace 或用户明确授权它与 Runtime 同进程执行，不表示代码已经被沙箱隔离。Cordis isolate、Context 或 Fiber 都不是安全沙箱。

v2 明确不支持：

- URL 直接装载、远程脚本和运行时下载后立即执行；
- 插件市场、签名信任链、自动更新和不可信发布者代码；
- 依靠 Cordis isolate 执行恶意或半可信代码；
- 把任意外部二进制声明成另一种 Cordis 插件入口。

Browser Bridge 等外部进程是由受信任的同进程 Provider 管理的 Host capability 资源。其进程、socket、文件和关闭责任归该 Provider 的 activation Effect，不形成第二套插件种类。

## 4. Static Manifest、Codec 与 Behavior 分离

每个插件包必须有 Static Manifest（`src/manifest.ts`）和 Behavior Entry（`src/plugin.ts`）。有持久事件时才需要 Codec Module（`src/codec.ts`），没有时 manifest 的 `codecs` 为空。三者职责分离：

| 部分 | 允许内容 | 禁止内容 | 装载时机 |
|---|---|---|---|
| Static Manifest | JSON-safe 身份、版本、契约范围、入口声明、Host / frontend 要求、配置 schema 和 codec 索引 | 执行函数、动态 getter、环境探测和副作用 | 任何插件行为代码之前 |
| Codec Module | Session durable event 的纯 schema、criticality、解码、投影和纯升级链 | 网络、文件写入、注册业务 Service、启动进程或依赖行为插件已激活 | Session decode 和行为激活之前 |
| Behavior Entry | 通过 ActSpace 领域 API 注册 Service、Tool、Prompt、LLM、Agent 等贡献 | module evaluation 顶层资源副作用、改写静态全局 Registry、扩大 Host ceiling、运行 renderer 代码 | trust、schema、contract、codec 和组合校验之后 |

启动时先按来源引用读取 Static Manifest，不 import Behavior Entry。来源、schema、`runtimeContract` 和组合校验通过后，从 Core 和组合中 enabled、未 skipped 的插件 manifest 发现 Codec，之后才允许 import、activate Behavior Entry。完整门禁见第 12 节。

Codec Module 与 Behavior Entry 分离是恢复前提，不是打包风格偏好。一个需要先激活行为代码才能读取其历史事件的插件不符合本 ABI。

Behavior module evaluation 必须是资源无副作用的：不得在顶层启动进程、打开 socket、创建 watcher / timer、注册全局 listener 或修改外部状态。所有资源获取和贡献注册只能发生在 activation Effect 内，才能进入统一的失败回滚与可等待回收。

Codec 的发现范围受组合准入限制：移除或跳过提供 codec 的插件可能使旧 Session 缺少 required codec。此时保留 browse-only/原始导出，阻止继续执行，不自动激活旧行为、扫描任意目录或下载插件。覆盖全部已安装但未启用插件的独立 codec catalog 尚未实现，不能作为恢复保证。

## 5. Manifest 的语义 Schema

Static Manifest 表达身份与版本、`runtimeContract`、Behavior 与可选 Codec 的模块位置、配置、required / optional Host capabilities、前端要求和声明性的 contribution 摘要。字段名和类型见 [manifest.ts](../../../packages/composition/cordis-adapter/src/manifest.ts)。插件不能声明 Host 未提供的权限。

`runtimeContract` 是 ActSpace ABI 的兼容性声明，不等于 npm package version，也不等于 Cordis version。缺失、无法解析或与当前 Runtime 不相交时，插件不得尝试降级激活。

Manifest、Profile、Bundle、Patch 和用户配置都必须是 JSON-safe 数据。禁止函数、class instance、Symbol、动态表达式和 `!!js`。secret 只允许以 `credentialRef` 等不含明文的引用出现；解析后的凭据不得进入 config dump、Session 或 diagnostics。

## 6. 稳定身份与冲突规则

v2 至少有五类稳定身份：

- plugin id：标识发布和 durable event 命名空间；
- Entry id：标识组合树中的可 patch 激活行；
- Service id：标识领域 Service 契约；
- Event type id：标识 durable event，插件事件位于 `plugin/<plugin-id>/<event>` 命名空间；
- contribution id：标识 Tool、Prompt、LLM route、Preset 等领域贡献。

这些 id 必须满足：

- 同一解析范围内唯一，重复注册一律 fail-fast，禁止 `Map.set` 式静默覆盖；
- 诊断必须同时给出冲突双方的 plugin、Entry 和来源层 provenance；
- Entry id 在 Bundle、Patch 和 config dump 之间保持稳定，不能使用随机值或 Fiber uid；
- 发布版本、event schema version 与稳定 id 分离，升级版本不能隐式制造新身份；
- 只有领域契约明确声明的 shadow / override 机制可以改变可见性，普通注册冲突不能伪装成覆盖。

字符规则见 [identity.ts](../../../packages/composition/cordis-adapter/src/identity.ts)：以小写字母或数字开头，其余可用小写字母、数字和 `.`、`_`、`/`、`-`，最长 128 个字符。工具名另有规则，见 [Tool Runtime ABI](agent-spec-tool-runtime-abi.md)第 3.2 节。

## 7. Profile / Bundle / Patch 组合

三者的定义、解析顺序、Patch 操作和诊断缺口只在[分层规范](agent-spec-profile-bundle-patch-layering.md)维护。本 ABI 依赖其中四条：

- Patch 按稳定 Entry id 插入、禁用或整对象替换配置，`config` 不做隐式 deep merge。必选目标或插入锚点缺失会使解析失败。
- 顺序固定：Profile 的有序 Bundle、Host bundle（如有）、Profile patch、home patch、invocation patch，最后应用 Host capability ceiling。
- 同一个 composer 必须同时服务启动、config dump 和诊断。
- 解析结果是不可变的 `ResolvedComposition` / `BootManifest`。它只是本次解析证据，不拥有运行实例、Fiber 或全局 generation。

诊断的目标是逐项给出来源和 `applied`、`skipped` 或 `failed` 结果。当前可选锚点缺失不生成结果项，失败抛错也不保证返回完整清单。

## 8. Effect-owned Contribution

所有运行时贡献必须通过 ActSpace 领域注册 API 提交，并由创建它的 activation Effect 拥有。范围包括但不限于：

- Service、Tool definition / executor、Prompt / Context contributor、LLM route 和 Preset；
- Event listener、timer、watcher、subprocess、socket、临时目录和子插件；
- approval waiter、in-flight Tool / LLM lease 及其他异步任务。

每次注册必须返回或纳入可等待 disposer。插件进入 draining 后不得接收新工作；卸载完成意味着它拥有的任务和资源已经静止并完成必要 flush，而不只是 Registry 中查不到名称。

插件不得：

- 写入模块级可变 Registry，或把状态放在模块级变量里。状态放在服务对象里：每个内置插件都要能被自己的副本替换，模块级状态在替换后会串用；
- 在 disposer 返回后继续产生事件或持有 Host 资源；
- 把资源回收责任推给 `process.exit`；
- 通过另一个插件的私有对象绕开 Service / contribution 契约。

## 9. Host Capability Ceiling

Host 在 Boot 时提供 capability ceiling，Composition 的最后一步只能减少 ActSpace 领域 API 授予的能力，不能增加能力。插件和 Patch 均不能通过 ActSpace 配置或注入 handle 获得 Host 未提供的网络、文件写入、浏览器、TTY、审批交互、credential、renderer 或进程能力。

该 ceiling 是受信任插件的 admission 与 capability-handle 契约，不是对同进程恶意代码的 OS 安全边界。同进程插件仍可能直接调用 Node API；如果未来要抵御这类行为，必须另行引入进程隔离、系统权限和不可信代码协议，不能扩大本文的安全声明。

插件声明 required capability 而 Host 不具备时，该插件 Entry 不兼容：

- 若 Profile 或 Base capability 把该 Entry 视为 required，Startup Validation 失败，Runtime 不启动；
- 若该 Entry 是 optional，跳过整项行为激活并输出结构化诊断；
- 不允许在缺少 required capability 时做 degraded activation。

optional capability 缺失时，只能关闭明确标为 optional 的 contribution，且最终 manifest 和 diagnostics 必须反映实际能力。

## 10. 固定前端与 `frontend.required`

v2 renderer 不插件化。后端插件不能向 renderer 安装、发送或执行 JavaScript、React component、CSS 或 HTML。

- optional frontend contribution：忽略前端部分，允许后端在其他要求满足时激活，并记录诊断；
- `frontend.required=true`：固定前端 Host 将该插件判为不兼容，拒绝整项行为激活；
- required Entry 因此前端不兼容时 Boot 失败；optional Entry 则跳过并报告原因；
- 不存在“后端先激活、前端 required 但静默降级”的中间状态。

工具和 Agent 状态必须通过 ActSpace 固定投影契约进入前端。未知内置 renderer 使用 generic fallback；这不等于执行插件提供的 renderer。

## 11. Host 重启与 Harness 替换

Host 基底、共享能力、codec 或持久格式变更须通过兼容检查并完整重启。Harness 在同一代内按条目原地更新，卸载与重新挂载条件见[组合规范](agent-spec-profile-bundle-patch-layering.md)第 10 节。

Profile / Bundle / Patch 的声明与启用语义见[组合规范](agent-spec-profile-bundle-patch-layering.md)和[重构决定](agent-harness-host-refactor-decisions.md)。不启用 HMR，不承诺回滚外部副作用，不做跨代树实例共享优化。

## 12. Startup Validation 与发布门禁

Trusted Boot 必须按顺序完成以下检查：

1. 来源在允许集合内，解析后的实际路径、版本和 integrity 与声明一致；
2. Static Manifest、配置和 `runtimeContract` 合法；
3. plugin / Entry / Service / Event / contribution identity 无非法冲突；
4. required Host 与 frontend capability 均可满足；
5. required Event Codec 在行为激活和 Session decode 前可用；
6. Cordis Loader settlement 成功；
7. enabled Entry 有对应 Fiber，且均为 `ACTIVE`，不存在 `FAILED`、`PENDING` 或其他非健康状态；
8. Base Profile 声明的 Session、Prompt、Tools、LLM、Agent Registry、Agent Loop 等 required Provider 完整；
9. diagnostics 和脱敏后的 BootManifest 可以生成。

任一步失败都不得向 Host 发布可运行的 Profile 启动结果。disabled 或因 optional incompatibility 被明确跳过的 Entry 不参与 active Fiber 检查，但必须出现在 manifest 和 diagnostics 中。

## 13. Profile 与应用 Service 契约

启动入口、返回值和 Profile 状态机见 [Runtime 与 Composition](agent-target-runtime-architecture.md)第 1、2、5 节，启动顺序见[启动追踪](agent-spec-dsh-plugin-assembly-and-agent-startup.md)。本 ABI 固定以下约束：

- 同一进程同时只允许一个 Runtime。服务使用 `actspace.host`，CLI 单次运行使用 `actspace.headless`，Desktop 通过协议访问服务。
- 只在 required Service 与启动校验通过后发布启动结果。运行状态里的 `restart.required`（`packages/core/runtime/src/startup/runtime-state.ts`）是诊断，不授权在线修改组合。
- 业务方法由应用 Service 提供，不塞回启动结果。CLI 使用 `headless.runner.run()`；独立服务负责创建、恢复和检查主会话，运行资源与持久化由服务端管理。
- 一次性 child Session 不能通过 main Session continuation 接口恢复为长期 Agent。
- Host 可以在本进程用 Context 查找 App Service，但 Context、Fiber、writer 和 Service 实例不进入 IPC、renderer 或 Session Journal。
- Host 等待 Profile shutdown，领域 Service 负责其资源与持久化生命周期。

## 14. Diagnostics 契约

诊断至少覆盖：

- Profile、resolved manifest digest、config revision 和来源层；
- package / plugin version、实际入口、integrity 与 runtime contract；
- Entry enabled / disabled / skipped、Fiber state、缺失 Service 和冲突 provenance；
- ignored optional frontend、rejected required frontend 和 Host capability mismatch；
- Codec compatibility、Session degraded / blocked 原因；
- in-flight lease、pending disposer、watcher、timer、subprocess 和 quiescence failure；
- startup failure、restart-required reason 和 shutdown 未完成项；
- 脱敏后的 exact config dump。

diagnostics 是 Host UI 和 CLI stderr 的来源。它不进入模型上下文，不替代 durable Session facts，也不得包含 secret、Authorization header 或完整环境变量。

## 15. Shutdown 契约

所有 Host 遵循同一关闭顺序：

1. Profile state 与 Run controller 进入 `quiescing`，应用入口停止接纳新任务；
2. 级联取消 active turn，并按领域策略等待已经 dispatch 的 Tool / LLM 工作 drain；
3. 解决或取消 pending approval；
4. flush Session writer；
5. quiesce Agent、watcher、timer、subprocess 和其他 Effect-owned 资源；
6. dispose root Cordis Context，并等待剩余 Fiber / Effect cleanup；
7. 标记 `disposed` 后，Host 才退出进程。

等待时长、超时和失败处理见 [Runtime 与 Composition](agent-target-runtime-architecture.md)第 5 节。桌面窗口和独立服务的退出条件见[启动与退出](../架构优化/服务边界-V1-03-启动退出和密钥.md)。

退出信号的实际行为：

- CLI `run`：第一次 SIGINT 或 SIGTERM 中止当前任务并开始 5 秒计时。第二次信号或计时到期后执行已登记的清理，按 130 或 143 退出。见 [termination.ts](../../../apps/cli/src/termination.ts)。
- 独立服务：SIGTERM 和 SIGINT 各只处理第一次，调用 `host.stop()`。同一信号再来一次，由系统默认行为终止进程。强停有截止时间，见 [host-command.ts](../../../apps/cli/src/runtime-v2/host-command.ts)和 [lifecycle.ts](../../../packages/host/agent-host/src/lifecycle.ts)。

原要求是强制退出前先输出未完成 flush、lease 和 disposer 的诊断。这项没有实现：两条路径在强制退出时都不输出这类诊断，排查时不要指望它。

## 16. 明确不做

- 不支持不可信插件隔离、签名市场或自动更新（第 3 节），不支持插件前端代码（第 10 节）。
- 不做源码热重载（HMR），不在线替换当前执行中的 Loop。自写插件修改经产物构建、准入和应用，详见[修改检查与上线](../自进化的方案设计/V4-02-自我改进-修改检查与上线.md)。
- 不允许插件覆盖 Host ceiling、Trusted Boot 或稳定身份冲突规则。
- v2 主分发采用 managed ESM runtime；strict standalone SEA 不在 v2 范围内。
