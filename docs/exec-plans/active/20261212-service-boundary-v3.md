# 服务边界 V3 手

## 目标

用一个固定的 `remote_hand` 列服务、列工具、执行和分段读输出。让对方真正执行的动作和刚才判断的动作对得上。

## 范围

依赖 V1 的协议、服务和连接插件。主进程归后端。交付 [V3-01](../../design-docs/架构优化/服务边界-V3-01-手.md) §3–8。V1 后做固定工具和正向借用。反向借用、连接上限和多实例名册接 V2。

## 不做什么

不改桌面渲染进程或 `apps/web`。不给成员或子智能体借工具，不借第二跳。断线不排队，不靠重跑取回丢失的结果。不保留旧工具名前缀或两套注册办法。

## 约束

开发阶段，单用户。无向后兼容、迁移或双路径。隔离旧数据。删除任何用户数据不在计划内，须用户另行明确确认，含旧会话、`spm-` 会话、`secrets.json` 和配对凭证。

留在 `refactor/server-desktop-boundary`。用户要求才提交或推送。交接 PR 前跑通 `./scripts/ci.sh`。

## 必读文档

派活先读 `AGENTS.md`、[编排指南](../../ORCHESTRATION_GUIDE.md)、本计划约束和决策记录、[03](../../design-docs/架构优化/03-服务与客户端边界设计.md) 第 3、15 节及本包所列设计规范。
另读 `packages/hand/README.md`、`packages/README.md` 第 3 到 5 节、[性能约定](../../coding-standards/perf-memory-conventions.md)。连接对照 [V2-02](../../design-docs/架构优化/服务边界-V2-02-连接和凭证.md) 第 5、6 节，成员对照 [V2-04](../../design-docs/架构优化/服务边界-V2-04-Space成员和审批.md) 第 2、5 节。

## 工作包表

| 包和执行者 | 做什么，设计规范 | 能改的目录 | 依赖 → 使用方 | 不做 |
| --- | --- | --- | --- | --- |
| A 手 · Codex | 替换按工具注册的代理。`hand.call` 把 `approved` 换成判断编号和对应决定，复核再执行，按号取结果。同步日志、统计、桌面来源和包说明。[V3-01](../../design-docs/架构优化/服务边界-V3-01-手.md) §3–8 | `packages/hand`、V1 新建的 `packages/connections/`、`packages/util/shared`、`packages/host/agent-host`、`packages/core/runtime`、`packages/core/tool-runtime`、`packages/approval`、`packages/session`、`packages/stats`、`packages/space` 中借用开关的接线、`apps/desktop/src/main`、`scripts` | V1 → 普通会话、Space 协调 Agent、V2 连接和成员验证 | 不自己实现 V2 的配对、名册或开关，不动其他工具的审批策略 |

## 批次和并行

按包编排。Codex 用 `gpt-6.3-astra`。执行者 high，独立复验 xhigh。全仓命令持锁串行。只改归属文件。报告列文件、命令、结果、偏离原因和遗留。失败交还原执行者。

一批，只派 A。协议方法和类型以 `packages/util/shared/src/host-protocol/index.ts` 为准。本批 `HOST_METHODS`、协议、`packages/host/agent-host/src/rpc.ts`、插件清单、连接插件、统计、主进程、生成物和锁文件都只由 A 改。桥接口不变。

与 V2 错开后端写入。两端只走一个连接入口。

| 已有条件 | 本包交付 | 联验 |
| --- | --- | --- |
| 已有 V2 | 复用开关和上限，换成固定工具 | 两个服务验正向、反向和多实例。其他实例不能借默认成员的开关 |

## 覆盖表

机制编号见 [03](../../design-docs/架构优化/03-服务与客户端边界设计.md) §15.2。

| 要改的地方 | 包 | 对照 |
| --- | --- | --- |
| V3-01 §7 的工具、连接和清单 | A | §3.1–3.3、4。机制 19，服务重名。复用 V1 机制 20 和 V2 机制 13 的接口 |
| 手服务、协议、判断编号和读输出 | A | §3.4、5。机制 16，判断与执行绑定。决定 44，完全权限也遵守对方的询问 |
| 日志、统计、桌面主进程、手的 README | A | §3.5、7。核对历史与实时两种来源 |

## 验证

独立复验者在两个空目录各起一个服务，用试验凭证和模拟模型。双服务断言纳入进程套件。记录调用编号、事件次序和脱敏结果。

| A 的命令 | 应看到什么 |
| --- | --- |
| `pnpm --filter @actspace/tool-remote-hand --filter @actspace/hand-service test` | 上下线不改变工具定义。同名 EV2 必须用短标识。分页和选错参数有测试。成员、子智能体和第二跳不可借。拒绝、取消、重连取结果、重启后结果未知都不重复执行 |
| `pnpm --filter @actspace/shared --filter @actspace/agent-host --filter @actspace/tool-runtime test` | 放行、询问、拒绝分开测。换参数、工具、工作区、规则或过期重新判断。等审批和断线时换工具，旧答复失效。仅编号过期且动作不变，人按时答只问一次，审批超时拒绝。对方要求问时完全权限仍问人，模型拿不准转人工。能分段读大输出，别的会话读不到 |
| `pnpm --filter @actspace/runtime --filter @actspace/stats-read-model --filter @actspace/desktop test` | 同一动作只记一次。本机和 EV2 各跑一次 `bash`，数据可分来源，统计界面合计两次。检查历史、实时行与审批卡来源。Space 只有协调者能借 |
| `pnpm typecheck`、`pnpm build`、`pnpm --filter "./packages/connections/*" test`、`pnpm test:agent-host:process` | 两个服务实际借用、断线和重连。接入 V2 时，关开关挡住新请求，原调用仍能收尾。反向默认关，开启后上限有效。切成手后甲做完，乙取消，协调 Agent 只收一次取消通知 |
| `pnpm check:packages`、`pnpm check:hot-path-reads`、`pnpm check:scale-tests`、`pnpm check:docs` | 依赖、插件、热路径和说明都通过 |

## 风险和回退

旧判断能放行新动作、工具重复执行或输出归属不对就停止验收。保留脱敏的判断编号和结果，退给 A。只撤本包改动，在另一空目录复验进入本批时的版本。保留现有连接限制，不在运行中退回旧工具。

## 进度记录

- 2026-12-12 在 `b920bbab` 上开工，按「已有 V2」一行执行。
- 2026-12-13 A 在 `16cbbcc3` 接入固定工具、双向借用和两段审批。`dd6feacb` 同步包地图。首验 21/25。`33e29d1d` 修通知、短标识、判断容量和来源。
- 2026-12-13 二验仍有两项必改。`37e03bf9` 修中间清单和过期复核。三验退回三项。编排者留一项待定。`e8bd0108` 修迟到清单、审批文字和配对额度。第四次窄复验进行中。
- 2026-12-13 真实窗口首验借手 6/9，未通过。`37e03bf9` 修预览和来源投影，V2 C 在 `1121416a` 修审批恢复和历史行。第二轮复验进行中。见[执行记录](../../exec-runs/20261212-service-boundary-v3/execution-process.md)。

## 决策记录

- 2026-12-12 用户确认 V1 后可开工，手的全部改动交一个后端包。
- 2026-12-12 用户确认决定 51、52、56。V2 C 只给默认成员显示开关。切成手时保留当前一轮，取消未开始的调用并通知协调 Agent。同名工具合并显示，数据保留服务。
- 2026-12-12 判断编号和人工答复分别从判断、发问起算，各 3 小时。仅编号过期时复核相同动作，沿用按时答复。
- 2026-12-13 **待用户确认**　编排者批准 `ApprovalRequest.handCommand`。借用 Bash 的询问给人工和审批模型同一条脱敏预览。上限 4096 个 UTF-16 单元，含截断标记。授权范围需遮盖时只给单次审批。
- 2026-12-13 **待用户确认**　编排者裁定给本人客户端的 `assistant/message` 原始参数暂不遮盖。每会话、每配对各限 2000 个待提交判断，全服务 4000 个。`ask` 身份保留至签发后 6 小时供复核。窗口修复由 V2 C 补渲染进程，桥不变。
