# Product

<!-- impeccable:product-schema 1 -->

这份文件只记产品事实，给设计官网时当依据用；颜色、字体、版式这些视觉决定在 `DESIGN.md`。
事实出处：`docs/releases/feature-release-notes.md`、`apps/site/src/content/docs/`、`apps/site/src/lib/home-features.ts`，以及 2026-12 首页 V7 里用户确认过的定义、一句话和用词。

## Platform

web

## Users

- 主要读者是中文开发者：已经在用 Claude Code、Codex、Cursor 这类 Coding Agent，知道「Harness」指模型之外的那一层（工具、提示词、上下文规则）。
- 他们来到官网时在判断一件事：这个开源 Agent 和我手上的有什么不同，值不值得装来试。
- 次要读者：想把 Agent 放到服务器上常驻、或者让几个 Agent 一起干活的人。

## Product Purpose

ActSpace 是一个开源的桌面 Agent 应用。Agent 在你的电脑上读代码、跑命令、改文件，交付可以审阅的结果；用久了，它会按你的项目改进自己的工具和提示词，改之前先评估，由你批准。

官网要让读者看完知道三件事：它是什么、和现在的 Agent 有什么不同、怎么开始用。成功的标志是读者下载桌面应用或者打开「快速开始」。

## Positioning

一句话：**自我改进的 Harness**（用户定，2026-12-20）。

别的产品不能照抄的机制：工具、提示词和上下文规则全部是插件，Agent 可以改它们。「Harness 工程师」默认每天 03:00 读历史会话和指标，找反复出问题的地方，在插件仓库里开分支修改；现在的版本和改后的版本做同一组题，变差的退回重改；原因、依据、评估和 diff 摆在一页里，用户批准才合进主线，加载失败自动回到上一个版本。

## Operating Context

- 桌面应用（Electron），macOS、Windows、Linux；会话和设置留在本机的 `~/.actspace/`。
- 模型由用户自己接。
- Linux 服务器上可以装成系统服务常驻：配了模型是 Agent，没配是只借工具的「手」。
- 手机网页端：粘贴连接码配对，看会话、批审批。
- 读者对比的对象：Claude Code、Codex、Cursor 等。

## Capabilities and Constraints

已上线的能力（都有文档和真实界面截图）：

- 基础：读取与检索、编辑与 Review、Bash、审批策略、Skills、子 Agent、模型与推理、Browser Use。
- Harness 自进化：发现 → 修改 → 评估 → 你决定。
- Agent 名册：每个 Agent 有名字、模型和配置；Claude Code、Codex 和服务器上的 Agent 也能进名册。
- Space：几个 Agent 进同一个 Space，协调 Agent 拆任务、派活、盯到做完；飞书、GitHub PR、邮件、定时、Webhook 的事件可以送进 Space。
- 上下文面板、执行轨迹、审批。

用词：用 Agent、Agent 名册、协调 Agent、成员、Space、底座、手；不用 Actor、工作 Agent。功能名「Harness 自进化」不改。

限制：官网是 Astro 静态站，部署在子路径下；只有中文；产品界面截图用示例数据，要标「产品界面 · 示例数据」。

没有定的事：手机网页端还没有使用文档和截图。

## Brand Commitments

- 名字 ActSpace，Logo 是 `src/assets/brand/actspace-mark.png`（紫色的小行星形象）。
- 「唯变所适」出自《易·系辞》，是名字的来由：Act 是运行，Space 是承载运行的那一层空间。
- 开源，Apache-2.0。
- 语气：直说，不夸张；写给开发者看，功能和限制都照实写。

## Evidence on Hand

- 真实界面截图：`src/assets/screenshots/home/`（Agent 名册、Space、服务器与手、上下文面板、执行轨迹、审批）和 `src/assets/screenshots/docs/`（读写文件、Review、Skills、子 Agent、模型、用量），拍法见 `SCREENSHOTS.md`。
- 首屏的插件舞台和「Harness 自进化的流程」的四块界面是按真实界面画的演示，数据是示例。
- 更新日志和开发计划是真实的：`docs/releases/`、`docs/roadmap.md`。
- 没有、也不能编的东西：用户数量、客户名单、评测分数、用户评价、价格。

## Product Principles

1. 没有一个 Agent 能解决所有问题。
2. 应该是 Agent 适应你的项目。
3. 会改自己，不等于放任自己：每次修改有原因、有对比、有 diff，要你点头，也随时退得回去。
4. 经验要留得下来：它应该有名字，下次还能找到。
5. 看不见的东西没法信任。

## Accessibility & Inclusion

正文对比度不低于 4.5:1；键盘可达、焦点可见；尊重「减少动态效果」的系统设置；手机宽度下不横向溢出。
