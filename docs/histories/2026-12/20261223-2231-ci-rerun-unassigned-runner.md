## [2026-12-23 22:31] | Task: CI 作业没分到 runner 时自动重跑一次

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核，15 GB；Node 22.24.0）`

### 📥 User Query

> （在后续事项里选了）macOS 任务没分到 runner 时自动重跑一次，三端都要通过的要求不变（要改 CI 工作流）。

### 🛠 Changes Overview

**Scope:** 新工作流 `ci-rerun.yml`，新脚本 `scripts/ci-rerun-unassigned.mjs` 和它的测试；`docs/CICD.md`、技术债表、一篇学习文档扩写。不改 `ci.yml`、`release.yml`，不改产品代码。

**Key Actions:**

- **工作流「CI 自动重跑」**：CI 的运行结束时触发（`workflow_run`）。结束的是第 1 次、结论是 `failure` 时才起 runner，检出 `main` 上的脚本做判断；该重跑就调 `rerun-failed-jobs`，和在运行页面上点「Re-run failed jobs」一样。手动运行要填运行编号，只判断、不重跑。
- **判断脚本**：按顺序查四层，前一层不成立就不读后面的。运行是第 1 次、已结束、结论 `failure`；除 `CI 汇总` 外每个没成功的作业都是 `cancelled`、没有 runner 编号、没有 runner 名字、没有步骤；这些作业的注解里都有 `not acquired by Runner`；同一个分支上没有更新的运行，PR 触发的还要有一个打开的 PR 停在这次提交上。结果一行，写进运行的摘要。只用 Node 自带的模块。
- **测试**（18 条）：作业和注解是从两次真实运行的接口返回里裁出来的夹具，一次没分到 runner，一次排队时被新的推送顶掉。判断部分直接测，读接口和发重跑的部分对着本地起的假接口测，包括翻页、接口报错、连不上、作业名里带换行。另有一条核对工作流监听的名字、汇总作业的名字和 `ci.yml` 对得上。
- **文档**：`docs/CICD.md` 的工作流表加一行，加「没分到 runner 时自动重跑」一节；技术债表里「CI / 合并闸门」那一条改掉「要人重跑」的说法，另登记一条遗留。

### 🧠 Design Intent (Why)

**现象。** 2026-12-18 以来 CI 里有 62 个作业排队 15 分钟以上（最长 44 分钟）后被 GitHub 取消，一步都没跑，全是 `构建与原生验证 (macos-latest)`，注解都是 `The job was not acquired by Runner of type hosted even after multiple attempts`。`CI 汇总` 少了 macOS 的回执跟着失败，这次 CI 就是红的。同一时期 macOS 构建作业共 367 个：291 个分到了 runner，62 个没分到，14 个排队时被新的推送顶掉。12-22 是 59 个里 32 个没分到，12-23 是 38 个里 22 个；同一个小时里有的分到、有的没分到。

**三端都要通过没有变。** `rerun-failed-jobs` 只重跑没成功的作业和依赖它们的作业。看过一次人工点的重跑（运行 `51329889471`）：重新跑的只有 macOS 构建和 `CI 汇总`，其余 14 个作业的起止时间和 runner 都和第 1 次一样；`CI 汇总` 拿到 macOS 的成功回执后通过。没有把 macOS 改成可选，也没有换 runner。

**为什么要查四层。** 「被取消、没有 runner、没有步骤」的作业在接口里有三种来历，只有一种该重跑：

| 来历 | 运行的结论 | 作业上的注解 |
|---|---|---|
| 没分到 runner | `failure` | `The job was not acquired by Runner …` |
| 排队时被同一个 PR 的新推送顶掉 | `cancelled` | `Canceling since a higher priority waiting request for ci-<PR 号> exists` |
| 运行被取消时还没轮到的下游作业（在「发布」里见过） | `cancelled` | 没有 |

所以运行的结论和注解都要查。有别的作业真的失败时不重跑：189 次失败的运行里有 16 次是「有用例失败，同时 macOS 没分到」，重跑了也还是红的。

**为什么要查「是不是最新」。** 重跑沿用原来的提交和事件，会进原来的并发组（`ci-<PR 号>`、`ci-refs/heads/main`），这两组都开着 `cancel-in-progress`。组里有更新的运行在跑，重跑会把它取消。所以同一个分支上有了更新的运行就不重跑，并且这一条放在最后查，离发起重跑最近。

**PR 已经合并或关闭的不重跑。** 合并后的代码由 `main` 上那次运行验证，macOS runner 本来就紧，留给还开着的 PR。这是这次自己做的取舍，回放里这样的有 4 次。

**为什么是另一个工作流。** 判断要用整次运行的最终结果，运行结束之后才有；`release.yml` 已经在用同一个事件。`workflow_run` 用的是 `main` 上的文件，被判断的那次运行的代码不会被检出或执行，PR 里改不了判断。作业名、分支名、注解是 PR 写得了的文字，输出前去掉控制字符。

**只管 CI，不管「发布」。** 用户要的是 CI。自动重跑一个会公开发版的工作流要另外想清楚，先记成遗留。

**怎么验的。**

- 测试 18 条。把脚本逐处改坏（31 处，每次一处）再跑，每一处都有用例失败。
- 回放：取仓库现有的全部 491 次 CI 运行（2026-05-21 到 12-23 14:06 UTC），按每次第 1 次结束后约 30 秒的状态判断。257 次成功、44 次被取消、1 次还在排队，都不处理。189 次失败里，143 次有别的失败，不重跑；46 次只有没分到 runner，其中 36 次会重跑（PR 26 次，`main` 的 push 10 次），6 次是 `main` 上连着合并时的旧运行、当时已有更新的运行，4 次 PR 当时已经合并。回放里查不到「PR 当时停在哪个提交」，用「当时有没有更新的运行」代替，是估计。
- 对真实接口只判断：最近 60 次失败的运行里，27 次有别的失败，23 次已有更新的运行，9 次 PR 不在这次提交上，1 次会重跑（`main` 上合并 #262 之后那一次，运行 `51341919823`）。
- 平台行为在另一个公开仓库的运行记录里核对：`joshua-d-miller/macOSLAPS` 的 `retry-runners.yml` 用同样的令牌权限（`actions: write`、`checks: read`）和同一个接口处理同一句注解。2026-12-15 的运行 `49655675287`，第 1 次有两个作业被取消、没有 runner、没有步骤，重跑后第 3 次成功；运行 `49563345001` 的第 2、3、4 次都由 `github-actions[bot]` 触发，第 2 次 15:47:43Z 结束，重试工作流的下一次运行 15:47:48Z 建立。也就是说 Actions 令牌发得出重跑，它发起的重跑结束后 `workflow_run` 照常发。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - `workflow_run` 要这份文件进了 `main` 才触发，合并前在本仓库跑不起来。本仓库的 Actions 令牌读不读得到运行、作业、注解和 PR，发不发得出重跑，都没有验过，依据是上面另一个仓库的记录。`github.event.workflow_run` 下面的属性名 actionlint 查不出拼错，是对照 `release.yml` 和别的仓库在用的写法核对的。
  - 合并后这样核对。第一步，到 Actions 页手动运行「CI 自动重跑」，填一个历史运行编号（例如 `51297153710`），摘要里应该有一行「不重跑。没有打开的 PR 停在这次提交上…」；读不出来会报是哪一个请求失败。第二步，第一次真的没分到 runner 时，看那次 CI 有没有出现 `github-actions[bot]` 触发的第 2 次，「CI 自动重跑」那次运行的摘要写的是什么。第三步，`main` 上发生时，看重跑通过后「发布」有没有跟着跑。
  - 「重跑旧的运行会取消同组里更新的运行」是按并发组的规则推出来的，别的仓库的工作流里也这么写，没有在运行记录里见过。
- **遗留**（都登记在技术债表「CI / 没分到 runner 时自动重跑」）：
  - 只重跑一次，救不回全部。重跑的作业大约在被取消后一分钟内重新排队。历史上，排队前 5 分钟内刚有作业因为没分到被取消的 macOS 作业有 15 个，5 个分到了；放宽到 15 分钟内是 46 个，23 个分到了；12-22、12-23 两天全部 97 个里 43 个分到了。按这些估，重跑一次大约救回三到五成，是估计，不是实测。两次人工重跑，一次 6 秒后分到并通过，一次又等了 15 分钟没分到。
  - 查「是不是最新」和发起重跑之间不到 1 秒。这中间正好有新的推送，而且新的运行已经建出来，重跑会取消它。PR 上还有头提交这一层检查，`main` 上只有运行列表这一层。
  - 「发布」的打包作业也会没分到 runner：最近 100 次运行里 13 次失败，10 次有 `打包（darwin-arm64）` 没分到，其中 7 次只有这一个原因，都是 PR 演练。这次不处理。

### 📚 学习沉淀

- 扩写 `docs/learnings/2026-07/testing-assertion-poisoned-by-command-echo.md` 第 3 节：几个条件一起把关时，每个条件要有一条只差它的反例。第一版用例只有一条样样都不同的反例，去掉「没有 runner」或者去掉「没有步骤」都没有用例失败。
- 没有新建文章。三种来历怎么分、重跑会进原来的并发组，写在 `docs/CICD.md` 的新小节和脚本的注释里，读得到。

### 📁 Files Modified

- `.github/workflows/ci-rerun.yml`
- `scripts/ci-rerun-unassigned.mjs`
- `scripts/test/ci-rerun-unassigned.test.mjs`
- `scripts/test/fixtures/ci-rerun-unassigned.json`
- `docs/CICD.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/learnings/2026-07/testing-assertion-poisoned-by-command-echo.md`
