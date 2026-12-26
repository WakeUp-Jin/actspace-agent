# CI/CD 说明

常驻 CI 分成仓库基础门禁和 workspace 工程门禁两层；release 流水线产出桌面应用的发布包。触发条件、job 步骤、Runner 和缓存以 `.github/workflows/` 为准，本文只写从工作流文件里看不出来的规则和原因。

## 费用前提

仓库是 public。按 [GitHub Actions 计费规则](https://docs.github.com/en/billing/concepts/product-billing/github-actions)，public 仓库使用标准 GitHub 托管 runner（`ubuntu-*`、`windows-*`、`macos-*`）不计费、不占 Free 计划的包含额度，也没有分钟数上限；「每月 2000 分钟、macOS 按 10 倍计」只对 private 仓库生效。Dependabot 与 CodeQL 的运行同样免费。两个仍要留意的点：

- 不要使用 larger runner（如 `ubuntu-latest-4-cores`），public 仓库也收费。
- Actions artifact 存储（Free 计划 500 MB，与 Packages 共享）不随 public 豁免。工作流内部的 artifact 只保留几天；发布产物挂到 GitHub Release，Release assets 不计入 Actions 存储。

下面的触发条件、路径过滤和并发取消都不是为了省钱，而是为了缩短 PR 反馈时间、避免队列里堆积无意义的运行。

## 工作流

| 工作流 | 触发 | 内容 |
|---|---|---|
| `base-checks.yml` | `pull_request`（**不带路径过滤**）、`push: main`、手动 | `repository-checks`（`scripts/ci.sh` + markdownlint）。每个 PR 都会产生这个 check，是 `main` ruleset 的 required status check。 |
| `guard-data.yml` | 每个 PR（**不带路径过滤**），加、去标签时也触发 | `guard-data`（「守卫数据检查」）：把 PR 合并后的守卫数据、检查脚本里的例外名单、检查入口和 `perf-allow` 注释和目标分支比，有放宽就失败并列出放宽了什么；维护者加上 `允许放宽守卫` 标签后通过。见[守卫数据检查](#守卫数据检查)。 |
| `ci.yml` | 每个 PR、涉及工程输入的 main push、手动 | `changes` 判断改动，PR 改桌面版本时预检双语说明。Linux 保留 lint、类型、脚本、包、桌面、桌面端浏览器回归、官网与 Browser Bridge 全量检查。`build` 由三端并行构建并运行原生回归，`ci-gate` 汇总。 |
| `ci-rerun.yml` | 每次 `ci.yml` 的运行结束（`workflow_run`）、手动 | 「CI 自动重跑」：CI 失败的原因只有「作业没分到 runner」时重跑失败的作业，同一次运行最多重跑 3 次。CI 成功或被取消时不起 runner。手动运行只判断、不重跑。见[没分到 runner 时自动重跑](#没分到-runner-时自动重跑)。 |
| `agent-cli-binaries.yml` | `pull_request` 改到 CLI / packages / 打包脚本或它跑的测试时、手动 | 在 CLI 支持的最低 Node 大版本上跑 `managed-esm`（构建并校验 managed package）和 `process-tests`（CLI 进程级测试，跑 workspace 里的 `apps/cli/dist/cli.js`，不读打出来的包）。 |
| `supply-chain-security.yml` | `pull_request` 改到依赖清单 / lockfile / patches 时（`docs/**` 下的原型 `package.json` 不算）、每周一定时、手动 | 依赖变更审查（仅 PR）、OSV 扫描。 |
| `codeql.yml` | `push: main`、`pull_request`（均忽略纯文档路径和 issue 模板）、每周一定时、手动 | CodeQL `javascript-typescript` 与 `actions` 两种语言，`security-and-quality` 查询集，忽略范围在 `.github/codeql/codeql-config.yml`。不要在仓库设置里同时开启 CodeQL default setup。本地复现用 [CodeQL CLI](https://github.com/github/codeql-action/releases) 带 `--codescanning-config=.github/codeql/codeql-config.yml` 建库再 `database analyze`。 |
| `release.yml` | 本仓库 main push CI 成功、推送 `v*` 标签、手动、改动打包相关文件的 PR | 合并后自动发布未打标签的桌面版本。四档验收通过后直接公开，带后缀的版本标为 Pre-release。PR 和空标签手动运行仅演练。 |
| `site-pages.yml` | 手动 | GitHub Pages 备用部署，不随 `main` 自动发布。 |
| `coverage.yml` | 每周一定时、手动、`pull_request` 改到这个文件或 `scripts/test-coverage.mjs` 时 | 各包的测试带着覆盖率跑一遍（`pnpm test:coverage`）。只出报告，不设门槛，不是必需检查；有用例没过只提醒，报告出不来才失败。跑一次占一个 runner 半小时以上。 |

官网由 Netlify 构建发布，不走 Actions，见「官网部署」。

**并发取消。** 所有 PR 触发的工作流都带 `concurrency` 组并 `cancel-in-progress`，同一个 PR 连续推送只保留最后一次。`ci.yml` 在 `main` 上也一样：按分支分组，新的 push 取消旧提交还没跑完的运行，避免连着合并时旧运行占满 runner。`main` 上每次都跑全部 job，发布只认最新提交，所以最终代码不会漏测；红了不能直接看出是哪次合并引起的，要定位就在本地按合并提交二分。被取消的提交不能直接打标签发布（见「标签推送与手动运行」），要发就对它重跑一次 CI。`codeql.yml`、`base-checks.yml` 在 `main` 上不取消，按提交（`github.sha`）分组，不能按分支分组：同一组只允许一个在跑、一个排队，前一次没跑完又连推两次时，中间那次会在排队阶段被后一次顶掉，那个提交就没有完整的运行。

**并发额度。** 代码 PR 有十四个工程 job，另有变更范围与汇总。账户并发额度由全部工作流和仓库共享，高峰时部分平台会排队，见 [Actions 限制](https://docs.github.com/en/actions/reference/limits)。加分片或加平台前先核算。

**公共步骤。** 需要 pnpm 的 job 统一用 `pnpm/action-setup`（读根 `package.json` 的 `packageManager`）加 `actions/setup-node` 的 `cache: pnpm`。`ci.yml` 里需要 workspace 产物的 job 共用 `.github/actions/setup-workspace`，它恢复 `packages/*/*/dist` 的缓存后由各 job 跑 `pnpm build:deps`。两条要记住：

- 缓存路径不能写 `packages/**/dist`：`**` 会跟进 `node_modules` 里的符号链接，匹配上万个第三方 `dist`。
- `build:deps` 里 esbuild 打的包、生成的提示词和源码副本必须每次生成，不能只靠缓存里已有的目录。手动 `workflow_dispatch` 不恢复缓存，用来强制全量构建。

**markdownlint。** 规则在 `.markdownlint.json`，扫描范围在 `.markdownlint-cli2.jsonc`：第三方 skill 原文（`.agents/skills/**`）、已完成的 history 和测试 fixture 不扫；纯排版类规则关闭，只留会影响渲染或链接正确性的规则（表格列数、标题层级、重复的兄弟标题、图片 alt、文件末尾换行等）。本地复现用 `npx -y markdownlint-cli2@0.20.0 "**/*.md"`。

### 哪些 check 可以设为必需

`main` 的 ruleset 里能设为 required status check 的只有三个，它们所在的工作流都不带路径过滤，每个 PR 都会报告：

- `仓库基础检查`（`base-checks.yml` 的 `repository-checks`）：已经是必需检查。
- `CI 汇总`（`ci.yml` 的 `ci-gate`）汇集全部工程 job。失败或取消会阻止通过。代码改动还要求三端都返回成功回执。普通文档 PR 可按 `changes` 跳过工程 job。先让检查在 PR 上出现，再由获授权的维护者在 **Settings › Rules › Rulesets › main › Require status checks to pass** 中同时要求上述两项。用临时 PR 验证单端断言失败时无法合并，修复后转绿。仅改工作流无法修改远端规则。
- `守卫数据检查`（`guard-data.yml` 的 `guard-data`）：几秒跑完（不装依赖）。设为必需之前，它失败只是 PR 上的一个红叉，不挡合并。

`lint-typecheck`、`test-*`、`browser-regression`、`visual-a11y`、`build`、`site`、`browser-bridge` 这些 job 自己不要设为必需：纯文档 PR 会跳过它们。分片 job 的 check 名还带片号（`包测试 (1/2)`、`桌面端测试 (2/3)`），改片数就改了名字，也不适合登记成必需检查。GitHub 把 job 级 `if` 跳过的必需 check 当作通过，但把「工作流因为 `paths` / `paths-ignore` 根本没触发」的必需 check 一直显示为 Expected 并卡住合并，所以 CodeQL、`agent-cli-binaries.yml`、`supply-chain-security.yml` 这类仍带工作流级路径过滤的 job 也不能设为必需。

### 没分到 runner 时自动重跑

GitHub 有时分不出托管 runner，近来是 macOS arm64：作业排队 15 分钟以上，被 GitHub 取消，一步都没跑，`CI 汇总` 少了一端的回执跟着失败。2026-12-18 到 12-23 的 CI 里有 62 个作业是这样，全是 `构建与原生验证 (macos-latest)`。

`ci-rerun.yml`（「CI 自动重跑」）在 CI 每跑完一次之后判断一次，重跑出来的那几次跑完也一样，判断写在 `scripts/ci-rerun-unassigned.mjs`。下面三条都成立才重跑，效果和在运行页面上点「Re-run failed jobs」一样：

1. 运行的结论是 `failure`，而且这次运行重跑过不到 3 次。重跑出来的那一次还是因为没分到 runner 而失败，就再重跑，到第 4 次运行为止。人手动点的重跑也算在这 3 次里。
2. 除 `CI 汇总` 外，每个没成功的作业都是没分到 runner：结论 `cancelled`、没有 runner、没有任何步骤，并且作业上有 GitHub 写的注解 `The job was not acquired by Runner of type hosted even after multiple attempts`。有一个作业是别的原因失败，整次都不重跑。
3. 这次运行还是它那个分支上最新的一次。PR 触发的运行还要求 PR 开着，头提交就是这次运行的提交。

三端都要通过的要求没有变。重跑的只有没跑成的作业和 `CI 汇总`，其余作业沿用之前的结果，`CI 汇总` 拿到三端的回执才通过。

| 不重跑的情况 | 原因 |
|---|---|
| 有作业真的失败了 | 重跑不会让这次运行变绿。 |
| 运行的结论是 `cancelled` | 它是被新的推送顶掉的（新的运行已经在跑），或者是人取消的。排队时被顶掉的作业同样没有 runner、没有步骤，注解是 `Canceling since a higher priority waiting request …`，靠运行的结论和注解分开。 |
| 同一个分支上有了更新的运行，或者 PR 有了新的提交 | 重跑会进原来的并发组（`ci-<PR 号>`、`ci-refs/heads/main`）。组里有更新的运行在跑，`cancel-in-progress` 会把它取消。手动重跑旧的运行也一样，先看同一个分支上有没有别的 CI 在跑。 |
| PR 已经合并或关闭 | 合并后的代码由 `main` 上那次运行验证，macOS runner 留给还开着的 PR。 |
| 已经重跑过 3 次 | 每次没分到都要等 15 分钟以上才被取消。一直分不到时，这次 CI 比不重跑晚 45 分钟以上才定下来是红的，不再往下拖。再要重跑，在运行页面上点「Re-run failed jobs」。 |

想知道某一次运行会怎么判，在 Actions 页手动运行「CI 自动重跑」，填那次运行的编号（运行页面网址里 `runs/` 后面的数字），结果写在摘要里。手动运行只判断，不重跑。本地也能判断：

```bash
GITHUB_TOKEN="$(gh auth token)" GITHUB_REPOSITORY=WakeUp-Jin/actspace-agent RUN_ID=<运行编号> DRY_RUN=true node scripts/ci-rerun-unassigned.mjs
```

改这个工作流或脚本时要知道的：

- `workflow_run` 用的是 `main` 上的工作流文件，检出的也是 `main` 上的脚本。PR 里的改动合并后才生效，PR 自己的 CI 跑不到它。改判断时跑 `node --test scripts/test/ci-rerun-unassigned.test.mjs`，用例里的作业和注解是从真实运行的接口返回里裁出来的；合并后手动运行一次，确认读得到。
- 它不检出、不执行被判断的那次运行的代码，只读 GitHub 的接口。令牌的权限是 `actions: write`（读运行和作业，发起重跑）、`checks: read`（读注解）、`pull-requests: read`、`contents: read`。
- 「是不是最新」在发起重跑之前最后查，中间不到 1 秒。正好这时有新的推送，重跑会取消新的那次运行：PR 上还有头提交这一层检查，`main` 上只有运行列表这一层。遇到了就对被取消的那次点重跑。
- 两次重跑之间不另外等。重跑出来的作业马上进队列，GitHub 等 15 分钟以上才放弃，四次运行连起来等于连着排了一小时左右的队。2026-12-22、12-23 是同一小时里有的作业分到、有的没分到，所以选了一直排着。缺 runner 的时段比一小时长时这样救不回来，要隔一阵再重跑才行，现在没有做。
- 重跑的上限写在两处：`ci-rerun.yml` 的 `if` 和脚本里的 `MAX_RERUNS`。测试核对两处一致。
- 只管 `ci.yml`。`release.yml` 的打包作业没分到 runner 时不处理。`main` 上的 CI 重跑通过后，`release.yml` 由这次重跑的结束触发（`workflow_run` 在每一次运行结束时都发），它核对的 `CI 汇总` 和三端构建在重跑后的作业列表里都是成功。
- 每次 CI 结束，Actions 页都多一条「CI 自动重跑」的记录。CI 成功、被取消，或者已经重跑满 3 次时，这条记录是 skipped，不起 runner；CI 失败而且还没重跑满时，才起一个 runner 做判断。

### 代码所有者

仓库根的 `CODEOWNERS` 把所有文件的所有者写成仓库维护者 `@WakeUp-Jin`。它只起一个作用：别的账号（包括 Dependabot）提的 PR，GitHub 会自动请维护者评审。

`main` 的 ruleset 要求至少一个批准，没有打开 **Require review from Code Owners**。打开它也约束不到 Agent 提的 PR：这些 PR 用的是维护者自己的账号，GitHub 不允许批准自己提的 PR，它们都是维护者绕过评审规则合并的。绕过时必需检查也不拦，红着的 PR 合得进去，见 `docs/exec-plans/tech-debt-tracker.md` 的「CI / 合并闸门」。所以「放宽守卫数据要维护者同意」不能靠代码所有者评审来强制，见 `docs/exec-plans/tech-debt-tracker.md` 的「守卫 / 放宽要同意」。

### 路径过滤

[CI 工作流](../.github/workflows/ci.yml)按路径决定是否运行工程检查。大部分文档不触发工程检查，例外见下方第 3 项。PR 和 `main` 的 push 分别维护一份规则。

- **PR**：工作流照常触发，`changes` job 检出 merge commit（`fetch-depth: 2`），用 `git diff --name-only --no-renames -z HEAD^1 HEAD` 列出改动文件，逐个过一遍 `case`。所有路径都被过滤时输出 `code=false`，十四个工程 job 的 `if: needs.changes.outputs.code == 'true'` 随之跳过，只剩 `变更范围` 和 `CI 汇总` 两个几秒钟的 job。工程 job 要等 `changes` 跑完，晚十几秒开始。
- **`push: main`**：工作流级的 `paths`，只改被过滤路径的 push 不触发该工作流。触发了的 push 和手动运行在 `changes` 里不再判断，全部照跑。

两处的规则要一起改。`paths` 按顺序求值、后面的覆盖前面的，分三段（`case` 取第一个匹配的分支，所以顺序反过来写）：

1. `'**'` 先全选。
2. 按路径排除以下文件和目录。`docs/**`、各目录的 `README.md`、仓库根的 `*.md`、`.agents/**/*.md`、`apps/site/*.md`、`browser-bridge/docs/**`、`browser-bridge/skill/SKILL.md`、issue 与 PR 模板。
3. 为以下四个输入恢复工程检查。`docs/roadmap.md` 和 `docs/releases/feature-release-notes.md`（官网的开发计划页和更新日志页）、`docs/design-docs/browser/agent-browser-use-command-surface.md`（`pnpm check:browser`）、`docs/design-docs/agent-plugin-runtime/agent-contract-matrix.generated.md`（`pnpm run gen:contract-matrix --check`）。

**评估测试有两项遗漏。** [评估包测试](../packages/harness-evolution/harness-evaluation/src/test/docs.test.ts)直接读取[Harbor 版本对比](design-docs/自进化的方案设计/V2-02-评估-用Harbor对比两个版本.md)和[评估框架](design-docs/自进化的方案设计/评估-V2-框架.md)。只改这两篇时，路径过滤会跳过包测试。改动后在本地运行 `pnpm test packages/harness-evolution/harness-evaluation/src/test/docs.test.ts`。

官网内容（`apps/site/src/content/**`）、内置 skill、prompt 和测试夹具等路径仍会触发工程检查。维护时注意以下三点。

- 让某个 job 读 `docs/` 下的新文件时，要把它加到 `push.paths` 的第 3 段和 `changes` 里 `case` 的开头，否则只改它的提交不会跑 CI。
- `main` 上只改被过滤路径的提交没有 `ci.yml` 的运行（`仓库基础检查` 照常跑）。发布时按[标签推送与手动运行](#标签推送与手动运行)核对祖先提交和完整改动。
- GitHub 的 `paths` 只取 diff 的前 300 个文件做匹配。一次 push 到 `main` 超过 300 个文件、排在前面的 300 个又全是被排除的文档时，工作流不会触发，要到 Actions 页手动运行 `CI`。手动运行可验证工程，但不能代替发布所需的 main push CI。PR 和发布回退用本地 `git diff`，没有这个上限。

PR 比较合并结果与目标分支的完整差异。只要差异仍含触发路径，即使最近一次只改了普通文档，也会运行工程检查。

### 守卫数据检查

`scripts/` 下各项检查的存量基线、测试清单、规模测试清单、性能守卫清单和启动预算统称守卫数据：文件名是 `*-baseline.json`、`*-manifest.json`、`*-coverage.json`、`*-budget.json` 的，以及 `perf-guards.json`。它们记的是现在允许的例外和上限，只能收紧：往松的方向改一处，对应的检查就少管一处，而那项检查自己照样通过。所以 `guard-data.yml` 在每个 PR 上另外比一次（`scripts/check-guard-data.mjs`）：拿合并后的结果和目标分支比，有放宽就失败，日志里列出每一处，同样的内容也作为批注挂在这次运行上。

| 数据 | 算放宽的改动 |
|---|---|
| 计数基线（`hot-path-reads-baseline.json`、`native-button-baseline.json`、`spacing-literal-baseline.json`） | 某个文件的数变大，或多出一个文件 |
| 可访问性基线（[a11y-baseline.json](../scripts/a11y-baseline.json)） | 按规则和场景比较，浅色与深色分别计数。新增违规项或已有项的数量上升都算放宽 |
| 例外名单（`plugin-identity-baseline.json`） | 多了一条 |
| 测试清单（`test-suite-manifest.json`） | `skipped`、`platformUncovered`、`noTests` 多了一条，跳过的个数变多，`envGates` 多了只能手动打开的开关，或开关从 `enabledIn` 改成了 `manual` |
| 规模测试清单（`scale-test-coverage.json`） | `entries` 少了一个入口或它的规模测试，`pending` 多了一条 |
| 性能守卫清单（`perf-guards.json`） | 少了一条守卫，或守卫下少了一个登记的用例。换标题也算，新旧标题一起列出 |
| 启动预算（`startup-budget.json`） | Host、桌面主进程、渲染端首屏、Web 端首屏任何一个上限变大，`externalPackages` 变多，`lazyChunks` 变少，`singleCopy` 少了一个库或换了用来数它的那段文字（换的那段是不是只有这个库里有，脚本判断不了） |
| 其他 | 整份数据被删；`scripts/check-guard-data.mjs` 被改；规则不认识的字段被改 |

不在数据文件里、效果一样的三种改动也在这里比：

| 改的地方 | 算放宽的改动 |
|---|---|
| 检查脚本里写死的例外名单：各项检查的 `ALLOWED`、不扫描的目录、整份不查的文件等，登记在脚本的 `EXCEPTION_LISTS` 里 | 名单里多了一个值，条目里的数字（`count`）变大；名单找不到了（删了、改了名或换了写法）；整个脚本被删。一条换成另一条也算多了一个值，少了的一并列出 |
| 检查入口：根 `package.json` 的 `test:scripts`，`scripts/ci.sh` 和它调用的 shell 脚本 | `test:scripts` 少跑一条命令。`pnpm x` 按 x 那条脚本的内容展开，所以 `check:packages` 里少一条也算；去掉 `--check`、`--strict` 这类参数算换了一条，新旧一起列出。shell 脚本里少了一行对 `scripts/` 下脚本的调用 |
| `perf-allow` 注释：`packages/`、`apps/` 下的 TypeScript 源码 | 一个文件里 `perf-allow: 理由` 注释变多。带这个注释的行和它的下一行，高频路径读写检查不计数，规模测试检查不当作计时 |

名单只拆词、不执行：CI 里这段源码是 PR 给的，执行它就能替自己放行。注释、排版、引号写法和 `reason` 字段的改动不算。

条目跟着文件改名挪位置不算放宽（按 git 认出的改名对应），收紧和新增一份守卫数据也不算。新增一份时在脚本的 `RULES` 里登记它怎么算放宽，`scripts/test/guard-data-check.test.mjs` 会检查有没有登记。检查脚本里新增一份例外名单时登记进 `EXCEPTION_LISTS`：名字里带 allow、exempt、exception、exclude、skip、ignore 却没登记的名单，同一个测试会报；名字不带这些字样的靠自觉登记。

放行：维护者看过清单、同意放宽后，给 PR 加上 `允许放宽守卫` 标签。加标签会让这个工作流再跑一次，这一次照样列出清单，但通过。

- 放行只对加标签时的那个提交有效。之后再推提交、加减别的标签，都会重新判断，放宽还在就又失败；还要放行，把标签去掉再加一次。这样放行之后又多放宽的东西不会跟着混过去。
- 标签由维护者本人加。Agent 不自己加这个标签：Agent 的 PR 用的是维护者的账号，GitHub 上分不出是谁加的，这一条靠约定。
- CI 用目标分支上的那份脚本判断（从 `HEAD^1` 取出来，放到仓库外运行），PR 改脚本不能给自己放行。改脚本本身也要放行，合并后才对之后的 PR 生效。工作流文件用的是 PR 自己的那份，改它拦不住，靠评审。
- 标签要先在仓库里建好：**Issues › Labels › New label**，名字一字不差。

本地用 `pnpm check:guard-data` 先看一遍：和 `origin/main` 的分叉点比，没提交的改动也算；`--base <提交>` 换比较对象。它不接在 `pnpm test` 里：本地没有放行这回事，接进去的话，得到同意的放宽会在本地一直失败。

它看不出来的放宽仍靠评审：

- 守卫测试里的断言被改松（标题没变）。
- 检查脚本里名单之外的改动：规则本身、扫描范围、写在判断里的豁免（`if (文件 === …) continue` 这一类），名单声明之后再往里加（`ALLOWED.push(…)`），以及名字不像例外名单又没登记的新名单。
- 例外名单里同一个值从一条挪到另一条（一减一加，合起来没有多出值）。带 `count` 的名单不受影响：数字按条目比。
- 已经带 `perf-allow` 的那两行上再多写一处整份读或深拷贝；同一个文件里去掉一处注释、又在别处加一处。
- 工作流文件里拿掉一步，`test:scripts` 以外的入口脚本被改（`typecheck`、`lint`、`test`），`scripts/ci.sh` 里不是调用脚本的那几行（给每个 shell 脚本跑 `bash -n` 的循环）。

### Dependabot

`.github/dependabot.yml` 每周一开一批更新 PR：npm 按「开发依赖的 minor/patch」「运行时依赖的 minor/patch」各合成一个 PR，运行时依赖的 major 单独开 PR 逐个评估，上限 5 个；GitHub Actions 与 Go module 各合成一个 PR。

- 「开发依赖」指整个工作区里只写在 `devDependencies` 的包。除了工具链，还有桌面端渲染端的库：它们由 Vite 打进页面、随应用发布，只是不装进安装包的 `node_modules`。所以这一组的 PR 里也有随应用发布的更新。
- Dependabot 对固定到 SHA 的 action 会同时更新 SHA 和版本注释，不会破坏 `check-action-pinning.sh`。
- 四类依赖不自动更新，升级时要连 overrides、补丁或截图基线一起手动改：由 `pnpm.overrides` 钉死的 `@deepseek-ai/cordis*` 和 `katex`，带 `patches/` 补丁的 `@earendil-works/pi-ai`，以及 `playwright-core`（它的版本决定截图比对用哪个 Chromium）。
- 截图比对用的两套字体（`@fontsource-variable/*`）和 `axe-core` 照常自动升级。字形变了或 axe 多了规则，那个 PR 的 `visual-a11y` 会失败，按它的输出换基线或处理新报的问题。
- `typescript`、`vitest`、`vite`、`@types/node`、`@vitejs/plugin-react` 的版本只在 `pnpm-workspace.yaml` 的 `catalog:` 里。升级这五个只改那一处再 `pnpm install`，`scripts/check-package-boundaries.mjs` 会拒绝在包里直接写版本号。

## 本地 Pre-Push

运行 `pnpm hooks:install` 会把这个 clone 的 `core.hooksPath` 指向仓库内 `.githooks/`。之后每次从该 clone 执行 `git push` 时，`.githooks/pre-push` 会依次：

1. 运行密钥扫描。
2. 输出Git 已跟踪文件的仓库统计。

仓库统计包含不含测试文件的源代码文件数与物理行数、`docs/**/*.md` 文件数与非空白 Unicode 字符数，以及常见 `test` / `spec` 命名的测试文件数。统计本身不设置阈值；数字变化不会阻止 push，只有扫描或统计脚本执行失败时才会中止。

## 各 job 做什么

步骤以工作流文件为准。下面是每个 job 里不能随手改的地方。

### 仓库基础检查

`scripts/ci.sh` 只做仓库级检查：docs 骨架、active 计划登记（完成的计划要删除，不留 `completed/` 归档）、current truth zone 校验（拒绝已删除的路径、已丢弃的 active 入口和相对 Markdown 断链）、repo hygiene、GitHub Actions pinning、shell 脚本语法检查，以及桌面端的运行时引用检查。

- **运行时引用检查**（`check-desktop-runtime.mjs`）两个方向都查。桌面主进程和 preload 引用的裸模块，除 Node 内置模块和 Electron 外，必须在桌面的生产依赖里声明。反过来，桌面生产依赖里的每个包也必须被主进程或 preload 引用：`pnpm deploy --prod` 会把生产依赖整包装进安装包，而渲染端的库已经由 Vite 打进 `dist`，所以只有渲染端用的包写在 `devDependencies`。打包裁剪后还会从编译文件逐个解析引用，拒绝缺失入口和指向包外的路径。
- `repository-checks` 用 Node 22（至少 22.15：内置的 TypeScript 转换和同步的模块加载钩子）和 ripgrep，不装工作区依赖，也不构建。要读代码的两项都直接读 TypeScript 源码：上面的运行时引用检查，和包 README 的类别、默认两列对照插件清单（`check-docs.sh` 里的 `check-package-readmes.mjs`，读法见 [packages/README.md](../packages/README.md) 第 5 节）。
- 需要 `rg` 的 job 统一用 `.github/actions/install-ripgrep`：从 ripgrep 的 GitHub Release 下载固定版本并校验 sha256。不走 apt，因为 runner 上 `archive.ubuntu.com` 会偶发 DNS 解析失败。升级时同时改 `RG_VERSION` 与 `RG_SHA256`。

### 工程 job

- **`lint-typecheck`**：`pnpm check:desktop-build-graph` 必须排在 `build:deps` 之前，后者会重新生成 `tsconfig.build.json`。改到契约矩阵读取的声明（Runtime 事件、服务、plugin manifest、composition、`package.json` 的 exports 与依赖）时，先跑 `pnpm run gen:contract-matrix` 并提交结果，否则这一步报 stale。`pnpm typecheck` = `build:deps`（`tsc -b` 本身就是对全部 packages 的类型检查）加只对 apps 跑的 `tsc --noEmit`；新增不在 `tsconfig.desktop-deps.json` 引用图里的包时，要把它加进这条 filter。`pnpm lint` 只在 error 级诊断上失败，规则见 `docs/coding-standards/lint-conventions.md`。
- **`test-process`**：`pnpm test:scripts` 先跑一串 `check:*`（列在根 `package.json` 的 `test:scripts` 里），再由 `scripts/run-script-tests.mjs` 并行跑 `scripts/test/*.test.mjs`。新增的测试文件自动包含在内，不用登记。`agent-cli-process` 和 `agent-cli-safety` 两个文件不在这里跑，由 `agent-cli-binaries.yml` 负责。桌面转发和 Space 重启测试要导入 `apps/desktop/dist-electron/main` 下的模块，所以这个 job 先构建 Electron 主进程。
- **`test-packages`**：两个分片。第 1 片是 `packages/core/**`、`packages/context/**` 和 `apps/*`（不含 desktop），第 2 片是其余全部；两片的 `--filter` 由 `ci.yml` 里同一份目录清单生成，新增的包目录自动落在第 2 片。两片的并发设置不同（原因见 `ci.yml` 的注释），调并发要看 CI 上的步骤时间，本地 4 核机器测不出差别。慢在哪见[技术债](exec-plans/tech-debt-tracker.md)的「测试套件遗留」。
- **`test-desktop`**：三个分片，片数只由 `ci.yml` 的 matrix 决定。
  - desktop 的 vitest 配置分三个 project：`main`（主进程，node）、`renderer`（要 DOM 的，跑在 vmForks 池里）和 `renderer-logic`（其余的 `.test.ts`，node）。`setupFiles` 不要提回配置的根上，根上的 `vmMemoryLimit` 不能删，原因写在 `apps/desktop/vitest.config.ts` 的注释里。两种池在写用例时的差别见[Preload bridge 与 Mock 规范](design-docs/frontend/front-preload-bridge与mock规范.md) §8。
  - vitest 按文件路径的哈希分片，不看耗时。改片数会换掉每一片里第一个打开设置页、轨迹视图这类 `React.lazy` 页面的用例，整棵懒加载树的冷转译落在它那一次 `findBy*` 等待里，默认的 1 s 在慢 runner 上不够。改片数前按 `docs/learnings/2026-11/vitest-shard-count-moves-lazy-cold-load.md` 找出新的「第一个」。
  - 分到 `remote-host-ssh.test.ts` 的那一片会起一个隔离的真实 sshd（`ACTSPACE_TEST_SSH=1`）。
- **临时目录检查**：`test-process`、`test-packages`、`test-desktop` 的 Test 步骤都经 `node scripts/run-with-clean-tmp.mjs <命令>` 跑。它建一个空目录设成 `TMPDIR`，命令成功后目录里还剩东西就让步骤失败（以点开头的文件和 Node 的 `node-compile-cache` 不算，命令本身失败时不检查）。测试建的临时目录要自己删，规则见[测试策略](design-docs/agent-plugin-runtime/agent-testing.md)的「Fixture 规则」。`build` 在三个系统上跑的测试和本地的 `pnpm test` 没有经过它，要在本地查就把命令同样包一层。
- **`browser-regression`**（「桌面端浏览器回归」）：jsdom 不做布局也不算颜色，滚动位移、弹层出没出视口、可点区域、对比度只有真实浏览器量得出来。脚本用 `playwright-core` 打开 runner 镜像预装的 Chrome。Chrome 跟着镜像更新：脚本和被测代码都没改而结果变了，先看 `Report Chrome version` 这一步打印的版本号。各脚本查什么见[前端验证约定](FRONTEND_VERIFICATION.md)。
- **`visual-a11y`**（「桌面端截图比对与可访问性」）：逐像素比，浏览器和字体都不能跟着镜像变，所以用开发依赖里带的字体和 `playwright-core` 配套的那一版 Chromium。`playwright-core` 在 `apps/desktop/package.json` 里写精确版本，升级会换浏览器，基线多半要重出（`test:visual --update`，和升级放在同一个 PR）。失败时差异图传成 artifact `visual-diff`；没改界面却有几个像素差一两级，要查原因，不要靠重跑带过。
- **`build`**：Linux、macOS、Windows 并行构建 desktop、CLI 与 Web，随后都跑 Shell、沙箱和原生回归（见「两层回归」）。只在一个平台上跑的用例也在这个 job 里跑。新写了只在某个平台上跑的用例，要把它所在的包或文件加进这个平台的步骤，否则 `pnpm check:test-suite` 会报它在 CI 里没有跑到。
- **`site`**：只跑 `build:site`，用 Netlify 的 `/` base path 验证生产构建。CI 里的 `https://example.com` 不是官网地址。官网的 `astro check` 在 `pnpm typecheck` 里，单元测试在 `test-packages` 第 1 片里。
- **`browser-bridge`**：`pnpm check:browser`、`go test` 和 Windows、macOS 交叉编译。和 Go 缓存有关的三步不要改，原因写在 `ci.yml` 的注释里：缓存 key 比 `build` 和 `release.yml` 多算一个 `browser-bridge/go.work`，把 `GOCACHE` 写进 `GITHUB_ENV`，以及刷新缓存条目的修改时间。

### 其他约定

- `scripts/check-package-cutover.mjs --strict` 要抓的是对退役的 workspace `plugins/` 目录和退役包名的真实引用。相对导入里的 `plugins/` 片段（如 desktop main 的 `../plugins/plugin-switches`）和测试文件里出现的退役名不算。
- 浏览器客户端 `apps/web` 没有单独的工作流，`pnpm typecheck`、`pnpm test` 覆盖它。根 `pnpm build` 在 desktop 之后执行 `pnpm build:cli-web`，它只构建 desktop 构建没覆盖的包，所以单独跑之前要先有 desktop 的构建产物；只想构建 Web 时用自带依赖的 `pnpm build:web`。`apps/web/dist` 不打进任何发布包，由用户在 Host 配置的 `webRoot` 指向它。
- workspace 依赖只允许 `electron` 和 `esbuild` 执行构建脚本。Electron 的 npm 包不在 postinstall 下载二进制，第一次运行时按需拉取（`pnpm --filter @actspace/desktop exec install-electron` 可手动触发），`pnpm install` 后看不到 `node_modules/electron/dist` 是正常的。
- 桌面端跟随较新的稳定 Electron 版本。Electron 大版本升级单独开一个 PR，跑完整 desktop 测试并在 Electron 里实机走查。
- `apps/desktop` 的开发启动依赖各包的构建产物；包边界改回源码直引，Electron 启动链会失稳。

### 本地跑测试

`pnpm test` 由 `scripts/run-tests.mjs` 跑三样：`test:scripts` 里的各条 `check:*`、`scripts/test/` 下的测试、每个包的 `test`。用法（`test:changed`、点名跑、覆盖率、日志位置）见[测试策略](design-docs/agent-plugin-runtime/agent-testing.md)。CI 不走这个入口，各 job 自己分片，所以 `test:scripts` 和各包的 `test` 脚本要保持能单独运行。

- 同时跑的包数乘以每个包的 Vitest worker 数不超过 CPU 数。超过了，`@actspace/runtime` 里启动 Host 的用例会因为抢不到 CPU 撞时限，报出和改动无关的失败。
- Windows 默认按文件串行跑进程测试，`ACTSPACE_SCRIPT_TEST_CONCURRENCY` 可覆盖；包和 Vitest 文件也按顺序执行，真实 Host、Git 和 PowerShell 夹具的用例和钩子时限放宽到 90 秒和 120 秒。需要 Git for Windows 提供的 Bash 与 OpenSSL。
- Node 在 Windows 上调用 `child.kill("SIGINT")` 会强制结束进程。CLI 中断测试用仅测试加载的 IPC 夹具递交 SIGINT；控制台真的按下 Ctrl+C 的行为要单独实测。

### 本地打包

```sh
pnpm install
pnpm package:desktop
# macOS 上的别名，和 package:desktop 走同一条 release 脚本
pnpm package:desktop:dmg
```

- `scripts/release-package.sh` 先检查评估 CLI，检查通过后构建 desktop workspace，再分别部署桌面端和独立 Host 的生产依赖（优先离线，失败时清理各自的目标目录并联网重试一次），然后用本平台的 Electron runtime 组装 portable 归档。脚本会重建根目录 `dist/`，要保留的东西先备份。
- 桌面打包先检查 `artifacts/agent-cli-managed/linux-{arm64,x64}/actspace-agent.tar.gz`。缺少任一份时，macOS 本地更新和手动打包会从当前源码在临时目录生成两份，退出时清理。Linux 默认补到原目录。Windows 需提前把两份包放好。指定 `ACTSPACE_EVALUATION_CLI_ROOT` 时只读该目录，不自动补包。
- 两份包必须非空、内容一致，且归档中能找到启动脚本和 CLI 入口。检查失败会在清理 `dist/` 和构建桌面端前停止。要重新生成，运行 `pnpm package:agent-cli --linux-portable`（Linux 或 macOS）。正式发布仍使用 Linux 工作流生成的包，安装包只放一份。
- Windows 可直接从 PowerShell 运行 `pnpm check:repo`、`pnpm run ci` 和 `pnpm package:desktop`，前提是装了 Git for Windows 且终端能找到 `git.exe`（脚本经 `scripts/run-bash.mjs` 调用）。pnpm 保留了 `ci` 命令，执行仓库脚本要写 `run`。
- Windows ZIP 在独立服务的 `bin` 下带 `rg.exe` 和上游许可证，按 [ripgrep 清单](../scripts/agent-cli/ripgrep-version.json)校验。Windows 的浏览器组件把 `go-winio` 和 `x/sys` 的许可证纳入哈希清单。真实浏览器验收见[助手手册](../browser-bridge/README.md)。
- macOS 上没有 Developer ID 证书时脚本默认不签名，并移除外层 app 继承自 Electron runtime 的签名，避免改了资源后留下失效签名。这只适合本地构建和开发验证；首次打开时系统可能提示无法验证开发者。自用可以设 `ACTSPACE_MAC_ADHOC_SIGN=true` 生成临时签名，它不提供开发者身份背书。
- macOS 产物的外层 bundle 是 `ActSpace.app`，主可执行文件是 `Contents/MacOS/ActSpace`，`Info.plist` 的 `CFBundleExecutable` 同步。
- 设置页「更新 → 本地更新」只服务本地自用：用户选本机源码目录，应用在那里跑 `pnpm install --frozen-lockfile --prefer-offline` 和 `pnpm package:desktop:dmg`，构建默认用临时签名，但不覆盖用户显式给的签名配置。helper 在退出旧 app 前验证新 `.app` 的 bundle 元数据、主可执行文件和签名，替换失败时尝试恢复旧版本。它不拉远程代码、不比版本，不是正式的自动更新。updater 按进程路径解析真实的 `.app` 安装目标，拒绝 `node_modules/electron/dist/Electron.app` 这类开发 runtime；不要只用 `app.isPackaged` 判断是不是本地安装。

发布流程产出桌面应用归档，macOS 另有 `.dmg`。核对单次发布看对应平台的 manifest。远程自动更新没有做。

## 官网部署

官网是 `apps/site` 下的 Astro 静态站点，通过 Netlify 的 Git 集成发布，根目录 `netlify.toml` 是配置入口（构建命令、发布目录、Node 版本都在里面）。不需要 GitHub Actions 上传流程，也不需要把 Netlify token 配到 GitHub。

- **构建**：Base directory 用仓库根目录，不要改成 `apps/site`。Netlify 从仓库根安装依赖，构建时读 `docs/releases/feature-release-notes.md` 与 `docs/roadmap.md`，只发布 `apps/site/dist`。纯静态站点，不需要 Netlify Adapter 或服务端函数。
- **地址**：`SITE_BASE=/` 由配置固定。`SITE_URL` 优先用控制台显式配置的值，没配时用 Netlify 内置的 `URL`（主站地址，不是单次预览地址），供 canonical、sitemap 和 robots 使用。配置文件本身不展开环境变量，回退在构建命令的 shell 里完成。绑定自定义域名后确认 `URL` 是正式主域名，或显式设 `SITE_URL` 后重新部署。
- **缓存**：`netlify.toml` 给 `/_astro/*` 的内容哈希资源设长期缓存，HTML 用默认的重新验证。Astro 本地 preview 不模拟 Netlify 的响应头，上线后要验证缓存头。
- **自动构建**：`main` 上相关源码变更由 Netlify 自动构建发布，`ignore` 规则让纯桌面端变更跳过官网构建。控制台改了域名或环境变量后要手动重新部署。GitHub CI 与 Netlify 部署互相独立。

本地模拟根路径构建（示例地址不是实际官网）：

```sh
SITE_URL=https://example.com SITE_BASE=/ pnpm build:site
```

本地构建通过不代表线上发布已完成。

### GitHub Pages 备用部署

`site-pages.yml` 是手动备用入口，发布到 `https://wakeup-jin.github.io/actspace-agent/`。仓库维护者要在 GitHub 的 **Settings → Pages → Build and deployment → Source** 里选 **GitHub Actions**，工作流代替不了这项设置。它的构建环境（也是 Astro 配置没有显式传入环境变量时的本地默认值）：

```sh
SITE_URL=https://wakeup-jin.github.io SITE_BASE=/actspace-agent pnpm build:site
```

组件内部链接统一经过 base path helper。站点发布与桌面 release 互相独立，官网部署失败不会创建或修改桌面 GitHub Release。

## 改工作流时的规则

1. `repository-checks`（`base-checks.yml`）与各工程 job（`ci.yml`）保持分层，避免仓库卫生与工程构建互相遮蔽失败原因。`base-checks.yml` 不要加路径过滤，`ci.yml` 的 `pull_request` 也不要加（`push: main` 上的 `paths` 不影响 PR），否则必需检查会卡死纯文档 PR。
2. `ci.yml` 新增 job 时要同时加 `needs: changes`、`if: needs.changes.outputs.code == 'true'`，并把它列进 `ci-gate` 的 `needs`。
3. 新增 action 必须固定到 commit SHA，`scripts/check-action-pinning.sh` 拦截浮动 tag。
4. 安装器（dmg 之外的 pkg、Windows 安装器、Linux AppImage / deb）、Windows Authenticode 和远程自动更新都没有做，要做就在 release 流水线上扩展。

## 供应链安全

控制项：依赖变更审查（`actions/dependency-review-action`）、OSV 已知漏洞扫描、release 产物的 SPDX SBOM 和签名 provenance、CodeQL、Dependabot，以及 `scripts/check-action-pinning.sh`（所有 GitHub Actions 必须固定到 commit SHA，出现浮动 tag 时 CI 直接失败）。

限制和前提：

- 依赖变更审查在 `.github/dependency-review-config.yml` 里设了 `warn-only: true`，高风险变更只告警、不阻断；要升级为硬门禁时先移除该配置。它在 public repo 可直接使用，private repo 通常需要 GitHub Advanced Security。
- provenance 指向 `scripts/release-package.sh` 生成的真实 release artifact，但它不等于 Developer ID 代码签名或 notarization。macOS 在发布工作流中缺少 Developer ID 时使用 ad-hoc 临时签名，不能证明开发者身份。手动运行打包脚本时仍须主动开启临时签名。
- OpenSSF Scorecard 默认不启用：等分支保护、release 历史和 SAST 姿态配置完成后再按需加回。

## 三端回归与桌面发布

### 两层回归

- **包测试**：三端的 `build` 任务都跑命令工具和沙箱的五个包。Windows 先用 `scripts/prepare-windows-sandbox.mjs` 和 `scripts/prepare-appcontainer.mjs` 准备 MXC 和 AppContainer 组件，另跑插件加载、会话、Host、Space 和后台任务相关的包。Linux 与 macOS 用固定版本的 nono 跑隔离测试，macOS 另测 Seatbelt。工作流写的 `node-version: 22` 取最新的 22.x；桌面端和 Web 端测试用的 jsdom 要 22.22.2 及以上。
- **MXC 下载**：Windows 沙箱准备脚本默认从 npm 下载固定版本的 MXC，时限 10 分钟。网络慢或重复构建时，可用 `ACTSPACE_MXC_ARCHIVE` 指向该版本的原始 `.tgz`。脚本先检查压缩包的 SHA-512，再解出程序和许可证并检查程序的 SHA-256，缺失或校验不符直接失败。这个设置只用于构建。
- **原生集成**：`node --test scripts/test/platform.test.mjs`，用中文及空格路径测试两次真实进程间的会话恢复、Host 启停、命令取消和资源释放。Windows CI 需要 PowerShell 7 与 Windows PowerShell 5.1；默认会话只注册 `pwsh`，不管有没有装 Git Bash。本地只有 5.1 时验证 Host 回退、输出与取消，明确跳过没装的 7；检测到 7 的程序文件却无法选用时仍然报错。
- **Windows 隔离**：Windows CI 设 `ACTSPACE_TEST_APPCONTAINER=1`，包测试和原生回归都必须成功启动 AppContainer，Windows ZIP 也必须通过同样的原生验收。两种后端都满足所需能力时优先选 MXC，随后另测 AppContainer；两者都不可用时验证沙箱外审批。在支持 PSEC 的设备上另设 `ACTSPACE_TEST_WINDOWS_SANDBOX=1`，强制要求 MXC 可用且真的执行，AppContainer 成功代替不了这项检查。GitHub 托管的 Windows runner 不支持 PSEC，它的结果也不代表 Windows 10 实机结果。
- **真实 Electron**：三端构建任务都设 `ACTSPACE_TEST_DESKTOP=1`，用同一套用例启动真实 Electron，查到输入框可用、预加载桥就绪、会话查询成功、没接住的页面异常写进了 `desktop-v2.log`、退出后没有残留进程。Linux 上再启动一次，核对主进程到输入框可用时加载的代码没有超过 `scripts/startup-budget.json` 的 `desktopMain`（规则见[性能与内存约定](coding-standards/perf-memory-conventions.md)第 10 条）；发布流程校验 Linux 安装包时跑同一套用例。从源码跑时再带着调试端口启动两次，检查[内存采样工具](tools/heap-monitor/README.md)连着主进程和本机服务进程时 app 照常退出；打包后的 app 不给服务进程开调试端口，校验安装包时不跑这两条。
- **Linux 显示环境**：`scripts/ci-linux-desktop.sh` 用 `xvfb-run -a`。在限制非特权用户命名空间的 Ubuntu runner 上，脚本给本次测试的 Electron 加载 AppArmor 规则，允许 Chromium 创建沙箱，退出时卸载。日志只保留测试名、失败环节、平台和复现命令，不上传测试数据目录。

### Browser Bridge 实例回归

Linux 的 `browser-bridge` job 跑协议和 CLI 测试，并交叉编译 Windows、macOS 二进制。`go build` 不编译测试文件。要复现 Windows 原生用例，在 Windows 的 `browser-bridge/` 目录运行 `go test ./apps/cli/...`，覆盖 Chrome 注册逻辑、命名管道、文件权限和共享冲突。注册测试使用临时清单和模拟注册表。

- Windows 上，检查或打开实例记录遇到共享冲突、原子替换遇到共享冲突或拒绝访问时，最多重试 5 次，累计等待 155 毫秒。替换失败保留原记录。
- CLI 在私有记录里保存 PID 和可取得的进程启动标识。端点消失或连接失败后，只有确认进程已退出或 PID 已复用，并复读确认记录未变，才删除该实例的 JSON。暂时无法连接、缺少 PID 或无法确认进程状态时保留记录。Windows、macOS 和 Linux 都会比较可用的启动标识。

### 合并后自动发布

1. 在 PR 里更新 `apps/desktop/package.json` 的版本、`docs/releases/feature-release-notes.md` 中的中文条目和 `scripts/desktop-release-notes.json` 中的英文摘要、日期、目标版本与上一标签。候选版和正式版共用三段数字的目标版本。例如 `0.2.0-rc.1` 对应 `version` 为 `0.2.0`、`previous` 为 `v0.1.0`、`date` 为 `2026-12-14` 的说明，中文条目标题要含独立的 `0.2.0`。
2. PR 的 `changes` 对比合并结果和第一父提交的桌面版本。版本变化时运行 `node scripts/desktop-release.mjs check-notes`，复用正式发布的双语说明校验。更改打包相关文件的 PR 另跑四档成品验证，仅上传各档清单，不使用签名凭据。
3. 合并后，本仓库 `main` 的 `ci.yml` push 运行成功会触发 `release.yml`。发布工作流先核对触发时的 `github.sha` 与 CI 的 `workflow_run.head_sha`。若两者不同，说明 `main` 已前进，本次成功跳过，由新提交的 CI 通过后再触发发布。仅改被 CI 排除的文档不会触发这条路径，此时需等下一次 `main` push CI 通过。
4. 两者一致时，工作流读取 `github.sha` 上的桌面版本。若 `v<version>` 已存在，直接跳过打包和发布。只看标签是否存在，因此即使这次合并没改版本号，尚未打标签的版本也会发布。
5. 工作流核对同一次 CI 的「CI 汇总」与 Windows、macOS、Linux 三项「构建与原生验证」。各任务默认检出 `github.sha`，清单、验收和创建标签均使用该提交。全部成功后自动创建标签并公开 Release。版本含 `-` 时标为 Pre-release，不设为 Latest。其余版本标为 Latest。正式版需在新 PR 中改成例如 `0.2.0`，重新构建并验收四档，禁止改名复用候选包。

### 标签推送与手动运行

推送 `v*` 标签或手动填写 tag 时，标签必须已存在、指向本次提交且与桌面版本一致。通过验收后按同样规则直接公开。手动留空 tag 只演练打包和验证，四档包留在 Actions 三天，不创建标签或 Release。

这两条路径先查询目标 SHA 在 `main` 上最近一次 `ci.yml` push 运行。已有运行必须成功，失败或取消会阻止发布。若仍在运行，等待完成后重试。只有查不到运行时才检出完整历史，确认目标在 `origin/main` 的第一父链上。[检查脚本](../scripts/desktop-release-ci.rb) 沿这条链查找最近通过 push CI 的祖先，逐提交用 `git diff --name-only --no-renames -z` 检查改动，改名的两端都要检查。每个路径都必须被 `ci.yml` 的 `push.paths` 排除。遇到工程输入、无法识别的规则或找不到合格祖先时停止发布。无论使用哪次运行，都要核对 CI 汇总和三端原生验证。修改过滤规则后运行 `ruby scripts/test/desktop-release-ci.test.rb`。

### 验收与公开

- 每档运行 `node scripts/desktop-release.mjs verify`：按清单检查平台、架构、版本、提交和大小，在源码树外解压后用包内的 Electron 和服务重跑原生用例，macOS 另用 `hdiutil verify` 校验 DMG。通过后清单才写入 SHA-256。macOS 短版本只保留三段数字，应用包与清单保留完整版本。
- 发布任务生成来源证明和 SBOM，再运行 `node scripts/desktop-release.mjs notes` 核对四份清单和六个应用包，生成双语说明和校验文件。验收失败即停止。
- 同提交的发布运行按 SHA 串行，最后的发布任务再按标签串行。公开前复查标签和已有 Release，避免竞争或覆盖。只有最后的任务可写入发布和来源证明。`gh release create` 上传全部附件后自动公开。若上传中断，工作流仅清理带有本次运行和尝试编号的未公开记录。自动路径用 `--target` 指定通过 CI 的提交，`GITHUB_TOKEN` 创建的标签不会重复触发标签推送流程。已公开的版本使用新版本号修订，回退前用副本确认数据兼容性。

### 产物

每个公开 Release 提供以下文件和证明。

- `actspace-desktop-darwin-arm64.tar.gz` / `.dmg`、`actspace-desktop-darwin-x64.tar.gz` / `.dmg`：macOS，`.dmg` 里拖 `ActSpace.app` 到 Applications。
- `actspace-desktop-linux-x64.tar.gz`：解压后运行 `./actspace`。
- `actspace-desktop-windows-x64.zip`：解压后运行 `ActSpace.exe`。portable 布局，没有安装器、图标和 Authenticode 签名，首次运行 SmartScreen 会提示。沙箱组件在 `resources/app/sandbox-components/win32-x64`，实际隔离能力由执行主机探测。`resources/app/node_modules` 用 pnpm 的 `node-linker=hoisted` 平铺：zip 装不下 pnpm 默认布局里的 junction，归档工具跟着 junction 走还会在循环依赖里无限递归。
- `release-manifest.json`：四个平台的 manifest 合成一份，每个平台标明 archive / dmg 大小、`signed`、`notarized`、`signature`、`packaging`。`signature: "ad-hoc"` 代表本地临时签名，不是 Developer ID 分发签名。
- `sbom.spdx.json` 为 SPDX SBOM，`SHA256SUMS` 覆盖六个应用包、合并清单和 SBOM。
- 每个 archive / dmg / zip 还有一份 GitHub artifact attestation（build provenance），在 Release 页或 `gh attestation verify` 里看。

本地 `pnpm package:desktop` 产出本平台的那一份，manifest 名为 `release-manifest-<platform>-<arch>.json`。从 manifest 的 `signature`、`signed` 和 `notarized` 确认实际签名与公证状态。

### Runner

| 平台 | runner | 说明 |
|---|---|---|
| macOS arm64 | `macos-latest` | Apple Silicon 镜像 |
| macOS x64 | `macos-15-intel` | GitHub 为 public 仓库保留的免费 Intel 标准 runner；`macos-*-large` 是付费 larger runner，不要用 |
| Linux x64 | `ubuntu-latest` | |
| Windows x64 | `windows-latest` | 用 Git Bash 跑同一份 `release-package.sh` |

产物支持的最低系统随 Electron 走（Electron 45 要求 macOS 13+、64 位的 Windows 10+）。原生 CI 使用一个 macOS runner，发布工作流使用两个，额度与其他工作流共享。

发布工作流里 macOS 与 Windows 的打包任务不恢复 pnpm store：在这两个平台上恢复它的耗时和冷安装接近。判断缓存是否命中看那次运行的步骤日志。

## 可选 macOS 签名接口

release 脚本默认不要求证书；只有显式提供环境变量时才启用 Developer ID 签名或 notarization：

- `ACTSPACE_MAC_CODESIGN_IDENTITY`：Developer ID Application 证书名称。存在时脚本会执行 `codesign --options runtime --timestamp`。
- `ACTSPACE_MAC_NOTARIZE=true`：启用 notarization；需要同时提供 Developer ID 签名。
- `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`：notarytool 所需凭据。
- `ACTSPACE_MAC_ADHOC_SIGN=true`：显式启用 ad-hoc signing；脚本会对 Electron 内置组件、主可执行文件与外层应用做临时签名。这不是 Developer ID 分发签名，不提供开发者身份背书，也不等同于 notarization。
