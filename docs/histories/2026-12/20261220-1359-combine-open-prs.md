## [2026-12-20 13:59] | Task: 把 14 个待合并的 PR 聚合成 3 个

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机，Node.js 22 和 pnpm`

### 📥 User Query

> 我准备合并这些 PR，但是现在有点太多了。你看看能不能把能聚合在一起的 PR 聚合起来，最好聚合成为几个，然后我统一审核、统一合并。但是你要看一下会不会和 main 分支有冲突，因为现在有 14 个，如果一个一个合的话，可能每一个都会有冲突。

### 🛠 Changes Overview

**Scope:** 三条聚合分支。代码改动只有 `scripts/check-guard-data.mjs` 和它的测试，其余是合并和文档。

**Key Actions:**

- **先查冲突**：main 合入 #195、#197 之后，14 个 PR 里有 4 个（#174、#179、#191、#193）已经和 main 冲突，都在 `docs/CICD.md`，#193 还多一处 `docs/coding-standards/perf-memory-conventions.md`。PR 之间也互相冲突：技术债表有 9 个 PR 在改，`docs/CICD.md` 6 个，测试策略 6 个，根 `package.json` 4 个，`ci.yml` 2 个。一个个合，后面的每一个都要再解一次。
- **聚合成三条分支**，每条都从最新的 main 拉出，把原 PR 的分支原样并进来（`git merge --no-ff`），不重写提交：

  | 分支 | 包含的 PR | 基于 |
  |---|---|---|
  | `cursor/combined-test-fixes-4a5c`（偶发失败与缺陷修复） | #184、#186、#187、#194、#196 | main |
  | `cursor/combined-ci-test-infra-4a5c`（CI 与测试基础设施） | #174、#175、#179、#182、#189、#191、#193 | 上一条 |
  | `cursor/combined-startup-perf-4a5c`（启动性能） | #183、#190 | main |

- **解冲突**：修复组和启动性能组的 7 个分支全部自动合并。基础设施组 7 个分支里 5 个要手解，共 10 个文件次：
  - 技术债表：两边各自加的、各自改的行都留下。同一行两边都改了的只有「守卫 / 放宽要同意」：#175 写的是两条路由维护者选，#193 做了其中一条。取 #193 的写法，补上 #175 查到的「代码所有者评审用不上，因为 GitHub 不允许批准自己提的 PR」。
  - `ci.yml` 的桌面端测试步骤：#174 加的 `ACTSPACE_TEST_SSH` 和 #179 加的 `run-with-clean-tmp` 都留下。
  - 根 `package.json`：#189 的 `test:coverage` 和 #191 加进 `test:scripts` 的 `check:packages` 都留下。
  - `docs/CICD.md`：各 PR 加的句子都留下。#193 有半句写在首屏体积检查那一段里，那一段 main 已经删了（#195），半句跟着去掉。
  - `perf-memory-conventions.md`：第 10 条用 main 重写后的版本，加上 #193 的「守卫数据」一行和一句话。
- **守卫数据检查跟上 main**：#195 把前端首屏体积预算并进了启动预算，#193 的规则没跟上，合并后它自己的测试失败。改动记在 `20261220-1038-guard-data-loosen-check.md` 里。
- **技术债表清掉两行**：「CI / 偶发失败」（启动用例的超时已是 60 秒；`desktop-forwarding` 那条由 #187 修了）和 #189 登记的「测试 / 偶发失败」（PowerShell 探测超时由 #196 修了，启动 Host 的用例抢端口由 #194 修了）。「CI / 合并闸门」的处理顺序里不再写「先合并修偶发失败的 PR」。
- **性能清单 S1**：状态从「待拍板」改成「进行中」，写明 2026-12-20 定了 A + B（在启动性能那条分支上）。

### 🧠 Design Intent (Why)

- **用合并，不用 squash 或 cherry-pick**。原 PR 的提交留在历史里，聚合 PR 用 merge commit 合进 main 时，GitHub 会把原来的 14 个 PR 自动标成已合并；文档里引用的提交号（性能清单的「已完成」、各份 history）也还对得上。
- **按审的人要看什么分组**。修复组动的是产品代码和具体用例，要看行为；基础设施组动的是 CI、脚本和检查，要看流程；启动性能组是一处懒加载和一份方案。
- **基础设施组叠在修复组上，不是各自独立**。两个原因：
  - 技术债表里那两行偶发失败，登记在基础设施组这边（或 main 上），修复在修复组。只有两组都在的分支才能如实删掉。试过在修复组里删「CI / 偶发失败」：它和基础设施组删的「CI / 生成文件」是相邻的两行，两条分支合到一起时冲突。
  - 基础设施组新加的检查要和修复组的用例一起跑过才算数：CI 上测试剩了临时目录就失败、Windows 和 macOS 上多跑的用例、`check:packages`。各自独立的话，两组合在一起的样子要等其中一个合并之后才第一次上 CI。
- **启动性能组独立**。它和另外两组没有互相依赖的内容。三条分支按六种顺序合到 main 上都没有冲突，得到的文件树相同。

### 验证

- **三条分支合在一起**（只在本地合，没有推送）：全量 `pnpm test` 119 个单元通过，用时 22 分 1 秒。跑的时候套着 `node scripts/run-with-clean-tmp.mjs`，测试没有在临时目录里剩下东西。`pnpm run ci`、`pnpm lint`（4,071 个文件）、三个应用的类型检查、`pnpm check:packages`、`check:test-suite`（1,152 个测试文件）、`check:perf-guards`（29 项优化、41 个守卫测试文件）、`check:current-docs` 都通过。测的是加这份记录之前的状态；加了之后又跑了一遍文档检查。
- **修复组单独**：`pnpm run ci`、`pnpm lint`、类型检查通过；`pnpm test:changed` 20 个单元通过（4 个改动的包、2 个直接依赖它们的包、24 个脚本测试文件和全部静态检查），用时 17 分 27 秒。
- **启动性能组单独**：`pnpm run ci`、`pnpm lint`、类型检查、`pnpm check:startup-budget` 通过；`pnpm test:changed` 17 个单元通过，用时 5 分 25 秒。
- **守卫数据检查**：三条合在一起、修复组单独、启动性能组单独和 main 比，基础设施组和修复组比，都没有放宽。`node --test scripts/test/guard-data-check.test.mjs` 15 条通过。
- **合并顺序**：三条分支按六种顺序试合到 main（8ad8029）上，都没有冲突，得到的文件树相同，就是上面跑全量测试的那一个。

### Unverified & Leftovers（未验证与遗留）

- **原来的 14 个 PR 还开着**。聚合 PR 用 merge commit 合并后它们会自动变成已合并（GitHub 的规则：PR 的最后一个提交进了它的目标分支，就算合并）；用 squash 或 rebase 合并的话不会，叠着的那一个还会出冲突。#190 原来的目标分支是 #183 的分支，为了让它也能自动变，目标分支改成了 main。
- **合并顺序**：修复组先合。它的分支删掉后，GitHub 会把基础设施组的目标分支自动改成 main，再合基础设施组。反过来先点基础设施组的合并，是把它合进修复组的分支，不是 main。启动性能组随意。`main` 要求分支是最新的，合完一个，下一个要先点一次 Update branch。
- **未验证**：Windows、macOS 上的用例、带临时目录检查的 SSH 隧道用例、覆盖率工作流只在 CI 上跑，等三个 PR 的 CI。原来的 PR 会不会自动变成已合并，要等你合并之后才看得到。
- **遗留**：#193 要的 `允许放宽守卫` 标签还没有建。TypeScript 启动解析的实现（A + B）暂停在分支 `cursor/plugin-import-tables-4a5c` 上，没有开 PR；三个聚合 PR 合并后它要先并入 main（启动预算和性能守卫清单两边都改了）再收尾。

### 📁 Files Modified

- `scripts/check-guard-data.mjs`
- `scripts/test/guard-data-check.test.mjs`
- `.github/workflows/ci.yml`
- `.github/workflows/guard-data.yml`
- `.github/PULL_REQUEST_TEMPLATE.md`
- `package.json`
- `CONTRIBUTING.md`
- `docs/CICD.md`
- `docs/REPO_COLLAB_GUIDE.md`
- `docs/coding-standards/perf-memory-conventions.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/exec-plans/perf-backlog.md`
- `docs/histories/2026-12/20261220-1038-guard-data-loosen-check.md`
