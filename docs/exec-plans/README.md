# 执行计划

这个目录保存需要跨多轮推进、具有明确依赖的执行计划。`active/` 只反映当前仍可继续执行的工作；计划完成就删除，仓库里不保留已完成计划的归档。

## 目录

- `active/` 只放仍有下一步、责任边界和验证方式的计划。单文件用 `<plan-slug>.md`，目录用 `<plan-slug>/README.md`。
- [执行计划模板](templates/execution-plan.md)供新计划复制。
- [技术债表](tech-debt-tracker.md)跟踪暂不立项的技术债。
- [性能任务表](perf-backlog.md)跟踪性能与内存问题，包括实机采样发现的热点。

具体维护规则见[计划指南](../PLANS_GUIDE.md)。

## 当前进行中

新计划在此登记入口、状态和下一步。

| 计划 | 当前状态与下一步 |
|---|---|
| [后台命令很重时界面保持流畅](active/space-background-load-smoothness.md) | 进行中。包 A 已提 PR；下一步：包 B（Space 对话视图） |

## 已完成的计划在哪

完成条件、夜间审阅和遗留去向见[计划指南](../PLANS_GUIDE.md)「计划完成时」。查当时的决定看历史记录，查当前规则看[设计文档索引](../design-docs/index.md)。

要查入过库的旧计划，从 Git 历史读取。在仓库根目录执行下列命令，把示例路径换成第一条命令列出的文件。

```sh
git log --diff-filter=D --name-only --format= -- docs/exec-plans docs/exec-runs | sort -u
file=docs/exec-plans/active/example.md
deleted=$(git log --diff-filter=D --format=%H -1 -- "$file")
test -n "$deleted" && git show "${deleted}^:$file"
```

2026-12-19 那批计划的去向见[清理记录](../histories/2026-12/20261219-1300-docs-drift-cleanup.md)。更早的归档目录可从 `git show d0ca51c7:docs/exec-plans/completed/README.md` 查起。后续进度以当前两份任务表和实际实现为准。
