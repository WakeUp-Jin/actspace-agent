# 服务边界 V2 服务之间的往来

## 目标

Mac 的 Space 调用服务器 1 的 Agent 2。过程只存执行方。断线重启后结果仍送达。

## 范围

V1 通过后交付 [V2-01](../../../design-docs/架构优化/服务边界-V2-01-总览.md) 及下表设计规范，含四处界面。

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
| A 连接和调用 · Codex | 接凭证、开关、发件箱。转发区分入口和来源的 `epoch`，按连接、订阅号和上游代次映射。交付地址、名册、绑定、调用记录和成员接口类型。[V2-02](../../../design-docs/架构优化/服务边界-V2-02-连接和凭证.md) §2–11、[V2-03](../../../design-docs/架构优化/服务边界-V2-03-地址和调用.md) §2–7 | V1 新建的 `packages/connections/`、`packages/host/agent-host`、`packages/util/shared`、`packages/client`、`packages/space/roster`、`packages/hand`、`packages/session`、`packages/core`、`scripts/test`、V1 新建的 `packages/settings/`、`apps/desktop/src/main` | V1 → B、C、V3 | 不删远程运行器，不改界面 |
| B Space 成员 · Codex | 接本机和远程成员、状态、统计、回程工具和文件。`approvals.decide` 存决定、生效权限和版本，回可查的收据。删代理、镜像和旧通道。[V2-04](../../../design-docs/架构优化/服务边界-V2-04-Space成员和审批.md) §2–9 | `packages/space`、`packages/stats`、`packages/server-agent`、`packages/approval`、`packages/core`、`packages/session`、`packages/host/agent-host`、V1 新建的 `packages/connections/`、`packages/util/shared/src/space/stats-fold.ts`、`apps/desktop/src/main`、`scripts` | A → C 联调、桌面及 V3 的成员开关 | 不改桥和界面 |
| C 界面四处 · Opus | 按地址开面板，首次调用前留空。远程托盘补「本会话都允许」和「完全权限」，按收据显示生效值。只给服务器默认成员显示当手开关。[V2-04](../../../design-docs/架构优化/服务边界-V2-04-Space成员和审批.md) §2.7、3、6.2–6.4、8–10 | 仅 `apps/desktop/src/renderer` 这四处和对应测试、模拟数据 | A → B 联调、桌面用户 | 不改后端或共享类型 |

## 批次和并行

编排模式，分工计划。Codex 用 `gpt-6.3-astra`、`xhigh`。主会话只派活、读报告。每包派 Sonnet 子智能体跑命令，报结果、偏离和遗留。构建串行。

1. A 独占 `packages/util/shared/src/host-protocol/index.ts`（方法与类型唯一来源）、桥、`HOST_METHODS`、`packages/host/agent-host/src/rpc.ts` 和连接插件。先列 03 §15.4 调用关系表和权限表，隔离验证协议。交成员、状态、地址和版本收据类型及样例。
2. A 通过，B、C 并行。B 独占本批后端，含主进程、连接、清单、锁文件、构建图和契约矩阵。C 只写渲染进程。协议和桥冻结，缺字段退 A 改。
3. B 查清组合、提示、会话识别和恢复的引用再删运行器。成员、交付、统计、审批一次切换，去掉 `hosts.call`。B、C 合验。

与 V3 错开后端写入。后完成的一方联验反向借用、连接上限和默认成员开关。

## 开工前要定的

| 出处 | 包 | 安排 |
| --- | --- | --- |
| V2-02 §12、V2-03 §8 | A | 发件箱单项上限、最终回复长度、远程实例本机编号算法和保留前缀。包开工时由执行者定，记进决策记录 |
| V2-03 §8 | A、B | 定子会话结算点。按 P0 实验 3 复验首次确认丢失和投信前重启 |
| V2-02 §12 | A | P0 证实混用 epoch 会丢增量。复验同号订阅、重连和反向改权限 |
| V2-04 §10 | B、C | P0 只验了收据原型。复验同时答、裁决落盘前中止、权限同步和多实例切换 |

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

C 复验用 `pnpm typecheck`、`pnpm build`、`pnpm --filter @actspace/desktop dev:renderer` 看模拟场景。关闭模拟，跑 `pnpm dev:log`。真实 Electron 验空面板、按地址看过程、重连、托盘两项和上限、同服两个实例只显示默认成员开关。四处逐项记通过、失败或未覆盖，附脱敏证据。

B 复验用 `pnpm build && pnpm test:agent-host:process`、`pnpm check:hot-path-reads`、`pnpm check:scale-tests`、`pnpm check:docs`、`pnpm test`。两服务复验文件中断、离线信、收据重发、移除后重配。

## 风险和回退

投信重复或权限不一致就停。保留调用号和收据，撤本次改动，隔离复验 V1。

## 进度记录

- 2026-12-12 草案，等 V1 交接。

## 决策记录

- 2026-12-12 后端归 Codex，界面归 Opus。
- 2026-12-12 用户确认决定 51–53。C 加默认成员开关。切成手取消排队调用并通知协调 Agent。离线归档重连补做。
