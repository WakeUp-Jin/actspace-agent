# 执行计划

这个目录保存需要跨多轮推进、具有明确依赖的执行计划。`active/` 只反映当前仍可继续执行的工作；计划完成就删除，仓库里不保留已完成计划的归档。

## 目录

- `active/`：仍有明确下一步、责任边界和验证方式的计划。
- `templates/`：新计划模板。
- `tech-debt-tracker.md`：暂不立项、但需要持续跟踪的技术债。
- `perf-backlog.md`：性能与内存优化任务总表，实机采样发现的热点先登记在这里。

具体维护规则见 `docs/PLANS_GUIDE.md`。

## 当前进行中

新立项的计划放进 `active/`，在这里登记一行：

| 计划 | 当前状态与下一步 |
|---|---|
| [官网改版 V8：换视觉方向](active/20261220-site-redesign-v8.md) | 第一轮三个方向被否；第二轮照用户选的参照做了整页候选 D，用户认可方向，三轮意见（换首屏、压短文字、基础功能改页签、两组页签合成一节等）都改完了。下一步：用户看第四版，认可后搬到正式首页。 |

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

2026-12-19 把 `active/` 清空了，最后一个带着这些计划和执行记录的提交是 `d7be2aaf`，每份的去向见 `docs/histories/2026-12/20261219-1300-docs-drift-cleanup.md`：

- 已经做完的 16 份：CI 提速第二轮、代码库审查修复、`@actspace/shared` 契约分层、Desktop settings 写入一致性、Harness 自我改进第二版和第三版、种子 Agent 与「手」、手机端、本周功能整体验收、外部引擎 Agent、服务器上的 Agent 进 Space、服务边界 P0 验证和 V1、V2、V3、Windows 正式支持与 v0.2.0。等用户亲手做的事在 `docs/todo.md`。
- 没做完、降级成技术债的 3 份：App 装配层拆分、Composer 文件引用与回复批注（剩编辑器内 `@` 文件引用）、前端基础组件（剩 Switch、Textarea）。登记在 [技术债](tech-debt-tracker.md)「Desktop 前端组件遗留」。

2026-11-14 之前完成的计划当时归档在 `docs/exec-plans/completed/`（已删除），旧执行记录在 `docs/exec-runs/` 下，那天一并删掉了。最后一个带着它们的提交是 `d0ca51c7`，那批文件直接从它读，例如 `git show d0ca51c7:docs/exec-plans/completed/README.md` 是当时的索引。
