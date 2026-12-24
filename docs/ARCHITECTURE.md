# 架构总览

这份文档是 `actspace` 的架构入口，只保留顶层结构和依赖边界。设计专题的入口见[设计文档索引](design-docs/index.md)。架构、数据流、存储模型或模块边界变了，先改对应专题文档，再回这里确认导航还准确。

## 当前仓库结构

- `apps/desktop`：Electron 桌面端。主进程启动本机独立服务并转发请求，保留窗口、文件选择、资源监控等桌面能力，见[架构优化](design-docs/架构优化/README.md)。
- `apps/cli`：一次性 `run` 和独立服务 `host` 两个命令；桌面端也通过它启动本机服务，见 [Host 指南](design-docs/agent-plugin-runtime/agent-host-guide.md)。
- `apps/web`：浏览器 / PWA 客户端，经 WebSocket `/rpc` 同时连接多个 Host，见 [Web 客户端规范](design-docs/frontend/front-web-pwa客户端规范.md)。
- `apps/site`：Astro 静态官网、公开文档、博客和更新页，见[内容来源](../apps/site/CONTENT_SOURCES.md)。
- `apps/promo-video`：宣传片和《ActSpace 诞生记》的网页合成与渲染管线，见 [README](../apps/promo-video/README.md)。
- `packages/<能力>/<包>`：两级结构的领域包，目录名就是包名去掉 `@actspace/`。各能力目录的包表、依赖方向和新增插件步骤见[包地图](../packages/README.md)。
- `packages/core/runtime`：总装配点，通过唯一的 `bootProfileRuntime` 装配 Host 服务与 Harness 候选。内置插件只在它的 `src/plugin-catalog.ts` 登记一次，见[包地图](../packages/README.md#1-组织规则)。
- `packages/core/agent-service`：任务接纳、持久内容队列和单会话调度，见 [Task / Run 生命周期](design-docs/agent-plugin-runtime/agent-task-run-lifecycle.md)。
- `packages/host/agent-host`：独立服务的接入、认证、观察与文件传输；桌面、Web 和 PWA 经 `actspace-host/2` 访问它。
- `packages/harness-evolution/harness-control`：Harness 选择、Patch 准备、启用、恢复与回退，见[包说明](../packages/harness-evolution/harness-control/README.md)。
- `packages/session/`：存储契约、JSONL 实现和 Session 业务语义各一个包，见[存储规范](design-docs/agent-plugin-runtime/agent-spec-session-core-persistence-separation.md)。
- `packages/util/shared`：IPC 契约、会话 schema 和跨进程共享类型。桌面 IPC 契约在 `src/ipc/`，只允许 `apps/*`、`packages/client/*`、`packages/host/*` 引用，见 [util 包地图](../packages/util/README.md)。
- `browser-bridge`：Browser Use 的 Go CLI、Chrome 扩展和协议层，见 [Browser Use 入口](design-docs/browser/agent-browser-use-index.md)。
- `scripts/`：正式自动化入口；人工诊断脚本在 `scripts/diagnostics/`，可复建的验收环境在 `scripts/acceptance/`。
- `docs/`：仓库知识库，总导航见 [docs/README.md](README.md)。
- `artifacts/`：Git 忽略的可再生成制品（CLI 包、矩阵 JSON、图片、Rust 输出）。不使用根 `output/` 或 `target/`。
- `tmp/`：Git 忽略的临时工作和参考仓库，生产源码不能导入这里的文件。

## 包分层与依赖边界

- `apps/desktop`
  - 可以依赖 `packages/util/shared`。
  - 通过本机回环连接访问独立服务，Electron 主进程不装配 Runtime。
  - 生产依赖里没有 `@actspace/agent-host`：主进程核对数据目录由谁持有只用 `@actspace/host-lock`。`dependencies` 连同各包的依赖都会装进安装包，装哪些包由 `scripts/test/desktop-runtime.test.mjs` 里的名单钉住。
  - 生产依赖里有 `@actspace/engine-driver`：Host 协议不读写 Claude Code、Codex 的执行路径，主进程自己查当前路径、检查用户选的文件。驱动在第一次用到时才加载，启动时不加载。
  - renderer 不能直接访问文件系统。
  - 通过包名消费其他包（`@actspace/shared`、`@actspace/client` 的公开入口），不相对引用别的包的 `src/`，这样主进程的编译输出才稳定。
- `apps/cli`
  - 可以依赖 `packages/util/shared`，通过 managed loader 加载 `@actspace/runtime`。
  - 负责 argv/stdin、TTY、stdout/stderr 和退出码，不实现第二套 Agent 内核。
- `packages/core/runtime` 与领域包
  - 只通过公开 exports 暴露 ESM Runtime API。
  - `runtime` 负责 Host 装配、Harness 选择接线和 Projection；领域语义由各自的包提供。`headless` 和 `agent-host` 消费同一个应用接口；存储布局不泄漏进 Session 业务。
- `packages/util/shared`
  - 只放跨进程共享的契约和类型，不依赖 `desktop`。
- `apps/web`
  - 只依赖 `packages/util/shared` 与 `@actspace/client`（`host`、`sessions`、`live` 子入口），通过 Host 协议访问 `packages/host/agent-host`，不加载 Runtime、不访问文件系统。
  - 不依赖 `apps/desktop` 源码；两端共用的实时流折叠逻辑在 `@actspace/client/live`。
  - 构建产物是静态文件，由 Host 静态托管（`webRoot`）或 Vite 开发服务器提供。
- `apps/site`
  - 独立消费公开 Markdown 与脱敏后的静态资产；构建时读 `docs/releases/feature-release-notes.md` 与 `docs/roadmap.md`。
  - 不依赖桌面端运行时、用户数据、密钥或 Electron 构建产物。
- `apps/promo-video`
  - 自成一体：合成和渲染不读取、不导入仓库里其他目录的文件，不依赖任何 `@actspace/*` 包、Runtime 或用户数据。唯一往外看的是手动运行的[统计脚本](../apps/promo-video/scripts/origin-stats.mjs)，它读 git 历史和 `docs/histories/`。
  - 成片和配乐不入库；配乐的授权和署名要求见它的 README。
- `browser-bridge`
  - 独立 Go 模块，不参与 pnpm workspace，不依赖 TS 编译产物。
  - 通过 Host capability 与 Tool Runtime 通信。

默认依赖方向：

```txt
desktop / web -> Host protocol -> agent-host (CLI host) -> agent-service
CLI run -> headless -> agent-service
agent-service -> domain packages -> shared
runtime --(Host capability)--> browser-bridge
```

## 当前已确认的实现方向

- Session JSONL 与附件保存会话事实，内存维护运行状态；会话查询用可重建的 SQLite 索引加速。跨服务调用库也用 SQLite，但其中的调用状态不能从会话日志恢复。文件落在提供服务的主机上，见[数据存储结构与职责](design-docs/core-data-storage-design.md)。
- 客户端可以暂存新输入的 Key 并提交给服务。设置读取接口只返回配置状态，不能回读已存的 Key，见[安全约束](SECURITY.md)。
- 构建有先后顺序：`shared`、领域包、`runtime` 先有可消费的产物，再启动 Electron main / preload 的 watch 与 renderer。构建桌面应用时还要准备 CLI、Runtime 和领域包的产物，供独立服务使用。
- 请求前怎样把各个来源组织成上下文，见[上下文引擎规范](design-docs/上下文管理引擎设计/agent-context-engine.md)。

## 维护规则

- `ARCHITECTURE.md` 只做顶层导航，不堆实现清单。架构变化让这里或专题文档过期时，在同一轮任务里改掉。
