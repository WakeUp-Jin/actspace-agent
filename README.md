<p align="center">
  <img src="docs/assets/readme/actspace-agent-wordmark.png" alt="ActSpace" width="640">
</p>

<p align="center">
  <b>会自我进化的 Agent 运行空间</b><br>
  唯变所适。每一个问题，都有它的空间。
</p>

<p align="center">
  <a href="https://www.actspace.top/">官网</a> ·
  <a href="#开始使用">开始使用</a> ·
  <a href="#变化会很快">变化会很快</a> ·
  <a href="#还没有答案的问题">还没有答案的问题</a> ·
  <a href="docs/design-docs/index.md">设计文档</a> ·
  <a href="#许可证">Apache-2.0</a>
</p>

<p align="center">
  <img src="docs/assets/readme/home.png" alt="ActSpace 主界面" width="920">
</p>

## 什么是 ActSpace

**Act + Space = 运行空间**，也就是开发者说的 Harness：模型之外、承载模型运行的那一层。

ActSpace 是一个本地优先的 Agent 工作台，从 Coding Agent 做起。工具、上下文和行为方式都是插件，每一部分都可以换，所以同一个 Agent 用在不同的问题上，可以长成不同的样子。

现在在做三件事：

| 方向 | 做什么 | 状态 |
|---|---|---|
| 上下文管理引擎 | 每次发给模型的内容由插件组装，随对话渐进披露和压缩。上下文面板、执行轨迹、用量和费用都能直接看。 | 已上线 |
| Harness 自进化 | Agent 在插件仓库里开分支，增删改自己的工具和提示词。修改先检查和评估，你批准后才上线，改坏了会回退。 | 进行中 |
| Actor 与 Space | Agent 在场景里长成专门的 Actor。遇到大问题，Space 把它们聚到一起，你只和协调 Agent 说。成员可以在本机、在服务器上，也可以是 Claude Code 和 Codex。 | 进行中 |

桌面端（macOS、Windows、Linux）和浏览器 / PWA 客户端连的是同一套独立服务，这个服务也能装到 Linux 服务器上；另有一次性运行的命令行。数据留在本机的 `~/.actspace/`，模型请求发往你自己配置的服务商。具体功能见[官网文档](https://www.actspace.top/docs/)、[更新日志](docs/releases/feature-release-notes.md)和[开发计划](docs/roadmap.md)。

## 变化会很快

ActSpace 目前是我一个人在开发，也一直在探索中：我想摸索出能代表未来的 Harness 形态。所以它迭代很快，可能出现破坏性的变化。

读 Codex 诞生的那篇文章时，我记住了一件事：一种做法即使已经成了大家公认的样子，只要它不是未来 Harness 最好的形态，就值得打碎重来。ActSpace 也会这样做。

为了不影响正在用的人，每次大变化之前，我会先在变化前的提交上打好 [tag](https://github.com/WakeUp-Jin/actspace-agent/tags)。如果你不喜欢新的形态，可以从那个 tag fork 出去，按自己的想法接着迭代，亲手打造属于你的 Harness 核心。

## 开始使用

**下载。** 在 [Releases](https://github.com/WakeUp-Jin/actspace-agent/releases) 选对应系统的包：Windows x64 便携 ZIP、macOS DMG（Apple 芯片和 Intel）、Linux x64 tar.gz。Windows 包未签名，macOS 包是临时签名、未公证，首次打开时系统可能提示；下载后用 `SHA256SUMS` 核对。各系统的启动方法写在每个 Release 的说明里。打开后在「设置 › 模型」添加一个连接，就可以开始对话。

**从源码运行。** 需要 Node.js 22 和仓库锁定的 pnpm：

```sh
git clone https://github.com/WakeUp-Jin/actspace-agent.git
cd actspace-agent
pnpm install
pnpm dev:log
```

<details>
<summary>Windows 便携版：解压、更新和备份</summary>

核对 SHA-256 后，把 ZIP 完整解压到可写的新目录，运行 `ActSpace.exe`。更新前退出应用并备份主目录和桌面配置，默认分别为 `%USERPROFILE%\.actspace` 和 `%APPDATA%\ActSpace`，项目文件需要另行备份。新版本也解压到新目录，确认会话和设置正常后再处理旧目录。普通对话无需安装 Node.js 或 Git，工作树与提交等功能需要本机 Git。自进化插件试合需要 Git for Windows 2.38 或更高版本。

如果看到「数据目录正在使用中」，请等原来的 ActSpace 完全退出后点「重试」。点「退出」只会关掉这次启动的窗口。

</details>

<details>
<summary>源码开发：停止、凭据和自进化评估</summary>

Windows 下的仓库检查与打包脚本使用 Git for Windows 提供的 Bash，本页的命令可直接在 PowerShell 中执行。打包准备工作见[构建与发布](docs/CICD.md)。

开发版要在「设置 → 自进化」里安装 Harbor，先跑一次 `pnpm evaluation:fetch-uv`，把钉版本的 uv 放到 `dist/evaluation/uv/`；发布包自带 uv，不用这一步。

结束开发时可直接关闭开发窗口，或在启动终端按 Ctrl+C。Windows 上还可以在同一份源码目录的另一个终端执行 `pnpm dev:stop`，通知运行中的 `pnpm dev` 和 `pnpm dev:log` 退出。请等原终端返回后再启动。已独立运行的便携版和其他项目不受影响。

Desktop 的模型、搜索和图片服务凭据在应用内“设置”页面配置，保存在主目录的 `secrets.json`，请勿分享。主目录默认是 `~/.actspace/`，可用 `ACTSPACE_HOME` 修改；`pnpm dev` 默认用单独的 `~/.actspace-dev/`，第一次从正式主目录复制设置和密钥。Desktop 不读取仓库 `.env` 中的 provider key。目录规则见[目录布局设计](docs/design-docs/core-directory-layout.md)。

</details>

<details>
<summary>命令行、检查与打包</summary>

CLI 通过当前 shell 的显式环境变量读取 provider 配置。先在本机安全地设置 `DEEPSEEK_API_KEY`，再运行：

```sh
pnpm --filter @actspace/agent-cli... build
env LLM_PROVIDER=deepseek node apps/cli/dist/cli.js run --input "hello"
```

无真实 provider 时可使用 CLI `--mock` 验证 Runtime、Session 和输出契约。完整参数以 `node apps/cli/dist/cli.js --help` 为准。

常用验证，以及打包当前平台的桌面应用：

```sh
pnpm check:docs
pnpm check:repo
pnpm typecheck
pnpm test
pnpm build
pnpm package:desktop
```

</details>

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

## 还没有答案的问题

ActSpace 有一部分是我对 Agent 应用的一份调查实践报告：遇到了什么问题，我怎么想，怎么解决的，还剩下什么解决不了。已经想清楚的部分写在 [`docs/learnings/`](docs/learnings/README.md)（两百多篇）和[博客](https://www.actspace.top/blog/)里。下面是做到现在仍然没有好答案的问题，留给同样在做大模型应用的人当作研究方向。

- **怎么证明一次修改让 Harness 变好了。** 现在用 Harbor 在容器里跑题，对比新旧两个版本。难在题从哪来：怎样为每个 Agent 建一套能代表它场景的题，还没有答案。而且贵，实测一次带公开题的评估跑了 26 个试次，约 8800 万 token。（[评估框架](docs/design-docs/自进化的方案设计/评估-V2-框架.md)）
- **怎么从真实使用里发现问题。** Harness 工程师定时读一个 Agent 的历史会话、指标和改进历史，自己判断什么算问题。机制都在，但还没有一次改进是从真实会话一路走到上线的。（[发现问题](docs/design-docs/自进化的方案设计/V4-03-自我改进-发现问题.md)）
- **自我改进怎样变成递归。** 最终目标是递归自我改进，但「递归」具体指什么、靠什么形成，我现在说不清。目前唯一的想法是给工程师一个经验库：以前改过什么，为什么改，改完有没有用。（[自我改进总纲](docs/design-docs/自进化的方案设计/V4-01-自我改进-总纲.md)）
- **内核可以小到什么程度。** 装到服务器上的是一份很小的默认插件组合（种子），之后靠自进化自己长。哪些该预先给好，哪些该留给模型自己长出来，没有定论。[FreeHand](https://github.com/microsoft/FreeHand) 给了一个极端的答案：一个 `bash` 工具，加大约 200 词的运行说明。（[种子 Agent 与「手」](docs/design-docs/agent-plugin-runtime/agent-core-seed-and-hand.md)）
- **多个 Agent 一起干活时，靠什么约束协调。** 协调 Agent「多派活、少自己干」只写在提示词里，模型经常自己动手；两个 Agent 可能互相发消息停不下来；看板上的状态靠 Agent 自己改，会和实际不一致。（[后续需要留意的事情](docs/design-docs/多智能体协作/agent-space-后续需要留意的事情.md) L7、L12、L24）
- **长时间工作的 Agent 怎么记住事情。** 工作记录太长就压缩，压缩会丢细节。Space 和协调 Agent 没有记忆，只有一条会被压缩的工作记录；记忆模块还在计划里。（[后续需要留意的事情](docs/design-docs/多智能体协作/agent-space-后续需要留意的事情.md) L19、L20，[上下文压缩](docs/design-docs/上下文管理引擎设计/agent-context-compaction.md)）
- **外部内容里藏着指令怎么办。** 飞书、邮件、GitHub 来的消息会进入 Agent 的上下文。现在有三道防线：过滤、标明来自外部、审批不放松。这是防线，不是保证。（[后续需要留意的事情](docs/design-docs/多智能体协作/agent-space-后续需要留意的事情.md) L13，[订阅](docs/design-docs/多智能体协作/agent-space-V1-06-订阅.md)）

如果你也在研究其中某个问题，欢迎到 [Issues](https://github.com/WakeUp-Jin/actspace-agent/issues) 或 [Discussions](https://github.com/WakeUp-Jin/actspace-agent/discussions) 交流。

## 架构

```text
desktop / web -> Host protocol -> agent-host -> agent-service
CLI run -> headless -> agent-service
agent-service -> domain packages -> shared
runtime --(Host capability)--> browser-bridge
```

仓库是 `pnpm workspace` 单仓：`apps/` 放桌面端、命令行、Web / PWA 和官网，`packages/<能力>/<包>` 是由 Cordis 管理生命周期的插件包，`browser-bridge/` 是独立的 Go 与 Chrome 扩展。

- [架构总览](docs/ARCHITECTURE.md)
- [packages 地图](packages/README.md)
- [设计文档索引](docs/design-docs/index.md)
- [Agent Host 配置与连接](docs/design-docs/agent-plugin-runtime/agent-host-guide.md)
- [文档导航](docs/README.md)
- [贡献指南](CONTRIBUTING.md)

## 一些闲谈

<p align="center">
  <img src="docs/assets/readme/space-people.png" alt="ActSpace" width="100%">
</p>

我很喜欢市面上的很多 Agent 产品，也希望拥有一个能按自己的想法持续构建的运行空间：让模型获得清晰的上下文、可靠的工具和可验证的执行边界。

无论应用如何变化，ActSpace 都会尽量保持**简约干净、上下文可控、成本可控**。

<hr/>

<p align="center">「不诱于誉，不恐于诽，率道而行，端然正己。」</p>

## 致谢

- [上下文工程与运行空间实践指南](https://github.com/WakeUp-Jin/Practical-Guide-to-Context-Engineering)
- [agent-harness-dev](https://github.com/WakeUp-Jin/agent-harness-dev)
- [code-develop-harness-init](https://github.com/WakeUp-Jin/code-develop-harness-init)
- [Linux.Do 社区](https://linux.do/latest)

## 许可证

ActSpace 采用 [Apache License 2.0](LICENSE) 授权。允许商用、修改和分发，但分发时需要保留许可证、版权声明和 [NOTICE](NOTICE) 中的归属声明。
