# Space 统计标签与库改成交付清单

## 目标

Space 右栏新加「统计」标签，显示整个 Space 的花费、干活时长、消息往来、看板任务、工具和模型；「库」改成整个 Space 交付过的文件清单。规则见 [Space 统计](../../design-docs/多智能体协作/front-space-统计.md) 和 [Space 库](../../design-docs/多智能体协作/front-space-库.md)，本计划不复述。

## 范围

- 包含：两份设计文档里的全部内容，包括后端补的四处（统计库按 Space 查、每轮时长、看板完成时间、`spaces.stats`）和库的交付记录。
- 不包含：时间段筛选、趋势图；用户往库里放文件；把交付文件带进成员的结果通知；Electron 实机验收（另做）。

## 工作包

| 包 | 做什么 | 能改的目录 | 依赖 | 写法 | 执行者 | 验证 |
|---|---|---|---|---|---|---|
| A 后端与契约 | 统计：统计库加 Space 范围的用量查询（含这些会话派出的子会话）、每个会话的轮数 / 失败轮数 / 干活时长、看板任务第一次完成时间、消息记录按方向计数、`spaces.stats(spaceId)` IPC。库：交付记录文件、增量写入、老 Space 补一次、读库合并加存在检查、按记录校验的 Finder 显示、新建 Space 不再建 `library/`、删除预览去掉库文件数。共享契约、preload、guards、renderer `api/` 包装和 mock 一起改，让 B 能直接接 | `packages/stats/stats-read-model`、`packages/space/space`、`packages/space/space-board`、`packages/util/shared`、`apps/desktop/src/main`、`apps/desktop/src/preload`、`apps/desktop/src/renderer/api`、`apps/desktop/src/renderer/mock` | 无 | 分工 | Opus | 改到的包 `pnpm --filter <包> test`；desktop typecheck；`pnpm check:hot-path-reads`、`pnpm check:scale-tests`（有新 SQL / IPC 时）；统计库 schema 若要变，按统计页规范的升版做法 |
| B 界面 | 「统计」标签（第五个固定标签、`ChartColumn`、按 demo 甲画）和「库」一行一个文件（demo 乙）；去掉删除确认框和归档与删除页的库文件数；把 `front-space-V1-界面规范.md` §10 的标签列表、§10.4 库、删除确认相关行改成链接到两份新文档 | `apps/desktop/src/renderer/components/space`、`apps/desktop/src/renderer/test`、`docs/design-docs/多智能体协作/front-space-V1-界面规范.md` | A 完成；进行中的「小字清理」三个提交已落地 | 分工 | Opus | desktop typecheck；desktop vitest 全量；`pnpm check:frontend-tokens`；`pnpm check:docs`；浏览器 mock 下截图看统计和库两个标签（浅色、深色） |

批次：A 先做；B 等 A 和小字清理都提交后再开始（都改右栏标签）。

## 风险

- 统计库同步会话时拿不到轮的开始、结束事件：A 先确认事件在统计库同步路径上可见；看不到就停下来回报，不要改成整份读会话日志。
- 老 Space 补交付记录要整份读会话日志：只在第一次启动做一次，加注释，`check:hot-path-reads` 要过。
- 有自己工作树的成员，交付文件的相对路径相对它的工作树，不是 Space 工作目录。

## 进度记录

- [ ] A 后端与契约
- [ ] B 界面
- [ ] 主会话跑全量检查、写 history、删本计划

## 决策记录

- 2026-12-06：统计选 demo 甲（按主题分块），干活时长和任务平均用时都要，后端补记录。
- 2026-12-06：库 = 交付清单，只收 `present`，一行一个文件，行尾写交付者和时间（demo 乙）。

## 执行模式

编排模式：主会话派活、跑验证、看报告。
