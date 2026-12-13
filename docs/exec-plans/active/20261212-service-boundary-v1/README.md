# 服务边界 V1 服务独立

## 目标

内核移出 Electron。Mac 和服务器共用服务入口，桌面只走协议。

## 范围

交付 [V1-01](../../../design-docs/架构优化/服务边界-V1-01-总览.md) 和下表设计规范。主进程归后端。

## 不做什么

不改渲染进程。Web 只改协议测试和配对限速识别。代理、抄记录、`desk` 和旧手留给后续计划。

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

夜间按包编排。Codex 用 `gpt-6.3-astra`。执行者 high，独立复验 xhigh。全仓命令持锁串行。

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

E 仅验 ad-hoc 包。跑 `codesign --verify --deep --strict`，验握手、SQLite、插件 TypeScript 编译、断管、恢复、回环列表、增量和面板。B、C 查进程身份及后台残留。

E 另跑 `pnpm test`、`pnpm check:hot-path-reads`、`pnpm check:scale-tests`、`pnpm check:docs`。

## 风险和回退

失败退原包。只撤本次改动，隔离复验上一版。

## 进度记录

- 2026-12-12 P0 放行。A 复验通过。B、C、D 第三轮修复见 `f6a36747`。E 在 `b6f91e7f` 切换主进程。
- 2026-12-12 `65601646` 修 B、C、D 第四轮和 E 第二轮。D 第四次复验通过。`0a818abe` 修 B、C 第五轮。B 第五次复验通过。
- 2026-12-12 `e4da3879` 修 C 第六轮和 E 第三至五轮。C 第六次复验通过。`b920bbab` 接入 V2 界面。
- 2026-12-13 E 第五次复验发现首次读取误报换代。`1e08dcca` 修复，第六次窄复验通过。五包均通过独立复验。全量检查见 [V2 步骤 16](../../../exec-runs/20261212-service-boundary-v2/execution-process.md)。

## 决策记录

- 2026-12-12 A 定 213 个方法。B 一次发布配置和密钥引用。C 按中断链撤信。D 按订阅分配缓冲。`sessions.panel` 加 `childFacts`，渲染进程不改。
- 2026-12-12 E 共用 `DesktopRpc`，令牌只走 IPC。退出同时计时，服务 15 秒，桌面 35 秒。旧代理四项交 V2。离线缓存按服务给的 `historyGeneration` 整代失效。
- 2026-12-12 所有者允许 Computer Use 操作本分支已运行窗口。事故后只准脚本隔离启动，每次操作前核对进程，退出后只查进程。
