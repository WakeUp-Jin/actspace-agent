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
| A 连接和调用 · Codex | [V2-02](../../../design-docs/架构优化/服务边界-V2-02-连接和凭证.md) §2–11、[V2-03](../../../design-docs/架构优化/服务边界-V2-03-地址和调用.md) §2–7 | `packages/` 下 `connections`、`host/agent-host`、`util/shared`、`client`、`space/roster`、`hand`、`session`、`core`、`settings`。另管 `scripts/test` 和桌面主进程 | V1 → B、C、V3 | 不改界面或删运行器 |
| B Space 成员 · Codex | [V2-04](../../../design-docs/架构优化/服务边界-V2-04-Space成员和审批.md) §2–9 | `packages/` 下 `space`、`stats`、`server-agent`、`approval`、`core`、`session`、`host/agent-host`、`connections`、`util/shared/src/space/stats-fold.ts`。另管桌面主进程和 `scripts` | A → C、V3 | 不改桥和界面 |
| C 界面四处 · Opus | [V2-04](../../../design-docs/架构优化/服务边界-V2-04-Space成员和审批.md) §2.7、3、6.2–6.4、8–10 | 仅 `apps/desktop/src/renderer` 四处及测试、模拟数据 | A → B、桌面 | 不改后端或共享类型 |

## 批次和并行

按包编排。Codex 用 `gpt-6.3-astra`。执行者 high，独立复验 xhigh。全仓命令持锁串行。

1. A 独占协议、桥、方法表、Host 分发和连接。交调用表、权限表、类型与样例。
2. B、C 并行。B 独占后端、主进程、清单、锁文件和构建图。协议缺项退 A。
3. B 查依赖再删运行器。与 V3 错开后端写入，合验反向借用、连接上限和开关。

## 覆盖表

机制编号见 03 §15.2。

| 要改的地方 | 包 | 机制 |
| --- | --- | --- |
| V2-01 §8 | A 连接和转发，B 成员，C 界面 | 6 B 承接 V1 |
| V2-02 §11 | A 连接、设备、协议、绑定、手、设置与权限 | 2、5、13、17 A |
| V2-03 §7 | A 调用、任务、文件头、名册。B 统计和删运行器 | 1、2 A/B，11、20 A 承接 V1 |
| V2-04 §9 | B 成员、归档、提醒、工具、文件、审批和删镜像。C 面板、空状态、托盘、开关 | 1、2、14、15、18 B，15、18 C |

## 验证

`ACTSPACE_HOME`、`ACTSPACE_DESKTOP_DATA_DIR` 各指向新空目录，两服务分开。各包命令须通过并有断言。

| 包 | 命令 | 预期 |
| --- | --- | --- |
| A | `pnpm --filter @actspace/shared --filter @actspace/agent-host --filter @actspace/roster --filter @actspace/hand-service test`、`pnpm build && pnpm test:agent-host:process`、`pnpm --filter "./packages/connections/*" test` | 拒绝多跳和跨绑定写。关闭可收尾。首信去重，异文冲突。先取消回零用量。重连停旧绑定、弃积压、重取快照。反向只改权限，不代答。撤订独立，丢弃旧代增量 |
| B | `pnpm --filter "./packages/space/*" --filter @actspace/stats-read-model --filter @actspace/runtime --filter @actspace/agent-host test`、`pnpm check:packages` | 先发文件只建一会话。重启每人一信，用量、提醒、裁决各一次。丢回执查原版本。日志只存执行方。重连补归档。仅默认成员可切手。跑完甲，取消排队的乙和未送达的丙，各通知协调者一次 |
| C | `pnpm --filter @actspace/desktop test`、`pnpm check:renderer-bridge`、`pnpm check:ipc-channels`、`pnpm check:frontend-tokens`、`pnpm check:frontend-theme` | 四处有渲染测试。面板不建会话，先发文件仍空。按地址读实例，无建议不授长期许可。非默认行无开关 |

C 用 `pnpm typecheck`、`pnpm build`、`pnpm --filter @actspace/desktop dev:renderer` 验模拟场景。关闭模拟，跑 `pnpm dev:log`。用 Electron 验面板、重连、托盘权限上限和多实例开关，逐项记证据。

B 复验用 `pnpm build && pnpm test:agent-host:process`、`pnpm check:hot-path-reads`、`pnpm check:scale-tests`、`pnpm check:docs`、`pnpm test`。两服务复验文件中断、离线信、收据重发、移除后重配。

## 风险和回退

投信重复或权限不一致就停。保留调用号和收据，撤本次改动，隔离复验 V1。

## 进度记录

- 2026-12-12 A `65601646`、`0a818abe` 接通调用。首验两项修后通过。`e4da3879` 合入修复和 B 成员切换。C `b920bbab` 四处界面模拟通过。
- 2026-12-13 B 首验 28/33。`422613a8` 修五项和错误码。二验仍重复和误删。`59cbdb1c` 按文件身份恢复，窄复验通过。`eae91283` 隔离损坏记录。
- 2026-12-13 窗口首验退 9 项。二验过 8/9，退 4 项。三验退 3 项。四验退 6 项，均在审批恢复。五验 110/112。`73769357` 修路径末段，六验通过。
- 同日全量检查 25/29、28/29、28/29、29/30。`73769357` 包启动失败。`7d0fe761` 修依赖，窗口复验 6/6。见[步骤 9–18](../../../exec-runs/20261212-service-boundary-v2/execution-process.md)。

## 决策记录

- 2026-12-12 A 发件箱单项 768 KiB，回复截到 64 KiB 并标记。编号用 `agt_peer_<服务编号长度>_<服务编号>_<实例编号>`。根调用结束时汇总已落盘子轮次，去重冻结。
- 2026-12-12 B 按配对代次、Space、成员、实例绑定。首次调用或发文件建会话。移出留用量，不摊费用。确认未收才重发。审批和权限串行。归档按绑定排队。切手保留在跑任务，取消其余并通知。
- 2026-12-12 **待用户确认**　编排者批准加 `spaces.sendMember`、`spaces.stopMember`、`spaces.setMemberPermission`。`spaces.markViewed` 用 `viewId`，收据带 `workDir`。删旧代理声明、desk 和用户 `files.place`。成员文件走专用操作。编辑重写才递增 `historyGeneration`。
- 2026-12-13 **待用户确认**　统一改权限失败保留已生效项，不发布新默认值。窗口修复扩到消息、权限和借手来源。编排者批准 `tool_approval_required` 加可选 `origin`、`preview`。实时和恢复共用展示数据。

## 后续

- **待用户确认**　加入前说明不加契约和界面，`userForwarding` 只供预检。说明位置、首次调用前输入框待定。借手 glob、grep 暂不回传脱敏表达式。
- 快速完成偶显待答。断线报 Peer disconnected。部分恢复卡下有 Operating Space · Expanding。拒绝行带来源。
- 目录卡重复目标。样例执行一次，输出显示两次。写入、编辑行用全路径。删除成功历史可能省略末段，悬浮可见。拒绝历史只留 user-denied 和适用来源。
- 打包版借手历史详情首行只有 `$`。成员页两处显示同一封协调者来信正文。
- 并发负载下偶发超时，单跑通过。
