# 服务边界 V1 服务独立

## 目标

内核移出 Electron。Mac 和服务器共用服务入口，桌面只走协议。

## 范围

交付 [V1-01](../../../design-docs/架构优化/服务边界-V1-01-总览.md) 和下表设计规范。主进程归后端。

## 不做什么

不改渲染进程。Web 只改测试助手的协议名。暂留代理、抄记录、`desk` 和旧手，不验跨机单份日志。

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
| E 主进程改成转发 | 用 `ELECTRON_RUN_AS_NODE=1` 和 Node IPC 拉起服务并转发，删进程内内核。[V1-02][协议] §3–6、8，V1-03 §2、3、10，V1-05 §3、4、8 | `apps/desktop`、`apps/web/src/test/helpers`、`packages/host/desktop-app`、`packages/core/runtime`、`scripts` | B、C、D → V2、V3 | 不留本机兜底 |

[协议]: ../../../design-docs/架构优化/服务边界-V1-02-一套协议.md

## 批次和并行

夜间按分工计划编排。Codex 用 `gpt-6.3-astra`、`xhigh`。主会话只派活、读报告。每包由 Sonnet 复验。构建串行。

1. A 独占共享包。方法名和类型只认 `packages/util/shared/src/host-protocol/index.ts`。第二批冻结，缺项退 A。
2. A 通过后 B、C、D 并行，先分测再联调。下表优先，旧主进程只读。
3. 三包通过再派 E，独占清单、依赖和生成物。

| 第二批 | 唯一写入方 |
| --- | --- |
| `packages/host/agent-host/src` | D 管 rpc.ts、observation.ts、live-output.ts、desk.ts 及同名测试。C 管 node-ports/model-router.ts、同目录的 model-connection.ts 和模型测试。其余归 B |
| `packages/core/runtime/src` | C 管 harness、session 的业务文件。其余归 B，含 plugin-catalog.ts 和生成物 |
| 登记 | D 管 `packages/` 下 im、english-learning、external-engine、harness-evolution、space/space-board。B、C 登记各自插件。B 列 03 §15.4 插件表，独占包地图、分组 README、锁文件、契约矩阵和构建图 |

## 开工前要定的

| 出处 | 包 | 安排 |
| --- | --- | --- |
| V1-01 §10 | D | P0 回程串用。按会话选工具，按任务取回程 |
| V1-02 §9 | E | 测回环列表、增量和面板 |
| V1-03 §11 | B、E | ad-hoc 常规校验通过，严格校验失败。Developer ID + hardened runtime 未覆盖，待用户确认 |
| V1-04 §7 | B、C | 验非空队列先续跑、各平台进程启动时间、普通和沙箱后台及转后台残留 |
| V1-04 §7、V1-05 §9 | C | 候选清单位置、审批作废记录、评估叫醒、自进化审批作废、默认 Agent 的具体编号。包开工时由执行者定，记进决策记录 |
| V1-05 §9 | C | 试三条路由和外部引擎未装、未登录、可用三种情况 |

## 覆盖表

机制编号见 03 §15.2。

| 要改的地方 | 包 | 机制 |
| --- | --- | --- |
| V1-01 §9、V1-02 §8 | A 契约，B 装配，C 实例，D 领域和分发，E 桌面适配、守卫和旧宿主 | 6 D，7 A/D，8 B，17 D/E |
| V1-03 §10 | B 服务、命令、安装、密钥、打包，C 路由，D 媒体，E 拉起、删旧凭证代码和加载器 | 9 B/C，10 B/C，20 A/B |
| V1-04 §6 | B 管理锁和启动接线（d、f），C 账本、日志、后台、统计、Space 和代理（a–f 验收） | 3、4 C |
| V1-05 §8 | C 名册、运行时、Space 和模型，D 会话创建及删除旧模型方法，B 命令行，E 桥 | 11、12 C |

## 验证

B 更新依赖、生成物和旧环境变量测试。第二批跑 `pnpm --filter "./packages/*/*" test`。命令须通过且有断言。

| 包 | 命令 | 预期 |
| --- | --- | --- |
| A | [执行记录和命令](../../../exec-runs/20261212-service-boundary-v1/execution-process.md) | 226 项无遗漏或重名 |
| B | `pnpm --filter @actspace/agent-cli --filter @actspace/agent-host test`、`pnpm test:release-scripts` | 不抢锁。服务占目录时 `persist`、`resume` 报服务正在运行。手动只听本机，并发写不丢字段，不读环境密钥 |
| C | `pnpm --filter @actspace/agent-service --filter @actspace/runtime --filter "./packages/session/*" --filter @actspace/roster --filter @actspace/remote-runner test` | 默认 main，清除生效。验六个缺口。停止不续，三次未完停，代理不重交。续跑只计叫醒 |
| D | `pnpm --filter @actspace/agent-host --filter @actspace/tool-space --filter @actspace/tool-space-remote test`、`pnpm check:packages` | 登记唯一，缺能力拒绝，撤订、会话和回程独立 |
| E | `pnpm typecheck`、`pnpm build`、`pnpm --filter @actspace/desktop test`、`pnpm test:agent-host:process`、`pnpm package:desktop`、`pnpm dev:log` | 实开 Electron 验握手、工具进度、流式重连、25 MiB 图片分块、审批、旧代理观察、退出无残留 |

E 用 Developer ID 加固包跑 `codesign --verify --deep --strict`。按 P0 实验 1 复验内置 Node 握手、SQLite、esbuild、就绪前后断开、同起点的 15 秒和 35 秒退出期限及协议恢复。

E 另跑 `pnpm test`、`pnpm check:hot-path-reads`、`pnpm check:scale-tests`、`pnpm check:docs`。试跑用空目录，指定 `ACTSPACE_HOME`、`ACTSPACE_DESKTOP_DATA_DIR`。

## 风险和回退

失败退原包。只撤本次改动，隔离复验上一版。

## 进度记录

- 2026-12-12 P0 放行。A 已提交 `5ee4aaa3`，B、C、D 并行中。

## 决策记录

- 2026-12-12 先定契约，最后切换。A 采用 `actspace-host/2`，保留 `HOST_METHODS`，由 `HOST_METHOD_SPECS` 生成。
  - `englishLearning.previewSpeech` 服务合成，客户端分块取回播放。V4 设置 29 项，服务 22、客户端 7。
  - 桥 226 项。同名 137、翻译 29、拆分 23、Electron 20、预加载 2、Host 事件 13、会话事件 2。
- 2026-12-12 决定 54、55。服务占目录时拒绝 `persist` 和 `resume`。统计和 Space 动态把续跑记成「叫醒」。
