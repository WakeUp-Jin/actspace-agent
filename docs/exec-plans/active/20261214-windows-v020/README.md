# Windows 正式支持与 ActSpace v0.2.0

**状态**　2026-12-17 已完成 Windows 10 本机实现、多轮真实桌面、完整 ZIP 和两种 Linux 评测 CLI 的独立构建验收。设置同步修复 `57f15b07` 的新成品原生、文件、界面、持续负载及全仓回归均通过。全部改动集中在 `codex/windows-compatibility-fix`，原始基线为 `9a741a76`，12 月 18 日同步 `main` 至 `0d3531b4`。12 月 18 日用户授权更新日志、推送同名分支并向 `main` 提交 PR。三端 CI 以远端检查为准，合并和发布另行处理。执行摘要待用户阅读，随后按夜间模式约定收尾计划。详见[执行摘要](../../../exec-runs/20261214-windows-v020/execution-summary.md)。

### 12 月 18 日同步主线

1. 合入 PR #156（`0d3531b4`），逐处复核冲突。保留 Windows 无 Git 首次启动、PowerShell 和监控恢复，同时接入插件分支审批、评估环境、uv 与 Harbor。
2. 检查自动合并的权限、桌面桥、打包和测试夹具。运行类型检查、相关包及桌面设置回归，校验官网 12 月 16 至 18 日各保留一条更新，复核文档与 CI。
3. 更新合并后验证范围与 PR 说明，向 `main` 提交草稿。此前独立 ZIP 的证据仍对应原始源码，不沿用为合并后的成品验证。

### Windows 桌面追加验收

2026-12-17　以 `834f38c7` 的独立包复现关闭资源监控悬浮窗后设置页开关未同步。先补设置通知、乱序读取和卸载清理回归，再修复订阅，17 项定向测试通过。固定修复提交 `57f15b07` 重建同源 Linux 评测包及完整 Windows ZIP，原生发布验证 17/17、29,825 个文件摘要、双端编辑重发、附件和 13 次并发启动及重开均通过。实际桌面复测 Alt+F4、关闭按钮、再次开启和重启恢复，旧会话与中文文档的字节摘要未改变。继续仅在本地提交。

2026-12-15　第七轮在现有分支继续执行[分发前功能验收清单](windows-checklist.md)。本轮由主会话独立推进，先核对 NATIVE8，再用修复构建重跑受影响路径。此前六轮的结果用于选择用例，本轮单列证据。仅本地提交，不推送、开 PR 或发布。

使用独立主目录和桌面数据，先在原解压包用 Computer Use 验证中文工作区、会话与真实模型、文档、设置、扩展、Space 及恢复。窗口控制和快捷键缺陷先补跨平台回归，再构建桌面端，用修复包复测窗口、主题、缩放和主要交互。命令审批、沙箱和后台任务单列原生证据，区分实际点击、程序模拟、页面可达与未验证的功能。

2026-12-15　第二轮界面复验以相同用例和前端规范为基准。完成窗口布局、设置导航、中文输入法和侧栏交互修复及复测。见[分项判据、验证结果与未验范围](../../../exec-runs/20261214-windows-v020/ui-acceptance.md)。系统 DPI 和其他平台实机仍需单独验证。

2026-12-15　第六轮修复 Windows 原生 OpenSSH 启动和缺失提示。通过独立配置验证本机客户端，不使用真实服务器凭据。远端配对、会话及重连留给独立测试实例。

2026-12-15　第五轮用 Computer Use 验收长任务期间的文档读写、旧会话图片和 Agent 名册。修复无 Git 时创建本机会话失败、工作区状态和图片名称，补齐 AppContainer 随包 Python 核心运行时。余项和设备限制继续按[验收表](../../../exec-runs/20261214-windows-v020/windows-acceptance.md)追踪。

2026-12-15　第四轮按用户要求改为 Windows 只提供 PowerShell，保留 Unix 的 Bash。验收进展见[Windows 功能验收表](../../../exec-runs/20261214-windows-v020/windows-acceptance.md)。

2026-12-15　第三轮验证 Git Bash 工具、PowerShell 和沙箱。新增解压包 Bash 端到端程序测试，修复沙箱不可用提示和运行中取消状态，记录[验证结果与执行限制](../../../exec-runs/20261214-windows-v020/execution-summary.md#12-月-15-日第三轮命令和沙箱验收)。

## 目标与范围

在 Mac 上开发时，PR 能发现 Windows 和 Linux 的回归。三端的会话、文件操作、命令审批、取消和恢复遵守相同规则。Windows x64 交付便携 ZIP，macOS 和 Linux 保留现有分发方式。正式发布前先验证候选版。

新增独立 PowerShell 工具和 Windows 沙箱后端。保留现有 Bash 命令语义、旧会话日志和两个 Unix 后端。本次不做安装器、自动更新、常驻 Shell、第三套测试框架或分发渠道迁移。

## Win10 兼容后端补充批次

2026-12-14 用户确认继续实施。仍在同一 Windows 修复分支。主会话负责 Host 系统信息、独立 AppContainer 插件和 Windows 原生启动器。并行处理工作区副本、原生测试、CI 和打包。使用 Windows 10 x64 实测，继续保留 Windows 11 上 MXC 的优先级与 Unix 现有行为。先验证默认审批、受限文件、网络和进程清理，再核对解压包、首窗及真实交互。临时工作区只在命令正常成功后提交允许范围内的变动。

## 进度与复现依据

- [x] 以 `main` 的 `9a741a76` 为基线完成 Windows 10 x64 探索。下表记录最初的失败与复验目标。
- [x] 确认插件边界、两层回归测试、三端合并要求和版本路线。
- [x] 0　从干净源码建立基线，提交共用契约与测试夹具。
- [x] 1　A、B、C 并行交付插件、后端和缺陷回归。
- [x] 2　统一装配，Windows 本机构建、脚本、原生回归和打包预验。
- [ ] 3　远端三端验证，执行[合并检查和候选发布计划](release.md)。

| 探索时的现象 | 负责包与最低验收条件 |
| --- | --- |
| `dev:log` 创建链接报 EPERM，`dev` 找不到 pnpm，清理依赖 Unix 的 rm | C。普通 Windows 账户从干净目录构建，日志实时可读，连续启动两次，正常退出和构建失败都不留监听进程 |
| Cordis 把单一依赖目录判成多个根，并发发布目录时出现 EPERM | C。分别验证 pnpm、vendor 与 ZIP 平铺布局。复用前校验产物，混装和损坏仍拒绝 |
| 目录同步、Host 管理目录权限和文件占用阻断会话 | C。中文及空格路径下创建、重开、回退、删除，文件同步失败可见。POSIX 仍同步目录，Windows 验证目录所有权和访问权限 |
| Bash 查找失败，后台停止有残留，旧夹具依赖特权链接 | A、C。验证有无 Git 均只注册 PowerShell、任务取消。区分产品缺陷、夹具与环境问题，不整套跳过 Windows |
| 首窗验收因 Electron 目录访问和 GPU 子进程退出中断，Space 测试清理遇到 SQLite 占用 | C。用标准运行环境、隔离数据目录重测开发版与解压包。确认首窗和 Host 可用、退出后数据库可释放。环境阻断要标为未验，不改系统权限或关闭隔离 |

探索时使用临时 Node 24，模拟会话持久化与恢复曾通过，JSONL 套件曾通过 63 项。当时 Shell、Host、Space 和插件测试有失败。正式基线统一使用 CI 的 Node 22 与仓库指定的 pnpm，旧构建缓存不能作验收证据。

## 工作包与依赖

以下保留 12 月 14 日实施时的分工。后续按用户要求改由主会话独立复验和修复，不再派发子智能体。

采用[编排模式](../../../ORCHESTRATION_GUIDE.md)，各包采用分工计划。每位执行者先读根目录 `AGENTS.md`、本页和[插件设计](../../../design-docs/tool-system/agent-windows-shell.md)。接口变更交给集成子智能体，其他人只改表内归属。主会话派发、复验并更新计划。

| 批次与执行者 | 交付和允许修改的范围 | 验证 |
| --- | --- | --- |
| 0　契约子智能体 | 固定工具可见性、审批、共享进程资源、任务事件与历史兼容。负责 `packages/core/tool-runtime`、`packages/background-tasks`、`packages/util/shared`、`packages/session/session-journal`，同步更新依赖这些类型的消费者、新包骨架与依赖。冻结共享类型后再并行 | `pnpm build:deps`，运行共享类型、任务登记表及 Journal 套件。旧事件可读，新事件区分解释器，旧 Bash 授权不匹配 pwsh |
| 1A　PowerShell 子智能体 | 只改 `packages/shell/tool-pwsh`，独立定义、执行、卸载和审批测试。使用批次 0 的接口和假的沙箱服务，独立于 B | `pnpm --filter @actspace/tool-pwsh test`。覆盖 7、5.1、缺失、引号和中文、拒绝、非零退出、超时和取消 |
| 1B　沙箱子智能体 | 只改 `packages/sandbox/sandbox-windows`。实现 [SandboxBackend](../../../../packages/sandbox/sandbox/src/types.ts)，验证注册、探测、准备、清理和不可用结果。独立于 A | `pnpm --filter @actspace/sandbox-windows --filter @actspace/sandbox test`。只接收满足全部必需能力的后端，缺失时报告原因。其余平台不加载 Windows 原生依赖 |
| 1C　兼容性子智能体 | 负责表中已复现的开发脚本、清理入口、Bash、Cordis、Host、会话存储和 Space。范围限于 `scripts/` 的开发与清理脚本及测试、`apps/{cli,desktop}`、`packages/{shell/tool-shell,composition/cordis-adapter,host/agent-host,session/session-persistence-jsonl,util/append-store,space/space}` 和已有包的清理命令 | `pnpm test:dev-runner`、各受影响包的 `pnpm --filter <包名> test`，逐行复验上表。对已有失败给出最小复现及分类 |
| 2　集成子智能体 | A、B、C 交齐后统一接入 `packages/core/runtime`、`packages/context`、`packages/hand`、`packages/client`、`apps/desktop` 和 `apps/web`，更新锁文件、生成物、包说明与 [CI 和发布](release.md) | `pnpm check:packages`、`pnpm check:docs`、`pnpm lint`、`pnpm typecheck`、`pnpm check:hot-path-reads`、`pnpm check:scale-tests`。三端及发布包结果以分计划为准 |

### 接口交接

- 工具通过 `packages/core/tool-runtime/src/host-ports.ts` 的进程授予和通用沙箱接口工作。A 不导入 Bash 插件，B 不解析命令。批次 0 定义共享资源的生命周期和订阅清理契约，批次 2 接入 Host 并核验单插件启停。不能要求启用 Bash 才能使用 PowerShell。
- 后台任务类型以 `packages/background-tasks/background-tasks/src/types.ts` 为准，共享事件以 `packages/util/shared/src/runtime-v2/core-events.ts` 为准。同步校验 `packages/session/session-journal/src/core-codecs.ts`。验收覆盖新旧会话混合读取。
- 批次 2 统一维护 `packages/core/runtime/src/plugin-catalog.ts`、`scripts/contract-matrix/source-registry.mjs`、构建图、锁文件和生成物。验证只启用 PowerShell、双工具共存、停用其一、跨系统远程调用和插件卸载。对旧端不识别的工具明确报不可用。
- 依赖安装、清理和生成操作串行。并行批次各自交回修改文件、复现及验证命令、结果、偏差与未验项，不各自提交或推送。

### 如何确认通过

批次 0 和 1C 分别运行以下命令，核对实际用例数。空套件不算通过。

```sh
pnpm --filter @actspace/shared --filter @actspace/background-tasks --filter @actspace/session-journal test
pnpm --filter @actspace/tool-shell --filter @actspace/cordis-adapter --filter @actspace/agent-host --filter @actspace/session-persistence-jsonl --filter @actspace/append-store --filter @actspace/space --no-bail test
```

批次 2 复验跨平台远程审批。拒绝后不启动，取消后无残留，终态只通知一次，重连能读旧日志。

## 决策记录与回退

2026-12-14　只保留跨平台单测和原生集成两层。每个缺陷在原提交复现，修复后用相同输入验证。涉及界面时遵守[前端验收规范](../../../FRONTEND_VERIFICATION.md)。发布包使用第二层相同用例。

2026-12-14　版本顺序为 `v0.2.0-rc.1`、`v0.2.0`。Windows 沙箱具体实现须以普通账户实测能力为依据。若达不到策略要求，标明沙箱不可用，按现有审批处理。三端核心回归或首窗未通过时不发布。

按工作包独立提交。若新版插件有问题，先停止向新会话提供该工具，保留历史解码和用户数据。若旧平台回归，回退对应改动并保留失败用例。完成后按[计划维护约定](../../../PLANS_GUIDE.md)同步设计、历史和遗留项，移除本计划及索引入口。
