# 服务边界 V1 服务独立

## 目标

内核移出 Electron。Mac 和服务器共用服务入口，桌面只走协议。

## 范围

交付 [V1-01](../../../design-docs/架构优化/服务边界-V1-01-总览.md) 和下表设计规范。主进程归后端。

## 不做什么

不改渲染进程。Web 仅更新测试协议名和事件样例。暂留代理、抄记录、`desk` 和旧手，不验跨机单份日志。

## 约束

开发阶段，单用户。无向后兼容、迁移或双路径。隔离旧数据。删除任何用户数据不在计划内，须用户另行明确确认，含旧会话、`spm-` 会话、`secrets.json` 和配对凭证。

留在 `refactor/server-desktop-boundary`。用户要求才提交或推送。交接 PR 前跑通 `./scripts/ci.sh`。

## 必读文档

先读 `AGENTS.md`、[编排指南](../../../ORCHESTRATION_GUIDE.md)、[03](../../../design-docs/架构优化/03-服务与客户端边界设计.md) §3、15、本计划和包内设计规范。
另读 `packages/README.md` §3–5、`docs/coding-standards/perf-memory-conventions.md`。E 读 `docs/FRONTEND_VERIFICATION.md`。

## 工作包表

| 包（Codex） | 任务和设计规范 | 写入范围 | 依赖 → 使用方 | 不做 |
| --- | --- | --- | --- | --- |
| A 契约 | 定桥路由、类型、恢复方法和转发字段。[V1-02][协议] §2.1、3–6、8 | `packages/util/shared` | P0 → B–E | 不写实现 |
| B 进程和装配 | 先监听 IPC 断开，逆序退出，独立装配最小组合。管认证、锁、密钥和唯一配置写入口。[V1-03](../../../design-docs/架构优化/服务边界-V1-03-启动退出和密钥.md) §2–10 | `apps/cli`、`scripts`、`packages/client/client`、`packages/host`、`packages/core/runtime`，新建 `packages/settings/` | A → C、D 联调及 E | 不改桌面 |
| C 实例和重启 | 做默认实例、增删改、模型和队首续跑，补六处缺口。[V1-04](../../../design-docs/架构优化/服务边界-V1-04-重启.md) §2–6、[V1-05](../../../design-docs/架构优化/服务边界-V1-05-实例模型.md) §2–8 | `packages/` 下的 core/agent-service、session、llm、stats、background-tasks、shell/tool-shell、sandbox、space/roster、space/space、server-agent/remote-runner | A → B、D 联调及 E | 不写密钥 |
| D 协议补全 | 搬领域实现，登记方法和事件，隔离工具和回程。[V1-02][协议] §3–6、8，V1-01 §5、6 | `packages/` 下新建 workspace、connections，另管 browser、skill、shell/python-runtime、space/tool-space、server-agent/tool-space-remote | A → E、V2、V3 | 不改桌面 |
| E 主进程改成转发 | 用 `ELECTRON_RUN_AS_NODE=1` 和 Node IPC 拉起服务并转发，删进程内内核。[V1-02][协议] §3–6、8，V1-03 §2、3、10，V1-05 §3、4、8 | `apps/desktop`、`apps/web/src/test/helpers`、`apps/web/src/**/test`（仅事件样例）、`packages/host/desktop-app`、`packages/core/runtime`、`scripts` | B、C、D → V2、V3 | 不留本机兜底 |

[协议]: ../../../design-docs/架构优化/服务边界-V1-02-一套协议.md

## 批次和并行

夜间按包编排。执行者用 `gpt-6.3-astra`、`high`。独立复验用 Codex、`xhigh`。仓库级命令持锁串行。

1. A 独占共享包。方法名和类型只认 `packages/util/shared/src/host-protocol/index.ts`。第二批冻结，缺项退 A。
2. A 通过后 B、C、D 并行，先分测再联调。下表优先，旧主进程只读。
3. E 与第三轮修复并行。交界按文件和主题认领。

| 第二批 | 唯一写入方 |
| --- | --- |
| `packages/host/agent-host/src` | D 管 rpc.ts、observation.ts、live-output.ts、desk.ts 及同名测试。C 管 node-ports/model-router.ts、同目录的 model-connection.ts 和模型测试。其余归 B |
| `packages/core/runtime/src` | C 管 harness、session 的业务文件。其余归 B，含 plugin-catalog.ts 和生成物 |
| 登记 | D 管 `packages/` 下 im、english-learning、external-engine、harness-evolution、space/space-board。B、C 登记各自插件。B 列 03 §15.4 插件表，独占包地图、分组 README、锁文件、契约矩阵和构建图 |

## 覆盖表

机制编号见 03 §15.2。

| 要改的地方 | 包 | 机制 |
| --- | --- | --- |
| V1-01 §9、V1-02 §8 | A 契约，B 装配，C 实例，D 领域和分发，E 桌面适配、守卫和旧宿主 | 6 D，7 A/D，8 B，17 D/E |
| V1-03 §10 | B 服务、命令、安装、密钥、打包，C 路由，D 媒体，E 拉起、删旧凭证代码和加载器 | 9 B/C，10 B/C，20 A/B |
| V1-04 §6 | B 管理锁和启动接线（d、f），C 账本、日志、后台、统计、Space 和代理（a–f 验收） | 3、4 C |
| V1-05 §8 | C 名册、运行时、Space 和模型，D 会话创建及删除旧模型方法，B 命令行，E 桥 | 11、12 C |

## 验证

第二批跑 `pnpm --filter "./packages/*/*" test`。详见[执行记录](../../../exec-runs/20261212-service-boundary-v1/execution-process.md)。

| 包 | 命令 | 预期 |
| --- | --- | --- |
| A | 步骤 2、4 | 226 项无遗漏或重名 |
| B | `pnpm --filter @actspace/agent-cli --filter @actspace/agent-host test`、`pnpm test:release-scripts` | 不抢锁，服务占目录时拒绝持久化和恢复。手动只听本机，并发写不丢字段，不读环境密钥 |
| C | `pnpm --filter @actspace/agent-service --filter @actspace/runtime --filter "./packages/session/*" --filter @actspace/roster --filter @actspace/remote-runner test` | 默认 main，清除生效。验六个缺口。停止不续，三次未完停，代理不重复提交 |
| D | `pnpm --filter @actspace/agent-host --filter @actspace/tool-space --filter @actspace/tool-space-remote test`、`pnpm check:packages` | 登记唯一，缺能力拒绝，撤订、会话和回程独立 |
| E | `pnpm typecheck`、`pnpm build`、`pnpm --filter @actspace/desktop test`、`pnpm test:agent-host:process`、`pnpm package:desktop`、`pnpm dev:log` | 实开 Electron 验握手、工具进度、流式重连、25 MiB 图片分块、审批、旧代理观察、退出无残留 |

E 仅验 ad-hoc 包。跑 `codesign --verify --deep --strict`，验握手、SQLite、esbuild、断管、恢复、回环列表、增量和面板。B、C 查进程身份及后台残留。

E 另跑 `pnpm test`、`pnpm check:hot-path-reads`、`pnpm check:scale-tests`、`pnpm check:docs`。

## 风险和回退

失败退原包。只撤本次改动，隔离复验上一版。

## 进度记录

- 2026-12-12 P0 放行。A `5ee4aaa3`、`7aeaff9f`。B、C、D 两轮 `5b88ed5c`、`f9cc7c13` 均未通过独立验收。
- 2026-12-12 `f6a36747` 修复 17 项，退役 desktop-app。`b6f91e7f` 切换主进程。B、C、D 第三次和 E 首次独立验收中。修复插件副本和回退 3 项、Web 限速 1 项后重跑全仓测试。

## 决策记录

- 2026-12-12 A 定 `actspace-host/2` 共 213 个方法。试听由服务合成，客户端播放。
  - 桥 226 项。同名 136、翻译 30、拆分 23、Electron 20、预加载 2、Host 事件 13、会话事件 2。
- 2026-12-12 B 分设启动锁和目录锁。占用时拒绝 `persist`、`resume`。`commitDomain` 一次发布配置、密钥引用和版本。
- 2026-12-12 C 用 `agt_main` 对应 `main`。按会话、实例、服务选模型。按中断轮次去重，续跑排在队首，计为叫醒。停止撤信。中断与终态分开通知。两类审批以 `permission/decided` 作废。评估入箱后清来源。命令先登记再放行。
- 2026-12-12 D 全局登记，按会话核能力，按任务取回程。重同步保留来源游标。获准给 `sessions.panel` 加 `childFacts`，渲染进程不改。
- 2026-12-12 E 本机和远端共用 `DesktopRpc`。令牌只经 IPC。退出同时计时，服务限 15 秒，桌面限 35 秒。服务存 22 项设置，客户端存 7 项。
- 2026-12-12 所有者允许 Computer Use 验收自行启动的本分支构建。仅用新建临时 `ACTSPACE_HOME` 和 `ACTSPACE_DESKTOP_DATA_DIR`。
