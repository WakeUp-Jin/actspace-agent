# 执行计划

这个目录保存需要跨多轮推进、具有明确依赖的执行计划。`active/` 只反映当前仍可继续执行的工作；计划完成就删除，仓库里不保留已完成计划的归档。

## 目录

- `active/`：仍有明确下一步、责任边界和验证方式的计划。
- `templates/`：新计划模板。
- `tech-debt-tracker.md`：暂不立项、但需要持续跟踪的技术债。
- `perf-backlog.md`：性能与内存优化任务总表，实机采样发现的热点先登记在这里。

具体维护规则见 `docs/PLANS_GUIDE.md`。

## 当前进行中

| 计划 | 当前状态与下一步 |
|---|---|
| [Windows 正式支持与 v0.2.0](active/20261214-windows-v020/README.md) | 实现已合入 `main`（#158，2026-12-18），`v0.2.0-rc.1` 已公开为 Pre-release。下一步：用户读[执行摘要](../exec-runs/20261214-windows-v020/execution-summary.md)；候选版没问题后按[发布计划](active/20261214-windows-v020/release.md)第 3 节把版本改成 `0.2.0` 发正式版，再删除本计划和执行记录。 |
| [服务边界 P0 验证](active/20261212-service-boundary-p0-verify.md) | 已完成，2026-12-12 放行 V1，没过的项已随 V1 各包复验。和 V1–V3 一起删除。 |
| [服务边界 V1 服务独立](active/20261212-service-boundary-v1/README.md) | 实现已合入 `main`（#153，2026-12-13），五个包都通过独立复验，桌面主进程已切到独立服务。下一步：用户看过[执行记录](../exec-runs/20261212-service-boundary-v1/execution-process.md)后删除。 |
| [服务边界 V2 服务之间的往来](active/20261212-service-boundary-v2/README.md) | 实现已合入 `main`（#153）。下一步：用户确认计划「决策记录」「后续」里标着**待用户确认**的三条，之后删除。 |
| [服务边界 V3 手](active/20261212-service-boundary-v3.md) | 实现已合入 `main`（#153），六验通过。下一步：用户读[执行摘要](../exec-runs/20261212-service-boundary-v3/execution-summary.md)，确认计划里标着**待用户确认**的三条，之后删除。 |
| [App 装配层拆分](active/20261110-app-assembly-split.md) | 2026-11-10 立项，未开始。`App.tsx`（2026-12-19 为 1703 行）按 8 个职责拆成 `use-*` hook，App 只留装配（目标 ≤ 300 行），Context 字段与 `WorkbenchLayout` prop 不变。下一步：M1 侧边对话 + evict。 |
| [Composer 文件引用与回复批注](active/20260928-composer-mentions-annotations/README.md) | P0、PA、PA2 已实施；PA2 真实 Electron 主要流程通过，边界项见实机逐项记录；PB（编辑器内 `@` 文件引用）待实施。 |
| [前端基础组件](active/20260926-frontend-ui-components-foundation.md) | Button / IconButton / Tooltip / Menu / Popover / Dialog / Select 等已落地；只剩 Switch、Textarea、Tabs 三个基础组件及对应迁移。 |

## 已完成的计划在哪

完成的计划和它的执行记录直接删除，收尾步骤见 `docs/PLANS_GUIDE.md`「计划完成时」。做过什么、为什么这么做，查 `docs/histories/`；现在的规则，查设计文档。

要看某份旧计划的原文，从 git 历史里取：

```sh
# 列出被删掉的计划和执行记录
git log --diff-filter=D --name-only --format= -- docs/exec-plans docs/exec-runs | sort -u

# 读某一份：先找到删除它的提交，再从那个提交的父提交里读
git log --diff-filter=D --format=%H -1 -- docs/exec-plans/active/<plan>.md
git show <commit>^:docs/exec-plans/active/<plan>.md
```

2026-12-19 集中收尾了 11 份已经做完的计划（CI 提速第二轮、代码库审查修复、`@actspace/shared` 契约分层、Desktop settings 写入一致性、Harness 自我改进第二版和第三版、种子 Agent 与「手」、手机端、本周功能整体验收、外部引擎 Agent、服务器上的 Agent 进 Space）和其中四份的执行记录，每份的去向见 `docs/histories/2026-12/20261219-1300-docs-drift-cleanup.md`。最后一个带着它们的提交是 `d7be2aaf`。

2026-11-14 之前完成的计划当时归档在 `docs/exec-plans/completed/`（已删除），旧执行记录在 `docs/exec-runs/` 下，那天一并删掉了。最后一个带着它们的提交是 `d0ca51c7`，那批文件直接从它读，例如 `git show d0ca51c7:docs/exec-plans/completed/README.md` 是当时的索引。
