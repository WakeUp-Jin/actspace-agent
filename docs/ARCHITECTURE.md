# 架构总览

这份文档是 `actspace` 的架构入口，只保留顶层结构和依赖边界。设计专题的入口见 [设计文档索引](design-docs/index.md)。

如果架构、数据流、存储模型或模块边界发生变化，优先更新对应专题文档，再回到这里确认导航是否仍然准确。

## 当前仓库结构

- `apps/desktop`：Electron 主进程启动本机独立服务并转发请求，保留窗口、文件选择、资源监控等桌面能力。服务边界见[架构优化](design-docs/架构优化/README.md)。
- `apps/cli`：提供一次性 `run` 和独立服务 `host` 命令。桌面端也通过 CLI 启动本机服务。
- `packages/core/runtime`：Host-facing ESM runtime，通过唯一 `bootProfileRuntime` 装配 Host 服务与 Harness 候选，显式编排排空执行、关闭 Session 和释放插件树；`headless` 和 `agent-host` 分别提供一次性命令行运行和独立服务。
- `packages/<能力>/<包>`（两级结构，目录名即包名去掉 `@actspace/`，如 `packages/core/`、`packages/session/`、`packages/llm/`、`packages/context/`、`packages/fs/`、`packages/shell/`、`packages/subagent/`）：独立领域 workspace packages，每个可装载包拥有自己的 Plugin Entry 与生命周期测试；各能力目录的包表、依赖方向和新增插件步骤见[包地图](../packages/README.md)；Context 领域目录下的 engine、来源、披露和压缩策略分别独立装配。
- 插件清单：内置插件只在 `packages/core/runtime/src/plugin-catalog.ts` 的 `PLUGIN_CATALOG` 登记一次，每个插件的 manifest 带中文 `display`。Host 的 `TRUSTED_LOADER_ENTRIES` 与 `packages/core/runtime/cordis.yml`（由 `pnpm generate:plugin-loader` 生成，勿手改）、默认 Harness 的 `DEFAULT_HARNESS_ENTRIES` 与构建入口都从清单计算；`pnpm check:packages` 校验清单与仓库一致。
- `packages/english-learning/english-learning`：Desktop 内置英语辅助学习插件（默认不加载，在 扩展 › 插件 中开启），拥有单会话双语提示词与英文语音队列；服务解析凭据并传输音频，临时文件和系统播放由桌面主进程管理。详见[设计](design-docs/agent-plugin-runtime/agent-english-learning.md)。
- `packages/core/agent-service`：Host 共同任务服务，拥有持久内容队列、单会话调度与结构化 Run 工厂契约。详见[Task/Run 生命周期](design-docs/agent-plugin-runtime/agent-task-run-lifecycle.md)。
- `packages/host/agent-host`：独立 Node Host 接入、认证、观察与文件传输；bootstrap/lifecycle 拥有装配、维护和退出，CLI 注入 Runtime 端口；应用操作复用 AgentApplication，任务仍由 AgentService 调度。服务管理实例、设置、密钥和跨服务连接。桌面、Web 和 PWA 经 `actspace-host/2` 访问服务。当前验证边界见 [Host 指南](design-docs/agent-plugin-runtime/agent-host-guide.md)。
- `packages/harness-evolution/harness-control`：Host 级固定 Harness 选择服务，负责 Patch 准备、独立授权、持久启用、恢复与回退；执行者只能经它异步获取租约。详见[包说明](../packages/harness-evolution/harness-control/README.md)。
- `packages/session/session-storage`：存储中性 provider/handle 契约；`session-persistence-jsonl` 提供物理实现，`session-persistence` 负责 Session 业务语义。读写、列表、恢复、fork 与缓存均通过注入后端，详见[存储规范](design-docs/agent-plugin-runtime/agent-spec-session-core-persistence-separation.md)。
- `packages/util/shared`：IPC contracts、session schema、跨进程共享类型。桌面 IPC 契约集中在 `src/ipc/`，只允许 `apps/*`、`packages/client/*`、`packages/host/*` 引用，`pnpm check:packages` 把关；会话领域模型在 `src/session/`，前后端共用。目录划分见 [util 包地图](../packages/util/README.md)。
- `apps/web`：浏览器 / PWA 客户端（React + Vite），手机和电脑浏览器经 WebSocket `/rpc` [同时连接多个 Host](../apps/web/src/connection/hosts-store.ts)，按当前选中的服务操作，查看会话、审批与发送消息；可由 Host 的 `webRoot` 同源托管。设计见 [front-web-pwa客户端规范](design-docs/frontend/front-web-pwa客户端规范.md)。
- `apps/site`：Astro 静态官网、公开文档、博客与从 release 文档生成的更新页。
- `apps/promo-video`：产品宣传片（另有一个 32 秒的短版，横屏、竖屏各一个画幅）和《ActSpace 诞生记》。一个可按时刻定位的网页合成（Vite），由无头 Chrome 逐帧截图、ffmpeg 编码成 MP4；几部片子共用管线，用法见 [README](../apps/promo-video/README.md)。
- `browser-bridge`：Browser Use Go bridge CLI、Chrome Extension 和协议层；对应插件 `browser-tools` 默认不加载，在 扩展 › 插件 中开启。
- [`packages/computer-use`](../packages/computer-use/README.md) 提供默认关闭的[单窗口操控](design-docs/tool-system/agent-computer-use.md)。Desktop 引导设置系统权限，按应用审批，自动绑定后台窗口。手动选窗可明确选择前台。本机 Host 绑定目标与模式，macOS 原生进程确认模式后负责单窗截图、输入和光标。会话工具只通过端口操作，可提议应用，不能指定窗口号或切换投递模式。Journal 索引历史帧，Context 限制每次请求使用的截图数。
- `scripts/`：正式自动化入口；人工诊断脚本在 `scripts/diagnostics/`，可复建验收环境在 `scripts/acceptance/`。
- `docs/`：仓库知识库；规范、计划、验收证据、历史与参考资料按用途分区。
- `artifacts/`：Git 忽略的可再生成制品，包括 CLI 包、矩阵 JSON、图片与 Rust 输出；不再使用根 `output/` 或 `target/`。
- `tmp/`：Git 忽略的临时工作和参考仓库，禁止被生产源码导入；工具自身的 `dist/`、`node_modules/` 和 `logs/` 保留默认位置。

## 包分层与依赖边界

- `apps/desktop`
  - 可以依赖 `packages/util/shared`
  - 通过本机回环连接访问独立服务，Electron 主进程不装配 Runtime
  - 生产依赖里没有 `@actspace/agent-host`：主进程核对数据目录由谁持有只用 `@actspace/host-lock`。`dependencies` 连同各包的依赖都会装进安装包，装哪些包由 `scripts/test/desktop-runtime.test.mjs` 里的名单钉住
  - 生产依赖里有 `@actspace/engine-driver`：Host 协议不读写 Claude Code、Codex 的执行路径，主进程自己查当前路径、检查用户选的文件。驱动在第一次用到时才加载，启动时不加载
  - renderer 不能直接访问文件系统
- `apps/cli`
  - 可以依赖 `packages/util/shared`
  - 通过 managed loader 加载 `@actspace/runtime`
  - 负责 argv/stdin、TTY、stdout/stderr 和退出码，不实现第二套 Agent 内核
- `packages/core/runtime` 与领域 packages
  - 仅通过公开 exports 暴露 ESM Runtime API
  - `runtime` 负责 Host 装配、Harness 选择接线、Projection 与 `BootedRuntimeProfile`；领域语义由独立 package 提供。`agent-service` 持有任务接纳与调度，`headless` 和 `agent-host` 消费同一应用接口；存储布局不泄漏进 Session 业务
- `packages/util/shared`
  - 只放跨进程共享契约和类型
  - 不依赖 `desktop` 或旧版 Agent Core

- `apps/web`
  - 只依赖 `packages/util/shared` 与 `@actspace/client`（`host`、`sessions`、`live` 子入口），通过 Host 协议访问 `packages/host/agent-host`，不加载 Runtime、不访问文件系统
  - 不依赖 `apps/desktop` 源码；与 desktop 共用的实时流折叠逻辑在 `@actspace/client/live`，desktop 渲染层直接从它 import，不再保留本地 re-export 壳
  - 构建产物是静态文件，由 Host 静态托管（`webRoot`）或 Vite 开发服务器提供

- `apps/site`
  - 独立消费公开 Markdown 与脱敏后的静态资产
  - 构建时读取根目录 `docs/releases/feature-release-notes.md` 与 `docs/roadmap.md`，生成更新页和开发计划页
  - 不依赖桌面端运行时、用户数据、密钥或 Electron 构建产物

- `apps/promo-video`
  - 自成一体：品牌标志和几张 Agent 头像存在自己的 `assets/` 里，产品界面是按视频尺寸重画的示意；合成和渲染不读取、不 import 仓库里其他目录的任何文件。唯一往外看的是手动运行的 [统计脚本](../apps/promo-video/scripts/origin-stats.mjs)：它读 git 历史和 `docs/histories/`，给《诞生记》数出画面上的数字
  - 不依赖任何 `@actspace/*` 包、Runtime 或用户数据；渲染需要本机的 Chrome 与 ffmpeg；配乐用授权清楚、可商用的现成曲子（宣传片的是 CC0，不要求署名；《诞生记》的是 CC BY 4.0，片尾卡和发布简介里要署名），渲染时下载；成片和配乐不入库

- `browser-bridge`
  - 独立 Go 模块，不参与 pnpm workspace
  - 通过 Host capability 与 v2 Tool Runtime 通信
  - 不依赖 TS 编译产物

默认依赖方向应保持为：

```txt
desktop / web -> Host protocol -> agent-host (CLI host) -> agent-service
CLI run -> headless -> agent-service
agent-service -> domain packages -> shared
runtime --(Host capability)--> browser-bridge
```

为保证 Electron 主进程编译输出稳定，`desktop` 不应直接相对引用 sibling package 的 `src/`，而应通过包名消费：

- `@actspace/shared`
- `@actspace/client` 的公开入口

构建桌面应用时还要准备 CLI、Runtime 和领域包的产物，供独立服务使用。

## 当前已确认的实现方向

存储结构与读写路线见[数据存储结构与职责](design-docs/core-data-storage-design.md)。Session JSONL 与附件保存会话事实，内存维护运行状态。会话查询用可重建的 SQLite 索引加速。跨服务调用库也用 SQLite，但其中的调用状态不能从会话日志恢复。全局配置独立管理。

- 桌面端首版采用 `Electron + React + TypeScript + Vite`。
- 交互基础组件优先采用 `Radix UI` primitives，而不是直接依赖重样式组件库。
- Session 以 Header 和 Journal 保存运行事实，统计和会话索引等使用可重建的派生存储。文件落在提供服务的主机上，见[存储设计](design-docs/core-data-storage-design.md)。
- 工程骨架已落地为 `apps/{desktop,cli,site,web,promo-video} + packages/core/runtime + 多个领域 workspace packages + packages/util/shared` 的单仓结构。
- 独立服务按会话选择、实例选择、服务默认值的顺序选模型。本机新建普通会话的模型和思考强度取自「设置 › 模型 › 用途 › 会话默认」。
- 客户端可以暂存新输入的 Key 并提交给服务。设置读取接口只返回配置状态，不能回读已存的 Key。凭据绑定与日志限制见[安全约束](SECURITY.md)。
- 开发态启动需要先确保 `shared`、领域 packages、`runtime` 有可消费产物，再启动 Electron main/preload 的 watch 与 renderer。
- 选技术方案时先查[设计索引](design-docs/index.md)中的对应专题，包职责与依赖入口见[包地图](../packages/README.md)。

## 维护规则

- `ARCHITECTURE.md` 只做顶层导航，不继续堆实现清单。
- 长期设计原则优先放入 `docs/design-docs/`。
- 当前 v2 模块边界优先维护在 `docs/design-docs/agent-plugin-runtime/` 与各领域 package 的公共 exports/manifest 中。
- 存储、日志和可观测性边界优先维护在 `docs/design-docs/core-storage-and-observability.md`。
- 只要架构变化会让文档过期，就在同一轮任务里同步更新相关文档。

## Context 请求组织

`context.engine` 把各个来源（系统提示、运行环境、规则、Skill、对话、工具、后台任务、路径导航）组织成 `Context`，经 `toLlmInput` 转成 `LlmInput` 进入 LLM。压缩协调器与渐进式披露复用 Session Journal，补充和状态是纯插件事件，不改变 Surface。详细边界见[上下文引擎规范](design-docs/上下文管理引擎设计/agent-context-engine.md)。
