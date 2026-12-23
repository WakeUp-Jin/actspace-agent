# 计划执行记录

本目录保存夜间执行的过程与摘要。交互模式把进度和决定记在计划中，只在确实要保存中间产物时使用这里的目录，见下文。收尾时机与遗留处理统一见[计划指南](../PLANS_GUIDE.md)。

## 目录结构

```
docs/exec-runs/
├── README.md
├── templates/
│   ├── execution-process.md      # 执行过程模板
│   └── execution-summary.md      # 执行摘要模板
└── <plan-slug>/                  # 每个计划一个子文件夹
    ├── execution-process.md
    └── execution-summary.md
```

子目录名取计划的 `<plan-slug>`。例如 `docs/exec-plans/active/add-auth-module.md` 和 `docs/exec-plans/active/add-auth-module/README.md` 是同一名称的两种可选入口，对应的执行记录目录都是 `docs/exec-runs/add-auth-module/`。不要同时建立两个同名入口。

交互模式如要入库重构统计，`pnpm refactor:stats` 会在同名目录生成 `refactor-stats-before.md` 或 `refactor-stats-after.md`。脚本要求 `--plan` 以小写字母或数字开头，只含小写字母、数字和连字符。无需为此填写夜间模板，已有交互记录随计划一起收尾。

[文档检查](../../scripts/check-docs.sh)会检查含 Markdown 的记录目录有没有同名计划文件或目录（模板目录除外），并核对计划索引。目录计划仍需自己确认总览 README 存在，入口可读，下一步明确。

## 两份文档的用途

### 执行过程（execution-process.md）

Agent 在执行计划的过程中持续更新的时间线记录。包含关键步骤、关键决定、遇到的问题和应对方式，以及所有本来需要审批的操作。

**什么时候写**：执行开始时创建，每完成一个关键步骤就更新一次，执行结束后收尾。

**写给谁看**：人回来之后复盘用。让人快速了解 Agent 的执行链路——做了什么、为什么这么做、跳过了什么。

### 执行摘要（execution-summary.md）

Agent 在执行完成后填写的验收文档。最核心的部分是**人工验证指引**——告诉人接下来要验证什么、怎么验证，要具体到可以直接按步骤做。

**什么时候写**：执行结束后填写。如果执行中途失败，也要填写（标注失败原因和恢复建议）。

**写给谁看**：接手验收的人。目标是让人打开这份文档就知道该做什么，不需要翻执行过程或聊天记录。

夜间模式的启动方式和 nono 沙箱配置，参见 [夜间模式配置](../nono-profiles/README.md)。

## Agent 使用流程

1. 夜间执行开始时，从[执行过程模板](templates/execution-process.md)和[执行摘要模板](templates/execution-summary.md)复制两份文件，填入实际计划入口。
2. 每完成一个关键步骤，更新 `execution-process.md`。
3. 结束时补全 `execution-summary.md`，写清人工验证步骤。失败时写明原因、已经完成的部分和恢复建议。
4. 保留计划和记录，等人看过摘要。仍需继续时更新下一步。满足收尾条件时按[计划指南](../PLANS_GUIDE.md)处理遗留并删除相关文件。

## 截图与图片留存

`docs/exec-runs/` 下的 PNG、JPG/JPEG、WebP、GIF、SVG、AVIF 图片及 MOV、MP4、WebM、M4V 录像是本地过程产物，由根 `.gitignore` 忽略，不随执行记录提交。截图和录像可以存放在各计划的 `screenshots/` 等本地子目录；验收点、操作步骤、结果、环境与未覆盖范围仍须写入受版本管理的 Markdown。

文档里提到本地截图时，写成纯文本路径并注明“原图未入库”，不要写成 Markdown 图片或链接——新克隆和 CI 里没有这些文件。需要长期共享的关键图片另存到团队可访问的附件或制品存储，并在验收记录里保留稳定链接、对应版本及说明。
