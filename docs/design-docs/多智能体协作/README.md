# 多智能体协作

按问题选择文档。角色和用词见[概念决策](agent-space-概念决策.md)，其他文档用词不一致时以它为准；存储与运行边界从[总览](agent-space-V1-01-总览.md)进入。界面操作见[界面规范](front-space-V1-界面规范.md)，桌面桥与事件见[接口清单](front-space-V1-接口与界面清单.md)。[初稿](../ActSpace产品概念思路初稿.md)只供追溯术语。

## 文档

| 文档 | 内容 |
| --- | --- |
| [Space 概念决策](agent-space-概念决策.md) | 两种形态（Session、Space）、术语、六层逐条决策（Agent、Space、消息、共享看板、订阅、跨机器）和未定项 |
| [Space V1-01 总览](agent-space-V1-01-总览.md) | 领域边界、包和存储、决策编号 |
| [Space V1-02 Agent 与名册](agent-space-V1-02-Agent与名册.md) | Agent 记录、每个 Agent 自己的配置、会话归属、自进化只改自己、局部和全局、Harness 工程师按 Agent |
| [Space V1-03 Space 与协调 Agent](agent-space-V1-03-Space与协调Agent.md) | Space 的记录和会话、协调 Agent 的组成、成员怎么进来、「留下」、归档和删除 |
| [Space V1-04 消息](agent-space-V1-04-消息.md) | 本地信箱与远程调用、群发恢复、唤醒与暂停、结果通知和消息流水 |
| [Space V1-05 共享看板](agent-space-V1-05-共享看板.md) | 任务树和通知、谁能写、计划和派活、读看板、通知怎么带给干活的 Agent |
| [Space 任务树](agent-space-任务树.md) | 看板任务为什么改成树，分三步：只派不领的树（已实现，现行规范在 V1-05）、子树负责人、认领（后两步是设计稿） |
| [Space V1-06 订阅](agent-space-V1-06-订阅.md) | 订阅模块、五种来源（飞书、定时、GitHub 的 PR、邮件、通用 webhook）、回复、密钥 |
| [Space V1-07 渠道](agent-space-V1-07-渠道.md) | 飞书、邮件、GitHub 在全局设置「渠道」接入一次，选默认 Space，按群 / 按仓库指定；托管订阅、分流、接入页 |
| [外部引擎 Agent：Claude Code 与 Codex](agent-space-外部引擎Agent.md) | 本机 Claude Code、Codex 作为名册里两个固定 Agent：驱动、工作记录、`actspace` 命令和本机入口、权限和审批。Windows 没实机验过 |
| [服务器上的 Agent 进 Space](agent-space-服务器Agent.md) | 初版决定与现行路由。现行规则在[成员和审批](../架构优化/服务边界-V2-04-Space成员和审批.md)、[借用工具](../架构优化/服务边界-V3-01-手.md) |
| [接口与界面清单](front-space-V1-接口与界面清单.md) | 桌面桥接口、实时事件与页面的对应关系 |
| [界面规范](front-space-V1-界面规范.md) | 侧栏、名册、成员页、协调页、设置、交互和反馈；界面的主入口 |
| [Space 消息流收敛](front-space-消息流收敛.md) | 中栏消息流怎么去重、哪些卡片不画 |
| [Space 成员权限与审批托盘](front-space-成员权限与审批托盘.md) | 在哪改权限、审批托盘的「完全权限」放开谁 |
| [Space 统计](front-space-统计.md) | 右栏「统计」标签的内容、口径和数据来源 |
| [Space 库](front-space-库.md) | 整个 Space 交付过的文件清单和交付记录文件 |
| [后续需要留意的事情](agent-space-后续需要留意的事情.md) | 风险、触发条件与继续观察的事项 |
| [assets/demo/](assets/demo/) | 头像素材；桌面端 `apps/desktop/src/renderer/assets/space/` 由它缩放而来 |

## 和其他专题的关系

- [collaboration/](../collaboration/)：子智能体运行时与后台任务。子智能体不参与 Space。
- [frontend/](../frontend/)：桌面端通用的视觉、组件与工作台规范，本专题的实现遵守那里的规则。
