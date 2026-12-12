# 多智能体协作

这个专题收拢 ActSpace「多个 Agent 一起解决一个问题」的设计：Space、Agent 名册、消息、共享看板、订阅，以及 Space 工作台的前端设计。概念层的来源是根层的 [ActSpace 产品概念思路（初稿）](../ActSpace产品概念思路初稿.md)。

## 文档

| 文档 | 内容 | 状态 |
| --- | --- | --- |
| [Space 概念决策](agent-space-概念决策.md) | 概念层已定和未定的事：两种形态（Session、Space）、术语（底座、Agent、协调 Agent、Worker Agent、工作记录）、六层逐条决策（Agent、Space、消息、共享看板、订阅、跨机器）和未定项 | 六层都聊过一遍。用词和下面几份不一致时以它为准 |
| [Space V1-01 总览](agent-space-V1-01-总览.md) | 第一版设计规范的入口：做和不做、整体结构、新增的包和存储、先后依赖、要用户确认的事（Q1–Q10） | 后端和界面已实现（[后端 history](../../histories/2026-12/20261205-0600-space-v1-backend.md)、[前端 history](../../histories/2026-12/20261204-2000-space-v1-frontend.md)）；Q1–Q10 已定（12-04） |
| [Space V1-02 Agent 与名册](agent-space-V1-02-Agent与名册.md) | Agent 存成什么、每个 Agent 自己的配置放哪、会话怎么归到 Agent 名下、自进化只改自己、局部和全局、Harness 工程师按 Agent | 后端和界面已实现 |
| [Space V1-03 Space 与协调 Agent](agent-space-V1-03-Space与协调Agent.md) | Space 的记录、Space 里的会话、协调 Agent 的组成、成员怎么进来、「留下」、归档和删除 | 后端和界面已实现 |
| [Space V1-04 消息](agent-space-V1-04-消息.md) | 用现有信箱送消息、保证每条都叫醒、做完一轮的自动通知、消息流水 | 后端和界面已实现 |
| [Space V1-05 共享看板](agent-space-V1-05-共享看板.md) | 任务和通知、谁能写、派活、通知怎么带给干活的 Agent、怎么存 | 后端和界面已实现 |
| [Space V1-06 订阅](agent-space-V1-06-订阅.md) | 订阅模块、来源接口、五种来源的接法（飞书、定时、GitHub 的 PR、邮件、通用 webhook）、回复、密钥 | 后端和界面已实现 |
| [Space V1-07 渠道](agent-space-V1-07-渠道.md) | 飞书、邮件、GitHub 挪到全局设置「渠道」：接入一次，选默认 Space，按群 / 按仓库指定；托管订阅、分流、接入页、迁移旧数据。改写 V1-06 第 4、9 节和界面规范第 11、16 节的部分做法 | 已实现（12-05）；视觉见 [channels-settings-demo.html](channels-settings-demo.html) |
| [外部引擎 Agent：Claude Code 与 Codex](agent-space-外部引擎Agent.md) | 把本机的 Claude Code、Codex 做成名册里两个固定的 Agent：接在「跑一轮」上、驱动怎么和两个 CLI 说话、过程怎么精简地写进工作记录、`actspace` 命令和本机入口、权限和审批、普通会话里的两个插件工具怎么换到同一套驱动 | 已实现（2026-12-07），等 Electron 实机验收；界面六项选定「甲」，规则在界面规范第 22 节；Windows 没验 |
| [external-engine-agent-demo.html](external-engine-agent-demo.html) | 外部引擎 Agent 界面的 demo：名册、不可用与设置、Space 里、单独聊、工作记录、插件页，每项甲、乙两种 | 六项都选「甲」，视觉以「甲」为准；已实现，demo 暂留着 |
| [服务器上的 Agent 进 Space](agent-space-服务器Agent.md) | 连上的服务器进名册；配了模型的当 Worker Agent，每个 Space 里可以关成手只给协调 Agent 用；远程运行器、反向通道、服务器上的 Space 工具、`send_file` | 概念和界面已定（2026-12-10），待写执行计划；界面规则在界面规范第 23 节 |
| [server-agent-space-demo.html](server-agent-space-demo.html) | 服务器 Agent 进 Space 的界面 demo：八处，每处甲、乙两种 | 第 8 项选「乙」，其余选「甲」（12-10）；视觉以选定的为准 |
| [Space V1 接口与界面清单](front-space-V1-接口与界面清单.md) | 给界面的接口和实时事件、成员状态、界面清单、旧设计 D1–D31 哪些还成立、要出 demo 才能定的事。不含视觉 | 已实现（Electron 实机验收见 history）；界面规则见界面规范 |
| [Space V1 界面规范](front-space-V1-界面规范.md) | 每个界面在哪、显示什么、能做什么、各种状态、文案、动画；成员状态；对 demo 的纠正；后端给界面的字段。视觉细节以终版 demo 为准 | 设计已确认（2026-12-04），已实现；第 22 节是外部引擎 Agent 的界面（12-07），第 23 节是服务器 Agent（12-10） |
| [Space 消息流收敛](front-space-消息流收敛.md) | 中栏消息流去重：派活和信合成一行、别人发来的话用输入行、成员标签开头一张「任务」卡、提醒和处理过的卡不画、看板任务展开去灰底；不用气泡 | 已实现（2026-12-05） |
| [space-stream-demo.html](space-stream-demo.html) | 消息流收敛的 demo：「现在」和「最终版」对比，左边整体、右边分点 | 视觉以「最终版」为准 |
| [Space 成员权限与审批托盘](front-space-成员权限与审批托盘.md) | 一个 Space 一个成员权限（默认「替我审批」，改了所有成员一起改，已有 Space 升级）；审批托盘一行截断，加红色「完全权限」只放开发来审批的成员 | 已实现（2026-12-05） |
| [Space 统计](front-space-统计.md) | 右栏「统计」标签：放什么、每个数的口径、后端要补的四处 | 已实现（2026-12-06） |
| [Space 库](front-space-库.md) | 库 = 整个 Space 交付过的文件清单：只收 `present`，一行一个文件，交付记录文件 | 已实现（2026-12-06） |
| [space-approval-tray-demo.html](space-approval-tray-demo.html) | 审批托盘 demo：「现在」、甲（选定）、乙（对照） | 视觉以「甲」为准 |
| [space-v1-demo-final.html](space-v1-demo-final.html) | Space V1 终版可交互 demo，数据全部 mock；直接用浏览器打开 | 视觉以它为准，规则以界面规范为准 |
| [后续需要留意的事情](agent-space-后续需要留意的事情.md) | 第一版为了先跑起来而接受的后果，和讨论时发现、现在不处理但要盯着的问题（L1–L24） | 随概念讨论一起记 |
| [Space 工作台设计](front-space-工作台设计.md) | 术语、决策（D1–D31）、布局、交互、状态与动效 | 术语、早期决策（D1–D31）的去留和布局骨架；已按 V1 更新，规则以界面规范为准 |
| [space-demo.html](space-demo.html) | 早期的可交互 demo（Actor 模型），数据全部 mock；直接用浏览器打开 | 已被终版 demo 取代，只作历史参考 |
| [assets/demo/](assets/demo/) | 头像素材：6 色 Space 头像、5 色小球，256px；桌面端 `apps/desktop/src/renderer/assets/space/` 由它缩放而来 | — |

## 和其他专题的关系

- [collaboration/](../collaboration/)：当前的子智能体运行时（默认等结果、可放后台、做完就结束、Fork、外部 Codex / Claude Code，`explore` 是 `agent` 的只读预设）与后台任务。子智能体不参与 Space。更早的 Member / Room / Team 产品稿已删除，由本专题取代。
- [frontend/](../frontend/)：桌面端通用的视觉、组件与工作台规范，本专题的实现遵守那里的规则。
