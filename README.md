<p align="center">
  <img src="docs/assets/readme/actspace-agent-wordmark.png" alt="Actspace" width="640">
</p>

<p align="center">
  模型的运行空间——从 Coding Agent 开始
</p>

<p align="center">
  <a href="#开始使用">开始使用</a> ·
  <a href="#当前架构">当前架构</a> ·
  <a href="docs/design-docs/index.md">设计文档</a> ·
  <a href="#许可证">Apache-2.0</a>
</p>

<p align="center">
  <img src="docs/assets/readme/home.png" alt="Actspace 主界面" width="920">
</p>

## 什么是 Actspace

**Act + Space = 运行空间。**

Actspace 是一个本地优先的 Agent 桌面应用，也是一套可观察、可扩展的 Agent Harness。当前 v2 从 Coding Agent 场景出发，通过 Session Journal、Prompt / Context assembly、Tool Runtime、LLM adapter 和 Agent Loop 让模型在明确的 Host 能力边界内执行任务。

## 当前设计原则

- **简约干净**：优先采用小而明确的抽象，不建立第二套 Agent engine。
- **上下文可观察**：每次真实模型请求的 request snapshot、usage、工具调用和 Agent Run 层级都由 Session Journal 派生。
- **成本可控**：统一记录输入、输出、缓存和费用数据，并支持 DeepSeek、Kimi、OpenRouter 等模型来源。
- **本地优先**：全部产品数据在主目录 `~/.actspace/`（`ACTSPACE_HOME` 可改），持久会话写入 `sessions/<sessionId>/journal.jsonl`；桌面端目录只放桌面外壳自己的状态。新布局不读旧位置、没有迁移代码，规则见 [目录布局设计](docs/design-docs/core-directory-layout.md)。
- **真实插件包**：Session、LLM、Prompt、Context、Tools 和 Agent Loop 是独立 workspace package，并由 Cordis 管理插件生命周期。

## 当前能力

- Desktop 与 CLI 分别使用 `desktop` / `headless` Profile Bundle，共享任务服务与可替换 Harness；本机 Desktop 内嵌运行，远端由独立 Agent Host 持有任务生命周期。
- Desktop 通过 WSS 或 SSH 隧道连接自管 Host，统一展示本地/远端会话，支持远端审批、取消、附件上传与结果访问。
- 持久 Session Journal、恢复、Fork、Compaction、Inbox、Todo 与一次性 Agent / Explore Subagent。
- DeepSeek、Kimi、OpenRouter 模型配置，以及 provider 级代理和 usage 统计。
- 文件读写、Grep / Glob、命令执行（Windows 使用 PowerShell，macOS 和 Linux 使用 Bash）、Web、图片分析和图片生成等工具能力。
- 工具参数校验、策略、审批、执行、结果与 Session-owned artifact。
- 固定 Desktop renderer，通过 Runtime Projection 展示消息、工具、Context、Usage、Trajectory 和诊断数据。
- Browser Bridge 保留为顶层 Host capability；真实 Chrome 链路仍属于独立发布验收门禁。操控浏览器与英语学习默认不加载，在 扩展 › 插件 中开启后重启生效。

Team、Room、Kairos、Lab 和 fs-watch 不属于当前 v2 已交付能力。未来能力以 [`docs/roadmap.md`](docs/roadmap.md) 和对应 execution plan 为准。

## 开始使用

拿到 Windows x64 便携 ZIP 后，先核对分发者提供的 SHA-256。完整解压到可写的新目录，运行 `ActSpace.exe`，在「设置」的「模型」中添加连接。更新前退出应用并备份主目录和桌面配置，默认分别为 `%USERPROFILE%\.actspace` 和 `%APPDATA%\ActSpace`，项目文件需要另行备份。新版本也解压到新目录，确认会话和设置正常后再处理旧目录。普通对话无需安装 Node.js 或 Git，工作树与提交等功能需要本机 Git。自进化插件试合需要 Git for Windows 2.38 或更高版本。

如果看到「数据目录正在使用中」，请等原来的 ActSpace 完全退出后点「重试」。点「退出」只会关掉这次启动的窗口。

从源码开发时请使用 Node.js 22（22.22.2 及以上，跑测试用的 jsdom 要求）和仓库锁定的 pnpm。Windows 下的仓库检查与打包脚本使用 Git for Windows 提供的 Bash，可直接在 PowerShell 中执行以下命令。打包准备工作见[构建与发布](docs/CICD.md)。

```sh
git clone https://github.com/WakeUp-Jin/actspace-agent.git
cd actspace-agent
pnpm install
pnpm dev:log
```

开发版要在「设置 → 自进化」里安装 Harbor，先跑一次 `pnpm evaluation:fetch-uv`，把钉版本的 uv 放到 `dist/evaluation/uv/`；发布包自带 uv，不用这一步。

结束开发时可直接关闭开发窗口，或在启动终端按 Ctrl+C。Windows 上还可以在同一份源码目录的另一个终端执行 `pnpm dev:stop`，通知运行中的 `pnpm dev` 和 `pnpm dev:log` 退出。请等原终端返回后再启动。已独立运行的便携版和其他项目不受影响。

Desktop 的模型、搜索和图片服务凭据在应用内“设置”页面配置，保存在主目录的 `secrets.json`，请勿分享。`pnpm dev` 默认用单独的 `~/.actspace-dev/`，第一次从正式主目录复制客户端偏好和工作区列表，不复制密钥，模型凭据要在开发版里重新配置。Desktop 不读取仓库 `.env` 中的 provider key。

CLI 通过当前 shell 的显式环境变量读取 provider 配置。先在本机安全地设置 `DEEPSEEK_API_KEY`，再运行：

```sh
env LLM_PROVIDER=deepseek node apps/cli/dist/cli.js run --input "hello"
```

运行 CLI 前先执行 `pnpm --filter @actspace/agent-cli... build`。无真实 provider 时可使用 CLI `--mock` 验证 Runtime、Session 和输出契约。完整参数以 `node apps/cli/dist/cli.js --help` 为准。

常用验证：

```sh
pnpm check:docs
pnpm check:repo
pnpm typecheck
pnpm test
pnpm build
```

`pnpm test` 跑全量，只打印汇总和失败摘录。开发中用 `pnpm test:changed` 只跑改动影响到的范围，或 `pnpm test <包名|测试文件>` 只跑点名的。

打包当前平台的桌面应用：

```sh
pnpm package:desktop
```

## 截图

<table>
  <tr>
    <td align="center"><img src="docs/assets/readme/tool-permission2.png" width="100%" alt="工具执行流"><br><sub>工具执行与审批</sub></td>
    <td align="center"><img src="docs/assets/readme/usage2.png" width="100%" alt="Usage 统计"><br><sub>Usage 与缓存统计</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/assets/readme/context-controle.png" width="100%" alt="上下文可视化"><br><sub>Context 请求快照投影</sub></td>
    <td align="center"><img src="docs/assets/readme/review3.png" width="100%" alt="Review"><br><sub>Review</sub></td>
  </tr>
</table>

## 当前架构

```text
Desktop 本机 / CLI -> App Service -> Agent Service -> Run（固定 Harness）
Desktop 远端 -> Client -> WSS / SSH -> Agent Host -> App Service
Agent Service -> Session -> Storage port -> JSONL
Host capability -> browser-bridge
```

仓库采用 `pnpm workspace` 多包结构：

- `apps/desktop`：Electron main、preload 和固定 renderer。
- `apps/cli`：managed ESM CLI Host。
- `apps/site`：Astro 官网和公开内容。
- `packages/core/runtime`：唯一 `bootProfileRuntime` 装配、Projection 与有序 shutdown；领域行为留在各自插件。
- `packages/host/agent-host` / `client` / `agent-service`：进程与认证接入、客户端连接、内容队列与统一任务调度。
- `packages/harness-evolution/harness-control`：组合准备、授权、启用与恢复；Run 固定当前组合，后续 Run 可采用新组合。
- `packages/session/session-storage` / `session-persistence-jsonl` / `session-persistence`：存储中性契约、文件实现与 Session 业务语义，保留未来数据库接入边界。
- `packages/<能力>/<包>`（`core`、`session`、`llm`、`context`、`fs`、`shell`、`web`、`image`、`todo`、`background-tasks`、`subagent`、`sandbox`、`approval`、`skill` 等能力目录，目录名即包名去掉 `@actspace/`）：领域 package 与真实 Plugin Entry；`packages/context/context-engine` 是上下文管理引擎，其余 `context-*` 是按类型拆分的 Context 插件包。完整的能力目录、包表和依赖方向见 [packages/README.md](packages/README.md)。
- `packages/util/shared`：跨进程和 Host-facing 公共契约。
- `browser-bridge`：独立 Go / Chrome Extension Host capability，不属于 pnpm workspace plugin 目录。

当前事实入口：

- [架构总览](docs/ARCHITECTURE.md)
- [Agent Host 配置与连接](docs/design-docs/agent-plugin-runtime/agent-host-guide.md)
- [Agent v2 设计入口](docs/design-docs/agent-plugin-runtime/README.md)
- [包结构与真实插件包规范](docs/design-docs/agent-plugin-runtime/agent-spec-package-layout-and-plugin-packaging.md)
- [Session 格式](docs/design-docs/agent-plugin-runtime/agent-spec-session-format-v1.md)
- [Tool Runtime ABI](docs/design-docs/agent-plugin-runtime/agent-spec-tool-runtime-abi.md)
- [存储与可观测性边界](docs/design-docs/core-storage-and-observability.md)
- [文档导航](docs/README.md)

## 一些闲谈

<p align="center">
  <img src="docs/assets/readme/space-people.png" alt="Actspace" width="100%">
</p>

我很喜欢市面上的很多 Agent 产品，也希望拥有一个能按自己的想法持续构建的运行空间：让模型获得清晰的上下文、可靠的工具和可验证的执行边界。

无论应用如何变化，Actspace 都会尽量保持**简约干净、上下文可控、成本可控**。

<hr/>

<p align="center">「不诱于誉，不恐于诽，率道而行，端然正己。」</p>

## 致谢

- [上下文工程与运行空间实践指南](https://github.com/WakeUp-Jin/Practical-Guide-to-Context-Engineering)
- [agent-harness-dev](https://github.com/WakeUp-Jin/agent-harness-dev)
- [code-develop-harness-init](https://github.com/WakeUp-Jin/code-develop-harness-init)
- [Linux.Do 社区](https://linux.do/latest)

## 许可证

Actspace 采用 [Apache License 2.0](LICENSE) 授权。允许商用、修改和分发，但分发时需要保留许可证、版权声明和 [NOTICE](NOTICE) 中的归属声明。
