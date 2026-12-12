# 服务边界 V2 服务之间的往来

## 目标

Mac 的 Space 调用服务器 1 的 Agent 2。过程只存执行方。断线重启后结果仍送达。

## 范围

交付 [V2-01](../../../design-docs/架构优化/服务边界-V2-01-总览.md) 及下表设计规范，含四处界面。

## 不做什么

不改 `apps/web`、其他界面和外部引擎。不做多跳、过程缓存、Space 外入口或固定手工具。已有的手也受连接限制。

## 约束

开发阶段，单用户。无向后兼容、迁移或双路径。隔离旧数据。删除任何用户数据不在计划内，须用户另行明确确认，含旧会话、`spm-` 会话、`secrets.json` 和配对凭证。

留在 `refactor/server-desktop-boundary`。用户要求才提交或推送。交接 PR 前跑通 `./scripts/ci.sh`。

## 必读文档

先读 `AGENTS.md`、[编排指南](../../../ORCHESTRATION_GUIDE.md)、[03](../../../design-docs/架构优化/03-服务与客户端边界设计.md) §3、15、本计划和包内设计规范。
读 `packages/README.md` §3–5 和 `docs/coding-standards/perf-memory-conventions.md`。C 读[新功能清单](../../../design-docs/frontend/front-新功能开发清单.md)和三份全局规范，查[前端索引](../../../design-docs/frontend/README.md)和[桌面验收](../../../FRONTEND_VERIFICATION.md)。

## 工作包表

| 包和执行者 | 任务和设计规范 | 写入范围 | 依赖 → 使用方 | 不做 |
| --- | --- | --- | --- | --- |
| A 连接和调用 · Codex | [V2-02](../../../design-docs/架构优化/服务边界-V2-02-连接和凭证.md) §2–11、[V2-03](../../../design-docs/架构优化/服务边界-V2-03-地址和调用.md) §2–7 | `packages/` 下 `connections/`、`host/agent-host`、`util/shared`、`client`、`space/roster`、`hand`、`session`、`core`、`settings/`。另管 `scripts/test`、`apps/desktop/src/main` | V1 → B、C、V3 | 不改界面或删运行器 |
| B Space 成员 · Codex | [V2-04](../../../design-docs/架构优化/服务边界-V2-04-Space成员和审批.md) §2–9 | `packages/` 下 `space`、`stats`、`server-agent`、`approval`、`core`、`session`、`host/agent-host`、`connections/`、`util/shared/src/space/stats-fold.ts`。另管 `apps/desktop/src/main`、`scripts` | A → C 联调、桌面及 V3 的成员开关 | 不改桥和界面 |
| C 界面四处 · Opus | 成员面板、空状态、审批托盘、默认成员开关。[V2-04](../../../design-docs/架构优化/服务边界-V2-04-Space成员和审批.md) §2.7、3、6.2–6.4、8–10 | 仅 `apps/desktop/src/renderer` 这四处和对应测试、模拟数据 | A → B 联调、桌面用户 | 不改后端或共享类型 |

## 批次和并行

按包编排。Codex 用 `gpt-6.3-astra`。执行者 high，独立复验 xhigh。全仓命令持锁串行。

1. A 独占协议、桥、方法表、Host 分发与连接。先列调用和权限表，交类型与样例。
2. B、C 并行。B 独占本批后端、主进程、清单、锁文件和构建图。C 只写渲染进程。协议缺项退 A。
3. B 查清依赖再删运行器。B、C 合验。与 V3 错开后端写入，联验反向借用、连接上限和默认成员开关。

## 覆盖表

机制编号见 03 §15.2。

| 要改的地方 | 包 | 机制 |
| --- | --- | --- |
| V2-01 §8 | A 连接、Host、共享、名册和主进程转发。B 成员和清理。C 四处界面 | 6 B 承接 V1 |
| V2-02 §11 | A 连接插件、设备、双向方法表、协议、手、停用绑定、设置和权限读写 | 2、5、13、17 A |
| V2-03 §7 | A 调用、任务、文件头、名册和类型。B 用量统计和删除运行器 | 1、2 A/B，11、20 A 承接 V1 |
| V2-04 §9 | B 成员、归档、切换、提醒、工具、统计、文件、审批和删镜像。C 地址、空面板、托盘、开关 | 1、2、14、15、18 B，15、18 C 显示 |

## 验证

`ACTSPACE_HOME`、`ACTSPACE_DESKTOP_DATA_DIR` 各指向新空目录，两服务分开。各包命令须通过并有断言。

| 包 | 命令 | 预期 |
| --- | --- | --- |
| A | `pnpm --filter @actspace/shared --filter @actspace/agent-host --filter @actspace/roster --filter @actspace/hand-service test`、`pnpm build && pnpm test:agent-host:process`、`pnpm --filter "./packages/connections/*" test` | 拒绝多跳和跨绑定写。关闭可收尾。首信去重，异文冲突。先取消只回零用量收据。重连先停用旧绑定，不再投积压调用。反向只改权限，不代答。撤订独立，重连重取快照，丢弃旧代增量 |
| B | `pnpm --filter "./packages/space/*" --filter @actspace/stats-read-model --filter @actspace/runtime --filter @actspace/agent-host test`、`pnpm check:packages` | 先发文件只建一条会话。重启每人一信，用量、提醒、裁决各一次。丢回执能查原版本。日志只存执行方。重连补归档。切成手跑完甲，取消排队的乙和未送达的丙，各通知协调者一次。仅默认成员可切换 |
| C | `pnpm --filter @actspace/desktop test`、`pnpm check:renderer-bridge`、`pnpm check:ipc-channels`、`pnpm check:frontend-tokens`、`pnpm check:frontend-theme` | 四处有渲染测试。面板不建会话，先发文件仍空。按地址读实例，无建议不授长期许可。非默认行无开关 |

C 用 `pnpm typecheck`、`pnpm build`、`pnpm --filter @actspace/desktop dev:renderer` 验模拟场景。关闭模拟，跑 `pnpm dev:log`。用 Electron 验面板、重连、托盘权限上限和多实例开关，逐项记证据。

B 复验用 `pnpm build && pnpm test:agent-host:process`、`pnpm check:hot-path-reads`、`pnpm check:scale-tests`、`pnpm check:docs`、`pnpm test`。两服务复验文件中断、离线信、收据重发、移除后重配。

## 风险和回退

投信重复或权限不一致就停。保留调用号和收据，撤本次改动，隔离复验 V1。

## 进度记录

- 2026-12-12 A 在 `65601646`、`0a818abe` 接通调用。首验两项必改已修，复验通过。`e4da3879` 合入修复和 B 成员切换。C 在 `b920bbab` 完成四处界面，模拟验收通过。
- 2026-12-13 B 首验 28/33。`422613a8` 修五项和错误码。二验仍有文件重复和误删。`59cbdb1c` 改按文件身份恢复。三验只验恢复，通过。`eae91283` 隔离损坏记录。
- 2026-12-13 真实窗口首验 21/31，未通过。`3e9baff7` 串行订退并补任务更新。`1121416a` 修面板、托盘和借手来源。第二轮复验进行中。见[执行记录](../../../exec-runs/20261212-service-boundary-v2/execution-process.md)。

## 决策记录

- 2026-12-12 A 定发件箱单项 768 KiB，回复截到 64 KiB 并标记。显示编号用 `agt_peer_<服务编号长度>_<服务编号>_<实例编号>`。根调用末轮终态时汇总已落盘子轮次，去重冻结。
- 2026-12-12 B 按配对代次、Space、成员、实例绑定。首次调用或发文件才建会话。移出保留用量，不摊费用。确认未收才重发。审批与权限串行。归档按绑定排队。按决定 51–53 切手保留在跑任务，取消其余并通知。
- 2026-12-12 **待用户确认**　编排者批准三次契约补充。① 加 `spaces.sendMember`、`spaces.stopMember`、`spaces.setMemberPermission`。`spaces.markViewed` 改用 `viewId`，收据带 `workDir`。② 删旧代理声明、desk 和用户 `files.place`。成员文件走专用操作。③ 服务补 `historyGeneration`，编辑重写才递增。
- 2026-12-13 **待用户确认**　编排者裁定「加入前说明」不加契约或界面，`userForwarding` 只供服务预检。说明位置和首次调用前是否提供输入框待定。统一改权限失败保留已确认变更，不发布新默认值。窗口修复扩到实时消息、权限控件和借手来源。
