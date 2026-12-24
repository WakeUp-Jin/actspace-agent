# CI/CD 说明

常驻 CI 分成仓库基础门禁和 workspace 工程门禁两层；release 流水线产出真实桌面应用 archive。

## 费用前提

仓库是 public。按 [GitHub Actions 计费规则](https://docs.github.com/en/billing/concepts/product-billing/github-actions)，public 仓库使用标准 GitHub 托管 runner（`ubuntu-*`、`windows-*`、`macos-*`）不计费、不占 Free 计划的包含额度，也没有分钟数上限；「每月 2000 分钟、macOS 按 10 倍计」只对 private 仓库生效。Dependabot 与 CodeQL 的运行同样免费。两个仍要留意的点：

- 不要使用 larger runner（如 `ubuntu-latest-4-cores`），public 仓库也收费。
- Actions artifact 存储（Free 计划 500 MB，与 Packages 共享）不随 public 豁免。工作流内部的 artifact 只保留几天；发布产物挂到 GitHub Release，Release assets 不计入 Actions 存储。

下面的触发条件、路径过滤和并发取消都不是为了省钱，而是为了缩短 PR 反馈时间、避免队列里堆积无意义的运行。

## 当前包含的内容

| 工作流 | 触发 | 内容 |
|---|---|---|
| `base-checks.yml` | `pull_request`（**不带路径过滤**）、`push: main`、手动 | `repository-checks`（`scripts/ci.sh` + markdownlint）。每个 PR 都会产生这个 check，是 `main` ruleset 的 required status check。 |
| `guard-data.yml` | 每个 PR（**不带路径过滤**），加、去标签时也触发 | `guard-data`（「守卫数据检查」）：把 PR 合并后的守卫数据、检查脚本里的例外名单、检查入口和 `perf-allow` 注释和目标分支比，有放宽就失败并列出放宽了什么；维护者加上 `允许放宽守卫` 标签后通过。见[守卫数据检查](#守卫数据检查)。 |
| `ci.yml` | 每个 PR、涉及工程输入的 main push、手动 | `changes` 判断改动，PR 改桌面版本时预检双语说明。Linux 保留 lint、类型、脚本、包、桌面、桌面端浏览器回归、官网与 Browser Bridge 全量检查。`build` 由三端并行构建并运行原生回归，`ci-gate` 汇总。 |
| `ci-rerun.yml` | 每次 `ci.yml` 的运行结束（`workflow_run`）、手动 | 「CI 自动重跑」：CI 失败的原因只有「作业没分到 runner」时重跑失败的作业，同一次运行最多重跑 3 次。CI 成功或被取消时不起 runner。手动运行只判断、不重跑。见[没分到 runner 时自动重跑](#没分到-runner-时自动重跑)。 |
| `agent-cli-binaries.yml` | `pull_request` 改到 CLI / packages / 打包脚本或它跑的测试时、手动 | 在 CLI 支持的最低 Node 大版本上跑两个并行 job：`managed-esm`（构建并校验 managed package，artifact 保留 3 天）、`process-tests`（CLI 进程级测试，跑的是 workspace 里的 `apps/cli/dist/cli.js`，不读打出来的包）。 |
| `supply-chain-security.yml` | `pull_request` 改到依赖清单 / lockfile / patches 时（`docs/**` 下的原型 `package.json` 不算）、每周一定时、手动 | 依赖变更审查（仅 PR）、OSV 扫描。 |
| `codeql.yml` | `push: main`、`pull_request`（均忽略纯文档路径和 issue 模板）、每周一定时、手动 | CodeQL `javascript-typescript` 与 `actions` 两种语言，`security-and-quality` 查询集；忽略测试、fixture、dist、生成文件和 `scripts/acceptance/**`（`.github/codeql/codeql-config.yml`）。不要在仓库设置里同时开启 CodeQL default setup。本地复现：用 [CodeQL CLI](https://github.com/github/codeql-action/releases) `database create --language=javascript-typescript --codescanning-config=.github/codeql/codeql-config.yml` 建库后 `database analyze --format=sarif-latest`，结果与 GitHub 一致。 |
| `release.yml` | 本仓库 main push CI 成功、推送 `v*` 标签、手动、改动打包相关文件的 PR | 合并后自动发布未打标签的桌面版本。四档验收通过后直接公开，带后缀的版本标为 Pre-release。PR 和空标签手动运行仅演练。 |
| `site-pages.yml` | 手动 | GitHub Pages 备用部署，不随 `main` 自动发布。 |
| `coverage.yml` | 每周一定时、手动、`pull_request` 改到这个文件或 `scripts/test-coverage.mjs` 时 | 各包的测试带着覆盖率跑一遍（`pnpm test:coverage`），合计和各包的表写进运行的摘要页，每个文件的数字作为附件留 30 天。只出报告，不设门槛，不是必需检查；有用例没过只提醒，报告出不来才失败。跑一次约 36 分钟，占一个 runner。 |

`netlify.toml` 是官网默认部署配置；在 Netlify 连接 GitHub 后由 Netlify 构建并发布 `apps/site`，不走 Actions。

所有 PR 触发的工作流都带 `concurrency` 组并 `cancel-in-progress`，同一个 PR 连续推送只保留最后一次。`ci.yml` 在 `main` 上也一样：按分支分组，新的 push 取消旧提交还没跑完的运行，避免连着合并时旧运行占满 runner。`main` 上每次都跑全部 job，发布只认最新提交，所以最终代码不会漏测；红了不能直接看出是哪次合并引起的，要定位就在本地按合并提交二分。被取消的提交不能直接打标签发布（见「桌面发布」），要发就对它重跑一次 CI。`codeql.yml`、`base-checks.yml` 在 `main` 上不取消，按提交（`github.sha`）分组，不能按分支分组：同一组只允许一个在跑、一个排队，前一次没跑完又连推两次时，中间那次会在排队阶段被后一次顶掉，那个提交就没有完整的运行。需要 pnpm 的 job 统一用 `pnpm/action-setup`（读根 `package.json` 的 `packageManager`）加 `actions/setup-node` 的 `cache: pnpm`，store 命中时 `pnpm install` 约 20 秒；`release.yml` 的 macOS / Windows job 例外，见下文「桌面发布」。

三端构建矩阵复用原 Linux 构建，并新增 macOS 和 Windows 各一个 job。代码 PR 共有十四个工程 job，另有变更范围与汇总。账户并发额度由全部工作流和仓库共享，高峰时部分平台会排队，见 [Actions 限制](https://docs.github.com/en/actions/reference/limits)。

`ci.yml` 里需要 workspace 产物的六类 job（`lint-typecheck`、`test-process`、`test-packages` 两片、`test-desktop` 三片、`browser-regression`、`visual-a11y`，共九个）共用 `.github/actions/setup-workspace`：装 pnpm / Node、`pnpm install`，再用 `actions/cache` 恢复 `packages/*/*/dist`（含 `tsc -b` 的 `.tsbuildinfo`；不能写 `packages/**/dist`，`**` 会跟进 `node_modules` 里的符号链接匹配上万个第三方 `dist`）。随后各 job 跑 `pnpm build:deps`——即 desktop 的 `build:deps:dev`：`tsc -b tsconfig.desktop-deps.json` 按项目引用图编全部 packages，再补 client / agent-host 的 esbuild 包、english-learning 的 prompts 和 runtime 的默认 harness、`plugin-sources` / `package-sources` 源码副本与 `plugin-types` 类型声明。这些资源必须每次生成，不能只依赖缓存里已有的目录。缓存 key 带 commit SHA、`restore-keys` 退到同一 lockfile 下最近一次的产物，所以 `tsc -b` 只重编源码变了的包（冷 10 s 级、热 1 s 级）；PR 分支能读到 `main` 和自己之前推送的缓存。手动 `workflow_dispatch` 不恢复缓存，用来强制全量构建。这些 job 互不 `needs`，总时长取最长的那个。

markdownlint 的规则在 `.markdownlint.json`，扫描范围在 `.markdownlint-cli2.jsonc`：第三方 skill 原文（`.agents/skills/**`）、已完成的 history 和测试 fixture 不扫；纯排版类规则（空行、列表周围空行、表格对齐、代码块语言等）关闭，只保留会影响渲染或链接正确性的规则（表格列数、标题层级、重复的兄弟标题、图片 alt、文件末尾换行等）。本地复现用 `npx -y markdownlint-cli2@0.20.0 "**/*.md"`。

### 哪些 check 可以设为必需

`main` 的 ruleset 里能设为 required status check 的只有三个，它们所在的工作流都不带路径过滤，每个 PR 都会报告：

- `仓库基础检查`（`base-checks.yml` 的 `repository-checks`）：已经是必需检查。
- `CI 汇总`（`ci.yml` 的 `ci-gate`）汇集全部工程 job。失败或取消会阻止通过。代码改动还要求三端都返回成功回执。普通文档 PR 可按 `changes` 跳过工程 job。先让检查在 PR 上出现，再由获授权的维护者在 **Settings › Rules › Rulesets › main › Require status checks to pass** 中同时要求上述两项。用临时 PR 验证单端断言失败时无法合并，修复后转绿。仅改工作流无法修改远端规则。
- `守卫数据检查`（`guard-data.yml` 的 `guard-data`）：几秒跑完（不装依赖）。设为必需之前，它失败只是 PR 上的一个红叉，不挡合并。

`lint-typecheck`、`test-*`、`browser-regression`、`visual-a11y`、`build`、`site`、`browser-bridge` 这些 job 自己不要设为必需：纯文档 PR 会跳过它们。分片 job 的 check 名还带片号（`包测试 (1/2)`、`桌面端测试 (2/3)`），改片数就改了名字，也不适合登记成必需检查。GitHub 把 job 级 `if` 跳过的必需 check 当作通过，但把「工作流因为 `paths` / `paths-ignore` 根本没触发」的必需 check 一直显示为 Expected 并卡住合并，所以 CodeQL、`agent-cli-binaries.yml`、`supply-chain-security.yml` 这类仍带工作流级路径过滤的 job 也不能设为必需。

历史上 `repository-checks` 曾放在 `ci.yml`、并有一份路径互补的 `docs.yml`，两者都带工作流级路径过滤、任一设为必需都会卡死另一类 PR，所以拆成了独立的 `base-checks.yml`；`ci.yml` 当时保留 `paths-ignore`，工程 job 因此一直不是必需检查，2026-11-10 把 PR 上的过滤改成了 `changes` job 里的判断。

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

仓库根的 `CODEOWNERS` 把所有文件的所有者写成仓库维护者 `@WakeUp-Jin`。它现在只起一个作用：别的账号（包括 Dependabot）提的 PR，GitHub 会自动请维护者评审。

`main` 的 ruleset 要求至少一个批准，没有打开 **Require review from Code Owners**。打开它也约束不到 Agent 提的 PR：这些 PR 用的是维护者自己的账号，GitHub 不允许批准自己提的 PR，它们都是维护者绕过评审规则合并的。绕过时必需检查也不拦，红着的 PR 合得进去，见 `docs/exec-plans/tech-debt-tracker.md` 的「CI / 合并闸门」。所以「放宽守卫数据要维护者同意」不能靠代码所有者评审来强制，见 `docs/exec-plans/tech-debt-tracker.md` 的「守卫 / 放宽要同意」。

### 路径过滤

只改文档的 PR 和 `main` 上只改文档的 push 都不跑工程 job，两边用的是同一套规则，写在 `ci.yml` 的两个地方：

- **PR**：工作流照常触发，`changes` job 检出 merge commit（`fetch-depth: 2`），用 `git diff --name-only --no-renames -z HEAD^1 HEAD` 列出改动文件，逐个过一遍 `case`。没有一个文件会被 CI 读取时输出 `code=false`，十四个工程 job 的 `if: needs.changes.outputs.code == 'true'` 随之跳过，只剩 `变更范围` 和 `CI 汇总` 两个几秒钟的 job。工程 job 因此比原来晚十几秒开始（等 `changes` 跑完）。
- **`push: main`**：工作流级的 `paths`，只改文档的 push 整个不触发。触发了的 push 和手动运行在 `changes` 里不再判断，全部照跑。

两处的规则要一起改。`paths` 按顺序求值、后面的覆盖前面的，分三段（`case` 取第一个匹配的分支，所以顺序反过来写）：

1. `'**'` 先全选。
2. 排除没有任何 job 会读的文档：`docs/**`、各目录的 `README.md`、仓库根的 `*.md`、`.agents/**/*.md`、`apps/site/*.md`、`browser-bridge/docs/**`、`browser-bridge/skill/SKILL.md`、issue 与 PR 模板。
3. 把 `docs/` 里被构建或检查读取的文件加回来：`docs/roadmap.md` 和 `docs/releases/feature-release-notes.md`（官网的开发计划页和更新日志页）、`docs/design-docs/browser/agent-browser-use-command-surface.md`（`pnpm check:browser`）、`docs/design-docs/agent-plugin-runtime/agent-contract-matrix.generated.md`（`pnpm run gen:contract-matrix --check`）。

别处的 Markdown 不排除：官网内容（`apps/site/src/content/**`）、内置 skill、prompt 和测试夹具是构建和测试的输入，改了要跑 CI。维护时注意三点：

- 让某个 job 读 `docs/` 下的新文件时，要把它加到 `push.paths` 的第 3 段和 `changes` 里 `case` 的开头，否则只改它的提交不会跑 CI。
- `main` 上只改文档的提交没有 `ci.yml` 的运行（`仓库基础检查` 照常跑）。发布时按[标签推送与手动运行](#标签推送与手动运行)核对祖先提交和完整改动。
- GitHub 的 `paths` 只取 diff 的前 300 个文件做匹配。一次 push 到 `main` 超过 300 个文件、排在前面的 300 个又全是被排除的文档时，工作流不会触发，要到 Actions 页手动运行 `CI`。手动运行可验证工程，但不能代替发布所需的 main push CI。PR 和发布回退用本地 `git diff`，没有这个上限。

PR 上看的是整个 PR 相对目标分支的 diff，不是最后一次推送：PR 里只要有一个提交改了代码，之后每次推送都会跑工程 job，哪怕那次只改文档。

### 守卫数据检查

`scripts/` 下各项检查的存量基线、测试清单、规模测试清单、性能守卫清单和启动预算统称守卫数据：文件名是 `*-baseline.json`、`*-manifest.json`、`*-coverage.json`、`*-budget.json` 的，以及 `perf-guards.json`。它们记的是现在允许的例外和上限，只能收紧：往松的方向改一处，对应的检查就少管一处，而那项检查自己照样通过。所以 `guard-data.yml` 在每个 PR 上另外比一次（`scripts/check-guard-data.mjs`）：拿合并后的结果和目标分支比，有放宽就失败，日志里列出每一处，同样的内容也作为批注挂在这次运行上。

| 数据 | 算放宽的改动 |
|---|---|
| 计数基线（`hot-path-reads-baseline.json`、`native-button-baseline.json`、`spacing-literal-baseline.json`） | 某个文件的数变大，或多出一个文件 |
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

`.github/dependabot.yml` 每周一开一批更新 PR：npm 按「开发依赖的 minor/patch」「运行时依赖的 minor/patch」各合成一个 PR，运行时依赖的 major 单独开 PR 逐个评估，上限 5 个；GitHub Actions 与 Go module 各合成一个 PR。「开发依赖」指整个工作区里只写在 `devDependencies` 的包：除了工具链，还有桌面端渲染端的库（Markdown 渲染、代码编辑器、图表等）。它们的代码由 Vite 打进页面、随应用发布，只是不装进安装包的 `node_modules`，所以这一组的 PR 里也有随应用发布的更新。Dependabot 对 SHA pin 的 action 会同时更新 SHA 和版本注释，不会破坏 `check-action-pinning.sh`。四类依赖被排除在自动更新之外：由 `pnpm.overrides` 钉死的 `@deepseek-ai/cordis*` 和 `katex`（`rehype-katex` / `mermaid` 各自声明的范围由 overrides 统一到一个版本），带 `patches/` 补丁的 `@earendil-works/pi-ai`，以及 `playwright-core`（它的版本决定截图比对用哪个 Chromium，见下文的 `visual-a11y`）——它们的升级必须连 overrides、补丁或截图基线一起手动改。截图比对用的两套字体（`@fontsource-variable/*`）和 `axe-core` 照常自动升级：字形变了或 axe 多了规则，那个 PR 的 `visual-a11y` 会失败，按它的输出换基线或处理新报的问题。`typescript`、`vitest`、`vite`、`@types/node`、`@vitejs/plugin-react` 的版本只在 `pnpm-workspace.yaml` 的 `catalog:` 里，各包写 `catalog:`；升级这五个只改那一处再 `pnpm install`，`scripts/check-package-boundaries.mjs` 会拒绝在包里直接写版本号。

### 在 GitHub 上重新启用

工作流在 GitHub 上被手动停用后，改文件不会自动恢复。合并本次改动后，到仓库的 **Actions** 页左侧找到 `CI`、`供应链安全`、`发布`，在各自页面点 **Enable workflow**；新文件 `base-checks.yml`、`codeql.yml` 和 `dependabot.yml` 合入即生效。CodeQL 的结果出现在 **Security › Code scanning**。

当前根命令还包括：

- `pnpm dev`
- `pnpm build`（= desktop 构建 + `pnpm build:cli-web`）
- `pnpm build:cli-web`（CLI、Web 及其依赖里 desktop 构建没覆盖的包）
- `pnpm lint`
- `pnpm build:deps`
- `pnpm typecheck`
- `pnpm test` 由 `scripts/run-tests.mjs` 跑三样：`test:scripts` 里的各条 `check:*`、`scripts/test/` 下的测试、每个包的 `test`。先跑完前两样再跑各包，进程级测试不和包测试抢 CPU。任一单元失败仍继续其余测试，最后汇总失败并以 1 退出。
  - 默认精简输出：每个单元的完整输出写进 `logs/test/last/<单元>.log`，各单元的耗时写进同目录的 `timings.txt`，终端只留失败单元的摘录、重跑命令和一行汇总。`--verbose` 原样输出，跑的内容相同。
  - `pnpm test:changed` 只跑改动影响到的范围，`pnpm test <包名|包目录|测试文件>` 只跑点名的，`--list` 只列出会跑什么。什么时候用哪个见[测试策略](design-docs/agent-plugin-runtime/agent-testing.md)的「默认验证顺序」。
  - `pnpm test:coverage [包名]` 带着覆盖率跑 Vitest 包的测试，只出报告，写在 `logs/coverage/`。数字怎么读见[测试策略](design-docs/agent-plugin-runtime/agent-testing.md)的「覆盖率」。
  - Windows 默认按文件串行跑进程测试，`ACTSPACE_SCRIPT_TEST_CONCURRENCY` 正整数可覆盖。包和 Vitest 文件也按顺序执行，真实 Host、Git 和 PowerShell 夹具的默认用例和钩子时限分别为 90 秒和 120 秒，保留用例自定义时限。`promo-video` 的 Node 测试不带这些 Vitest 参数。需要 Git for Windows 提供的 Bash 与 OpenSSL。
  - Windows 的 Host 与 CLI 进程测试为冷启动额外留出 20 秒。Node 在 Windows 上调用 `child.kill("SIGINT")` 会强制结束进程。CLI 中断测试用仅测试加载的 IPC 夹具递交 SIGINT，检查正常收尾和二次中断。控制台实际按下 Ctrl+C 的行为单独实测。
  - 其他平台同时跑的包数乘以每个包的 Vitest worker 数不超过 CPU 数：4 核是 2 个包、各 2 个 worker，8 核以上是 4 个包；只跑一个包时它用全部的核。超过了，`@actspace/runtime` 里启动 Host 的用例会因为抢不到 CPU 撞时限，报出和改动无关的失败。CI 不走这个入口，各个 job 自己分片（见下文），所以 `test:scripts` 和各包的 `test` 脚本要保持能单独运行。
- `pnpm package:desktop`
- `pnpm dev:site`
- `pnpm dev:web`
- `pnpm build:web`
- `pnpm check:site`
- `pnpm test:site`
- `pnpm build:site`
- `pnpm run ci`
- `pnpm repo:stats`

## 本地 Pre-Push

运行 `pnpm hooks:install` 会把当前 clone 的 `core.hooksPath` 指向仓库内 `.githooks/`。之后每次从该 clone 执行 `git push` 时，`.githooks/pre-push` 会依次：

1. 运行密钥扫描。
2. 输出当前 Git 已跟踪文件的仓库统计。

仓库统计包含不含测试文件的源代码文件数与物理行数、`docs/**/*.md` 文件数与非空白 Unicode 字符数，以及常见 `test` / `spec` 命名的测试文件数。统计本身不设置阈值；数字变化不会阻止 push，只有扫描或统计脚本执行失败时才会中止。

## 当前现状说明

- `scripts/ci.sh` 当前只做仓库级基础检查：
  - docs 骨架、active 计划登记（完成的计划要删除，不留 `completed/` 归档）与 current truth zone 校验；current truth zone 会拒绝已删除 v1 路径、已丢弃 active 入口和相对 Markdown 断链
  - repo hygiene
  - GitHub Actions pinning
  - 桌面主进程和 preload 的运行时引用检查。除 Node 内置模块和 Electron 外，裸模块必须在桌面的生产依赖中声明。反过来，桌面的生产依赖里的每个包也必须被主进程或 preload 引用：`pnpm deploy --prod` 会把生产依赖整包装进安装包，而渲染端的库已经由 Vite 打进 `dist`，所以只有渲染端用的包写在 `devDependencies`。打包裁剪后还会从编译文件逐个解析引用，拒绝缺失入口和指向包外的路径。
  - shell 脚本语法检查
- `.github/workflows/base-checks.yml` 的 `repository-checks` 用 Node 22（至少 22.15：内置的 TypeScript 转换和同步的模块加载钩子）和 ripgrep 跑 `scripts/ci.sh` 与 markdownlint，无需安装工作区依赖，也不构建。要读代码的两项都直接读 TypeScript 源码：桌面端主进程和 preload 的依赖归属（`check-desktop-runtime.mjs`），包 README 的类别、默认两列对照插件清单（`check-docs.sh` 里的 `check-package-readmes.mjs`，读法见 [packages/README.md](../packages/README.md) 第 5 节）。
- 需要 `rg` 的 job（`repository-checks`、`test-process`、`test-packages`、`test-desktop`）统一用仓库内 composite action `.github/actions/install-ripgrep`：从 ripgrep GitHub Release 下载固定版本的 Linux musl 静态包、校验 sha256 后装到 `/usr/local/bin`。不走 apt，因为 runner 上 `archive.ubuntu.com` 会偶发 DNS 解析失败；升级版本时同时改 action 里的 `RG_VERSION` 与 `RG_SHA256`。
- `.github/workflows/ci.yml` 中的工程 job 都从 `pnpm install --frozen-lockfile` 开始，然后各自执行：
  - `lint-typecheck`：`pnpm check:desktop-build-graph`（必须排在 `build:deps` 之前，因为后者会重新生成 `tsconfig.build.json`）、`pnpm run gen:contract-matrix --check`、`pnpm lint`、`pnpm typecheck`。改到契约矩阵读取的声明（Runtime 事件、服务、plugin manifest、composition、`package.json` 的 exports 与依赖）时要先跑 `pnpm run gen:contract-matrix` 并提交结果，否则这一步会报 stale；只改注释或声明以外的代码不用重新生成。`pnpm typecheck` = `build:deps`（`tsc -b` 本身就是对全部 packages 的类型检查）+ 只对 apps 跑 `tsc --noEmit`（`packages/` 下每个包都在 `tsconfig.desktop-deps.json` 的引用图里；新增图外的包时要把它加进这条 filter）。`pnpm lint` 只在 error 级诊断上失败，规则与分层见 `docs/coding-standards/lint-conventions.md`。
  - `test-process`：装 ripgrep、`pnpm build:deps`（含 CLI）、`pnpm --filter @actspace/desktop build:electron`、`ruby scripts/test/desktop-release-ci.test.rb`、`pnpm test:scripts`。桌面转发和 Space 重启测试要导入 `apps/desktop/dist-electron/main` 下的模块。`test:scripts` 先跑一串 `check:*`（列在根 `package.json` 的 `test:scripts` 里，其中 `check:test-suite` 拦「写了但没跑」的测试，`check:perf-guards` 拦被删掉或跳过的性能守卫测试，`check:packages` 拦包边界、插件清单和过期的生成文件：`cordis.yml`、CLI 的恢复清单、共享模块名单、actspace-docs 的生成页），再由 `scripts/run-script-tests.mjs` 用一次 `node --test` 并行跑 `scripts/test/*.test.mjs`（含直接 spawn `apps/cli/dist/cli.js` 的进程级测试，以及会把 Host 启动一次、把渲染端和 Web 各构建一次的启动预算测试：Host 启动时加载的代码、两个前端的首屏 JS 和 CSS 超过 `scripts/startup-budget.json` 的上限就失败，规则见[性能与内存约定](coding-standards/perf-memory-conventions.md)第 10 条）；新增的测试文件自动包含在内，不用登记到 `package.json`。`agent-cli-process` 和 `agent-cli-safety` 两个文件不在这里跑，由 `agent-cli-binaries.yml` 负责。各个 `test:*` 脚本仍可单独运行。
  - `test-packages`：两个分片，各自装 ripgrep（`tool-fs-search` 的测试调真实 `rg`）、`pnpm build:deps`，再跑 `pnpm -r --no-sort --if-present <filters> test`。第 1 片是 `packages/core/**`、`packages/context/**` 和 `apps/*`（不含 desktop），第 2 片是其余全部；两片的 `--filter` 由 `ci.yml` 里同一份目录清单生成，一正一反，所以新增的包目录不用登记，自动落在第 2 片。测试只读 `build:deps` 的产物，包之间没有先后依赖，`--no-sort` 让 pnpm 不必按依赖拓扑一批一批地等。第 2 片用 `--workspace-concurrency=2` 同时跑两个包，每个包再用 `--maxWorkers 2` 限制 Vitest 并发。这样在 4 核 runner 上最多有 4 个测试 worker 同时工作，减少进程启动与临时文件读写争用。第 1 片沿用默认并发。2026-11-13 定下这一点时，它的时间集中在 `apps/cli`、`apps/web`、`packages/core/runtime` 三个各要 20 s 上下的包上，只开 2 个时它们排成两条队，测试步骤从 50 s 涨到 74 s。这个差别在本地 4 核机器上测不出来（33 s 对 35 s），调并发要看 CI 上的步骤时间。到 2026-12-19，`runtime` 的测试已经要 360 s、`apps/cli` 要 181 s，这一片整个 job 约 8 分钟。2026-12-22 重新量，这两个包是 179 s 和 99 s，这一片的测试步骤 227 s、整个 job 约 5 分钟；第 2 片的测试步骤 253 s，其中 `plugin-manager` 一个包 192 s。现在慢在哪和后续动作见[技术债](exec-plans/tech-debt-tracker.md)的「测试套件遗留」。只带排除式 `--filter` 时 pnpm 会把 workspace 根也选进来，根的 `test` 会递归回 `pnpm -r test`，所以要一并排除。
  - `test-desktop`：三个分片，`pnpm build:deps` 后 `vitest run --shard=N/3`，片数只由 `ci.yml` 的 matrix 决定。desktop 的 vitest 配置分成三个 project：`main`（主进程，node）、`renderer`（要 DOM 的，jsdom：`.test.tsx`，加上第一行写了 `// @vitest-environment jsdom` 的 `.test.ts`）和 `renderer-logic`（其余的 `.test.ts`，node，不起 jsdom），`vitest run src/main` 这类路径过滤照常可用。`main` 用 `src/main/test/setup.ts`，只隔离 git 配置；renderer 的两个 project 共用 `src/renderer/test/setup.ts`，它接报错守卫，有 DOM 时再加载 `setup-dom.ts`（jest-dom、React、Radix 和 mock bridge）。`setupFiles` 不要提回配置的根上，否则 main 的每个测试文件都会加载一遍 renderer 的 setup，比跑用例本身还慢。`renderer` 跑在 vmForks 池里，`main` 和 `renderer-logic` 是默认的 forks：vmForks 让一个 worker 进程接着跑多个测试文件，每个文件一个新的 vm 上下文，React 和 jsdom 不用每个文件重新加载。要 DOM 的 `.test.ts` 和 `.test.tsx` 放在同一个 project 里，就是为了都跑在这个池里。配置根上的 `vmMemoryLimit: "800MB"` 让 worker 的堆超过这个数时换一个新的；这一项 Vitest 只读配置根上的，不设的话默认是总内存除以 worker 数（16 GB、3 个 worker 时约 5.3 GB），比 Node 的堆上限还高，等不到换新。2026-12-22 在 4 核机器上、转译缓存是空的时，桌面端一遍从约 227 秒降到约 133 秒，各进程常驻内存合计的峰值从约 2.2 GB 涨到约 3.3 GB；CI 的每一片同样是 3 个 worker、同一个上限，没有在 runner 上量过。vm 池和 forks 池在写用例时的差别见[Preload bridge 与 Mock 规范](design-docs/frontend/front-preload-bridge与mock规范.md) §8；怀疑是文件之间互相影响时，命令行加 `--pool=forks` 回到每个文件一个进程。三个 project 共用一个 Vite server，转译结果按 Vite 环境分：jsdom 的测试用 `client`，node 的用 `ssr`，所以 `main` 和 `renderer-logic` 共用一份，同一个模块在 `renderer` 里另转译一遍。vitest 按文件路径的哈希分片，不看耗时也不看 project，各片文件数相同但时长不等；每一片里先跑完一个 project 再跑下一个，按名字排（`main`、`renderer`、`renderer-logic`）。改片数会换掉每一片里第一个打开设置页、轨迹视图这类 `React.lazy` 页面的用例：整棵懒加载树的冷转译只由这一片里第一个加载它的用例承担，而且落在它那一次 `findBy*` 等待里，默认的 1 s 在慢 runner 上不够。从两片加到三片时有三条用例因此变成「第一个」，它们的等待已放宽到 10 s（`workbench-responsive`、`host-feedback`、`conversation-view-tooltip` 三个测试文件）；再改片数前先按 `docs/learnings/2026-11/vitest-shard-count-moves-lazy-cold-load.md` 的办法找出新的「第一个」。2026-12-21 加 `renderer-logic` 这个 project 时按这个办法比过（三片，改前改后各两轮）：换片的只有一个主进程测试文件，要 DOM 的文件在各片里的先后不变；共有的、跑了的 4030 条用例里变慢 150 ms 以上的两条都不是 `findBy*` 的等待，一条是 `conversation-turns.test.ts` 在用例里 `import()` 一个模块（106 → 379 ms，这个模块的依赖在 `renderer-logic` 里要重新转译，上限是用例的 5 s），一条是 `session-ipc-budget.test.tsx` 打开 2000 条事件的会话（4.3 → 4.5 s，上限 30 s）。2026-12-22 `renderer` 换到 vmForks 池时又比了一遍（三片，forks 和 vmForks 各两轮，每次都先删掉结果缓存和落盘的转译缓存）：没有文件换片，4157 条用例的名字和结果都一样，变快 150 ms 以上的 123 条，变慢 150 ms 以上的只有 `chat-markdown-throttle.test.tsx` 的「run7 最长回复」一条（2.1 → 2.4 s，上限 30 s），它是逐帧回放一条长回复，不是 `findBy*` 的等待；限到两个核、3 个 worker 把 vmForks 的三片再跑一遍也都通过。Vitest 5 默认把转译结果存在仓库根目录的 `node_modules/.vitest-cache`，CI 每次装完依赖都是空的，本机第二次跑起不用再转译：在本机做这种比较、量「冷」的用时之前要先删掉它，见[测试策略](design-docs/agent-plugin-runtime/agent-testing.md)的「默认验证顺序」。`Test` 步骤设了 `ACTSPACE_TEST_SSH=1`：分到 `scripts/test/desktop-service/remote-host-ssh.test.ts` 的那一片会起一个隔离的真实 sshd 测 SSH 隧道，sshd 是 runner 镜像预装的。
  - `test-process`、`test-packages`、`test-desktop` 的 Test 步骤都经 `node scripts/run-with-clean-tmp.mjs <命令>` 跑：它建一个空目录设成 `TMPDIR`，命令成功后这个目录里还剩东西就让步骤失败，并按前缀列出剩了什么。测试建的临时目录要自己删，规则见[测试策略](design-docs/agent-plugin-runtime/agent-testing.md)的「Fixture 规则」。工具自己放的不算：以点开头的文件，和 Node 的编译缓存目录 `node-compile-cache`；命令本身失败时不检查。`build` 在三个系统上跑的那些测试没有经过它，本地的 `pnpm test` 也没有，要在本地查就把命令同样包一层。
  - `browser-regression`（「桌面端浏览器回归」）：`pnpm build:deps` 后依次跑 desktop 的 `test:conversation-scroll`、`test:composer-palette-layout`、`test:file-grant-scope-layout`、`test:control-bounds`。jsdom 不做布局也不算颜色，滚动位移、弹层有没有出视口、文字有没有被裁、可点区域有多大、描边对底色的对比度只有真实浏览器能量出来，各脚本查什么见[前端验证约定](FRONTEND_VERIFICATION.md)。脚本各自起一个 Vite 开发服务器（所以要先有 `build:deps` 的产物：渲染端经 `exports` 读 `@actspace/client` 等包的 `dist`），用 `playwright-core`（desktop 的 `devDependencies`，只有驱动库）打开 runner 镜像预装的 Chrome（`channel: "chrome"`），不下载 Playwright 自带的浏览器，也不需要 xvfb。四步互不依赖，前一步失败后面照跑，一次运行看到全部失败。Chrome 跟着 runner 镜像更新，和 Electron 内置的 Chromium 不是同一个版本：脚本和被测代码都没改而结果变了，先看 `Report Chrome version` 这一步打印的版本号。2026-12-22 在 4 核 Linux 机器上，Vite 的依赖缓存是冷的时四步合计约 1 分钟（各约 26、11、6、19 秒）。它们不启动 Electron，不经过 preload 和 IPC，真实窗口的启动由 `build` 里的 `ACTSPACE_TEST_DESKTOP=1` 用例负责。
  - `build` 在 Linux、macOS、Windows 并行构建 desktop、CLI 与 Web。仅 Linux 在 main 和手动运行时通过 `./scripts/release-package.sh` 配合 `pnpm build:cli-web` 覆盖同样内容。三端随后均运行 Shell、沙箱和原生回归。Windows 还用 `actions/setup-go` 安装 CLI 模块要求的 Go 版本，在 `browser-bridge/` 下执行 `go test ./apps/cli/...`。通过后才能写入 Windows 成功回执。只在一个平台上跑的用例也在这个任务里跑：Windows 多一步跑 `engine-driver`、`tool-fs-search`、`harness-repo`、`skill`、`workspace` 五个包（文件搜索的测试要真实的 `rg`，用 `scripts/agent-cli/fetch-ripgrep.mjs` 下载固定版本并校验），再直接跑 `dev-process-runner`、`fetch-ripgrep` 两个脚本测试；macOS 多一步跑 `electron-runtime-integrity`。新写了只在某个平台上跑的用例，要把它所在的包或文件加进这个平台的步骤，否则 `pnpm check:test-suite` 会报它在 CI 里没有跑到。
  - `visual-a11y`（「桌面端截图比对与可访问性」）：`pnpm build:deps` 后装 `playwright-core` 配套的那个版本的 Chromium（`playwright-core install chromium-headless-shell`，压缩包约 140 MB，每次运行下载一次，不缓存，下载只要几秒），再跑 desktop 的 `test:visual` 和 `test:a11y`，整个 job 约 2 分钟；两个脚本查什么、基线在哪、怎么更新见[前端验证约定](FRONTEND_VERIFICATION.md)的「截图比对与可访问性检查」。和 `browser-regression` 分成两个 job 是因为浏览器不一样：那边量的是位移和出界，用镜像预装的 Chrome 就够；这里逐像素比，浏览器和字体都不能跟着镜像变，所以字体用开发依赖里带的两套，浏览器用 `playwright-core` 指定的那一个。`playwright-core` 在 `apps/desktop/package.json` 里写的是精确版本，Dependabot 不自动升它（见上文）：升级它会换浏览器，基线多半要重出一遍（`test:visual --update`，和升级放在同一个 PR）。截图比对失败时，下一步把 `apps/desktop/tmp/visual/` 传成 artifact `visual-diff`（留 14 天），里面是每张不一样的图的现状、基线和差异；`test:a11y` 不等截图比对通过，一次运行看到两边的失败。失败了先看 artifact 里差在哪，再看每条 FAIL 后面的「颜色最多差几级」：整页的字都差，多半是浏览器没对上，`test:visual` 输出的第一行是这次用的 Chromium 版本和 runner 的 CPU 型号；没改界面却有几个像素差一两级，要查原因（这些截图应该逐像素稳定），不要靠重跑带过。
  - `site`：只跑 `build:site`，并使用 Netlify 的 `/` base path 验证生产构建；CI 中的 `https://example.com` 仅用于构建检查，不是官网地址。官网的 `astro check` 在 `lint-typecheck` 的 `pnpm typecheck` 里（`apps/site` 的 `typecheck` 和 `check` 是同一条命令），单元测试在 `test-packages` 第 1 片里，这里不重复。
  - `browser-bridge`：`pnpm check:browser`、`go test` 和 Windows / macOS 交叉编译。`setup-go` 的缓存 key 比 `build` 和 `release.yml` 多算一个 `browser-bridge/go.work`，让这个 job 有自己的 key：缓存只在第一次没命中时保存一次，共用 key 时谁先存谁占住。平时是这个 job 先存（它一分钟跑完，存下的是全的）；但换 key 之后第一次 `main` 运行里它要是失败了——失败的 job 不保存缓存——几分钟后跑完的 `build` 就把只有本机产物的那份存上去，之后这里的 `go test` 和交叉编译每次从头编，直到下次换 key，2026-11-08 到 11-13 就是这样。key 里还带 Go 的补丁版本：`go.mod` 只写到 `1.26`，`setup-go` 直接用 runner 镜像预装的那一版，镜像滚动更新的几天里新旧两版 runner 并存，两个 key 各要冷跑一次。`setup-go` 之后有一步把 `go env GOCACHE` 的结果写进 `GITHUB_ENV`，不要删：这个 job 里有两处自己起 `go` 的地方——`check-browser-command-registry.mjs` 的 `go run`，和 `apps/cli` 测试里 `ensureDevHostWrapper` 的 `go build`——环境里没有 `GOCACHE` 时它们都把编译产物放进同一个临时目录，绕开恢复的缓存把 CLI 从头再编一遍。只把其中一处指回缓存，从零编译会原样挪到另一处：缓存命中了，`apps/cli` 的测试却从 1 s 变成 7–12 s。再往后一步把缓存目录里所有条目的修改时间刷新成现在，也不要删：恢复出来的文件带着保存那天的修改时间，而 go 每次构建结束时会删掉 5 天没用过的缓存条目。缓存存下 5 天之后，job 里第一条 go 命令（registry 检查的 `go run`）一跑完，`go test` 和交叉编译要用的条目就被删掉，这两步又从头编（对照实验里多 13 s）。Linux 的 `build` 打包步骤和 `release.yml` 各平台打包步骤只跑一条 `go build`，命中发生在清理之前，不需要这一步。缓存命中时和 Go 有关的三步合计几秒到二十来秒：`go test` 和交叉编译各 1–5 s，其余是 registry 检查的 `go run`——job 里第一条 go 命令要付从磁盘读 Go 工具链的时间，快的 runner 上不到 1 s，慢的十来秒，缓存省不掉。没命中时本机和两个交叉编译目标各从头编一遍，多 20–35 s。
- `scripts/check-package-cutover.mjs --strict` 会忽略相对导入里的 `plugins/` 片段（如 desktop main 的 `../plugins/plugin-switches`），也不把测试文件里的退役名当作运行时可达边；它要抓的是对退役 workspace `plugins/` 目录和旧包名的真实引用。
- 浏览器客户端 `apps/web` 没有单独的 workflow：`pnpm typecheck`、`pnpm test` 覆盖它的类型检查和 vitest，根 `pnpm build` 在 desktop 之后执行 `pnpm build:cli-web`，它只构建 CLI、Web 及其依赖里 desktop 构建没覆盖的包（用 `!@actspace/runtime...`、`!@actspace/client...` 减掉 desktop 已经构建过的两个依赖闭包），所以单独跑 `build:cli-web` 之前要先有 desktop 的构建产物；只想构建 Web 时用自带依赖的 `pnpm build:web`。`pnpm check:frontend-tokens` 和 `pnpm check:frontend-theme` 同时检查 desktop 与 web 两套前端。web 产物 `apps/web/dist` 目前不打进任何发布包，由用户在 Host 配置的 `webRoot` 指向它。
- workspace 依赖当前允许 `electron` 和 `esbuild` 执行构建脚本。Electron 42 起 npm 包不再在 postinstall 下载二进制，而是第一次 `require("electron")` / 跑 `electron` bin 时按需拉取（`pnpm --filter @actspace/desktop exec install-electron` 可手动触发）；开发启动脚本和 `release-package.sh` 都会自动走这条路，`pnpm install` 后看不到 `node_modules/electron/dist` 是正常的。
- 当前桌面端优先跟随较新的稳定 Electron 版本（现在是 45，Node 24 / Chromium 156），以降低 macOS 26 这类新系统上的启动兼容风险。Electron 44 起不再支持 macOS 12 和 Windows 32 位。
- `apps/desktop` 的开发启动依赖 `packages/util/shared`、领域 packages 和 `packages/core/runtime` 的可消费构建产物；如果包边界被改回源码直引，Electron 启动链会再次失稳。
- `scripts/release-package.sh` 会先构建 desktop workspace，分别部署桌面端和独立 Host 的生产依赖。桌面端的生产依赖只有主进程和 preload 用到的包及其依赖；渲染端是 `dist` 里打好的静态文件，不从 `node_modules` 读。两者都优先离线部署，失败时只清理各自的目标目录并联网重试一次。随后用当前平台的 Electron runtime 组装 portable desktop archive；默认不需要付费证书，也不会强制签名。

默认 CI 守住真实 TypeScript workspace 的基础健康；release 产出真实桌面应用 archive。macOS release 会额外产出本地安装用 `.dmg`，但当前 release 不强依赖 Developer ID 证书，仍不包含正式 notarization 或自动更新。

本地打包需要 Linux x64、arm64 两份评估 CLI。Windows 和 macOS 先在 Linux 上运行 `pnpm package:agent-cli --linux-portable`，将产物目录放到 `artifacts/agent-cli-managed` 或用 `ACTSPACE_EVALUATION_CLI_ROOT` 指向该目录。这条命令给两种架构写的是同一个文件，打包时核对两份内容相同（不同就报错），安装包里只放一份（`evaluation/agent-cli-managed/actspace-agent.tar.gz`），两种架构共用。Windows 下在 Git Bash 运行打包脚本。

Windows ZIP 在独立服务的 `bin` 下携带 `rg.exe` 和上游许可证。打包按 [ripgrep 清单](../scripts/agent-cli/ripgrep-version.json) 校验 MSVC x64 压缩包与可执行文件，缓存目录为 `.cache/agent-cli/ripgrep`。原生测试在仅有 System32 的 PATH 下用随包 Host 定位搜索程序并检索中文文件。用户无需另外安装 ripgrep。

Windows 的浏览器组件将 `go-winio` 和 `x/sys` 的许可证纳入哈希清单，打包与校验都检查两份文件。Go 缓存含 `browser-bridge/apps/cli/go.sum`。原生解压包测试用独立清单、真实助手进程和模拟扩展验证 Windows 命名管道、选择与重连，不写 Chrome 注册表。真实浏览器验收见[助手手册](../browser-bridge/README.md)。

Windows 可直接从 PowerShell 运行 `pnpm check:repo`、`pnpm run ci` 和 `pnpm package:desktop`。安装 Git for Windows 并让终端能找到 `git.exe`，这些脚本会通过 `scripts/run-bash.mjs` 调用同一套工具，无需为 `.sh` 配置文件关联。pnpm 保留了 `ci` 命令，执行仓库脚本时要写 `run`。打包前准备好两份 Linux 评测 CLI 并备份需要保留的根目录 `dist/`，脚本会重建这个目录。

```sh
pnpm install
pnpm package:desktop
# macOS 上也可以用这个更直观的别名；它和 package:desktop 走同一条 release 脚本。
pnpm package:desktop:dmg
```

该命令会在 `dist/` 生成当前平台的 desktop archive；macOS 上还会生成 `actspace-desktop-darwin-<arch>.dmg`。打开 `.dmg` 后把 `ActSpace.app` 拖到 Applications 即可本地安装。macOS 上没有 Developer ID 证书时，脚本默认不签名，并会移除外层 app 继承自 Electron runtime 的旧签名，避免修改资源后留下失效签名。这适合源码本地构建和开发验证，不等于面向公众分发所需的 Developer ID 签名和 notarization；首次打开时系统可能提示无法验证开发者，需要右键打开或在系统设置里允许。源码本地自用时也可以运行 `ACTSPACE_MAC_ADHOC_SIGN=true pnpm package:desktop:dmg` 生成本地临时签名产物；该模式只用于降低自构建使用摩擦，仍不提供开发者身份背书。`pnpm deploy` 会先尝试 `--offline`，如果本机 pnpm store 缺少 tarball，再自动退回普通 deploy 以补齐缓存。

macOS 产物会把复制来的 Electron runtime 改成 ActSpace 语义：外层 bundle 为 `ActSpace.app`，主可执行文件为 `Contents/MacOS/ActSpace`，`Info.plist` 的 `CFBundleExecutable` 也同步指向 `ActSpace`。这让本地构建的应用更接近标准 macOS app，并减少 Electron 默认 runtime 名称带来的 `app.isPackaged`、钥匙串和系统识别混乱。

已安装的 macOS app 还提供设置页「更新 → 本地更新」入口，服务本地自用：用户选择本机 actspace 源码目录后，应用会在该目录先运行 `pnpm install --frozen-lockfile --prefer-offline`（源码更新后可能新增了依赖或 workspace 包之间的引用，不装就会构建失败；lockfile 没变时几秒结束，安装失败时界面直接显示「依赖安装失败」），再运行 `pnpm package:desktop:dmg`，构建阶段保持当前 app 打开并显示阶段进度。本地 updater 构建默认启用 `ACTSPACE_MAC_ADHOC_SIGN=true`，但不会覆盖用户显式提供的 Developer ID 签名或 ad-hoc 配置；helper 会在退出当前 app 前验证新 `.app` 的 bundle 元数据、主可执行文件和 code signature。验证通过并写出 `ready_to_replace` 后，main 进程才退出当前 app，helper 随后替换 `.app` 并重新打开；如果复制或打开新 app 失败，helper 会尝试恢复旧版本。该能力不拉取远程代码、不做版本比对，也不等同于正式自动更新；它依赖本机源码目录、pnpm 环境和当前安装位置可写。updater 通过当前进程路径解析真实 `.app` 安装目标，并拒绝 `node_modules/electron/dist/Electron.app` 这类开发 runtime；不要只用 Electron 的 `app.isPackaged` 作为本地安装判定。

所有 GitHub Actions 仍然保持 pin 到 commit SHA。后续升级 action 时，也要继续保持这个约束。

## 官网部署

官网是 `apps/site` 下的 Astro 静态站点，默认通过 Netlify 的 Git 集成发布。根目录 `netlify.toml` 是部署配置入口，不需要新增 GitHub Actions 上传流程，也不需要配置 Netlify token 到 GitHub。

### 首次连接 Netlify

1. 先将部署配置提交并推送到 GitHub。
2. 在 Netlify 创建项目，导入此 GitHub 仓库，Production branch 选择 `main`。
3. Base directory 使用仓库根目录（配置中的 `.`）；Package directory 可填 `apps/site`。不要把 Base directory 改成 `apps/site`。
4. 确认读取根目录 `netlify.toml`：构建命令为 `SITE_URL="${SITE_URL:-$URL}" pnpm build:site`，发布目录为 `apps/site/dist`，Node 为 24。pnpm 版本从根 `package.json` 的 `packageManager` 读取。
5. 触发首次部署，按控制台提示发布站点，检查首页、博客、文档、更新页、开发计划页、图片和 404。

Netlify 从仓库根安装 pnpm workspace 依赖，构建时读取 `docs/releases/feature-release-notes.md` 与 `docs/roadmap.md`；最终仅发布 `apps/site/dist`，不发布整个仓库。当前纯静态站点无需 Netlify Adapter 或服务端函数。

图片优化由构建时 Sharp 完成，`apps/site` 显式依赖 Sharp；部署后直接提供静态 WebP，不依赖付费图片转换服务。`netlify.toml` 为 `/_astro/*` 内容哈希资源设置 `Cache-Control: public, max-age=31536000, immutable`，HTML 继续使用默认重新验证策略。修改图片内容或转换参数会产生新的资源 URL。Astro 本地 preview 不模拟 Netlify 响应头，上线后仍需验证缓存头。

`SITE_BASE=/` 由配置固定。`SITE_URL` 优先使用控制台显式配置的值，未配置时使用 Netlify 内置 `URL`（主站地址，不是单次预览地址），供 canonical、sitemap 和 robots 使用。配置文件本身不展开环境变量，回退在构建命令的 shell 中完成。

连接后，`main` 的相关源码变更会由 Netlify 自动构建发布。`ignore` 规则覆盖站点、两份构建时读取的文档、根依赖配置、patches 和 Netlify 配置；纯桌面端变更跳过官网构建。首次部署或无法比较历史时继续构建。控制台调整域名或环境变量后，应手动触发重新部署。GitHub CI 与 Netlify 部署独立运行；需要 CI 通过才合入主线时，应通过 GitHub 分支保护要求 PR 检查通过。

### 自定义域名

在 Netlify 的 Domain management 添加购买的域名，再按 Pending DNS verification 提示在域名 DNS 服务商（例如阿里云）配置解析，设置主域名并检查 HTTPS。无需添加 GitHub Pages 使用的 `public/CNAME` 文件。绑定后检查 Netlify 内置 `URL` 是否为正式主域名；也可以显式设置构建环境变量 `SITE_URL=https://<domain>`，随后重新部署。

本地模拟根路径构建（示例地址不是实际官网）：

```sh
SITE_URL=https://example.com SITE_BASE=/ pnpm build:site
```

真实 Netlify 安装、构建、上线和域名验证需要在连接仓库后完成，本地构建通过不代表线上发布已完成。

参考：[Netlify monorepo](https://docs.netlify.com/build/configure-builds/monorepos/)、[构建跳过规则](https://docs.netlify.com/build/configure-builds/ignore-builds/)、[外部 DNS](https://docs.netlify.com/manage/domains/configure-domains/configure-external-dns/)。

### GitHub Pages 备用部署

`site-pages.yml` 保留为手动备用入口，其发布地址仍为：

```text
https://wakeup-jin.github.io/actspace-agent/
```

Astro 官方 Action checkout 完整 monorepo，从仓库根目录安装 pnpm workspace 依赖，再运行 `pnpm build:site`，上传 `apps/site/dist`，只有 build job 成功后 deploy job 才会发布。

仓库维护者仍需在 GitHub 的 **Settings → Pages → Build and deployment → Source** 中选择 **GitHub Actions**。Workflow 不能代替这项仓库设置。

备用 Pages 构建环境为（也是 Astro 配置未显式传入环境变量时的本地默认值）：

```sh
SITE_URL=https://wakeup-jin.github.io SITE_BASE=/actspace-agent pnpm build:site
```

组件内部链接统一经过 base path helper，不需要逐页修改。站点发布与桌面 release 独立，官网部署失败不会创建或修改桌面 GitHub Release。

## 下一步推荐

1. 继续保留 `repository-checks`（`base-checks.yml`）与各工程 job（`ci.yml`）的分层，避免仓库卫生与工程构建互相遮蔽失败原因；`base-checks.yml` 不要加路径过滤，`ci.yml` 的 `pull_request` 也不要加（`push: main` 上的 `paths` 不影响 PR），否则 required check 会卡死纯文档 PR。`ci.yml` 新增 job 时要同时加 `needs: changes`、`if: needs.changes.outputs.code == 'true'`，并把它列进 `ci-gate` 的 `needs`。
2. 新增 action 时必须继续 pin 到 commit SHA；`scripts/check-action-pinning.sh` 会拦截浮动 tag。
3. 如果后续接 installer（dmg 之外的 pkg、Windows 安装器、Linux AppImage / deb）、Developer ID 签名、notarization、Windows Authenticode、远程自动更新，再在现有 release 流水线上扩展。Electron 大版本升级单独开一个 PR，跑完整 desktop 测试并在 Electron 里实机走查（上一次是 #58 的 39 → 45）。

## 供应链安全

默认控制项：

- `actions/dependency-review-action`：审查 PR 中的依赖变更。`.github/dependency-review-config.yml` 设置了 `warn-only: true`，高风险变更只告警、不阻断；要升级为硬门禁时先移除该配置。
- `google/osv-scanner-action`：在 PR、定时任务和手动触发时，对依赖声明和 lockfile 做已知漏洞扫描。
- `anchore/sbom-action`：为 release 产物生成 SPDX 格式 SBOM。
- `actions/attest-build-provenance`：为 release 产物生成签名 provenance。
- `github/codeql-action`：对 TypeScript / JavaScript 源码和 workflow 文件做静态安全分析，结果进 Security › Code scanning。
- Dependabot：每周分组开依赖更新 PR，见上文。
- `scripts/check-action-pinning.sh`：所有 GitHub Actions 必须固定到 commit SHA；出现浮动 tag 时 CI 直接失败。

限制和前提：

- Dependency Review 在 public repo 可直接使用；private repo 通常需要 GitHub Advanced Security。
- OSV 和 SBOM 依赖仓库里存在可识别的依赖清单或 lockfile。
- provenance 指向 `scripts/release-package.sh` 生成的真实 release artifact，但它不等于 Developer ID 代码签名或 notarization。macOS 在发布工作流中缺少 Developer ID 时使用 ad-hoc 临时签名，不能证明开发者身份。手动运行打包脚本时仍须主动开启临时签名。
- OpenSSF Scorecard 默认不启用：等分支保护、release 历史和 SAST 姿态配置完成后再按需加回。
- 后续可把 attestation 校验下沉到部署平台或准入层。

## 三端回归与桌面发布

### 两层回归

- 单测复用各包 Vitest 和脚本测试。使用 Node 22 和锁定的 pnpm（工作流里写的是 `node-version: 22`，取最新的 22.x；桌面端和 Web 端测试用的 jsdom 31.3 声明要 22.22.2 及以上），运行 `pnpm install --frozen-lockfile`、`pnpm build`。Windows 再依次运行 `node scripts/prepare-windows-sandbox.mjs` 与 `node scripts/prepare-appcontainer.mjs`，分别准备 MXC、AppContainer 组件。三端运行 `pnpm --workspace-concurrency=2 --filter @actspace/tool-pwsh --filter @actspace/tool-shell --filter @actspace/sandbox --filter @actspace/sandbox-windows --filter @actspace/sandbox-appcontainer test --testTimeout 25000 --maxWorkers 2`。Windows 另跑插件加载、会话、Host、Space 和后台任务相关包，TLS 测试用 Git for Windows 提供的 OpenSSL。Linux 与 macOS 还会用固定版本的 nono 运行隔离测试，macOS 另测 Seatbelt。
- Windows 沙箱准备脚本默认从 npm 下载固定版本的 MXC，下载时限为 10 分钟。网络较慢或重复构建时，可将环境变量 `ACTSPACE_MXC_ARCHIVE` 指向该版本的原始 `.tgz`。脚本先将压缩包复制到本次构建的临时目录，检查 SHA-512，再解出程序和许可证并检查程序 SHA-256。指定文件缺失或校验不符时直接失败。此设置仅用于构建。
- 原生集成使用 `node --test scripts/test/platform.test.mjs`。以中文及空格路径测试两次真实进程间的模拟会话恢复、Host 启停、命令取消和资源释放。Windows CI 需要 PowerShell 7 与 Windows PowerShell 5.1。默认会话只注册 `pwsh`，无论是否安装 Git Bash。解压包还要在自带 Electron 中检查本机入口 CLI 能否输出版本。本地仅有 5.1 时验证 Host 回退、输出与取消，明确跳过未安装的 7。已检测到 7 的程序文件但无法选用时仍报错。原生测试同时验证默认审批与当前沙箱能力一致。
- Windows CI 设 `ACTSPACE_TEST_APPCONTAINER=1`，包测试和原生回归都必须成功启动 AppContainer。Windows ZIP 无条件要求通过相同的原生验收。测试用 Windows PowerShell 5.1 写入临时工作区，确认工作区外的文件和 `.git/config` 无法被改写，并检查执行后端和清理结果。两种后端都满足所需能力时优先选 MXC，随后另测 AppContainer。两者都不可用时验证沙箱外审批。
- 在支持 PSEC 的设备上另设 `ACTSPACE_TEST_WINDOWS_SANDBOX=1`，强制要求 MXC 可用且实际执行。即使 AppContainer 成功也无法替代这项检查。两项要求可以一起开启。在 Windows 10 x64 设备上执行上述准备命令后，用 `$env:ACTSPACE_TEST_APPCONTAINER='1'` 和 `node --test scripts/test/platform.test.mjs` 验证实际回退。Windows 托管 runner 的结果不代表 Windows 10 实机结果。
- 三端构建任务均设置 `ACTSPACE_TEST_DESKTOP=1`，通过同一套用例启动真实 Electron，要求主窗口出现可输入的消息框、预加载桥就绪、会话查询成功、页面里没接住的异常带着堆栈写进了 `desktop-v2.log`、退出后无 Host 和渲染进程残留。Linux 上再启动一次，核对主进程到输入框可用时加载的代码没有超过 `scripts/startup-budget.json` 的 `desktopMain`（规则见[性能与内存约定](coding-standards/perf-memory-conventions.md)第 10 条）；发布流程校验 Linux 安装包时跑的是同一套用例，所以安装包里的主进程也按同一份上限核对。从源码跑时（三端的构建任务）再启动两次，带着调试端口：[内存采样工具](tools/heap-monitor/README.md)连着主进程和本机服务进程时 app 照常退出、两个进程的采样都存下；进程开始退出之后，它每次采样在进程里执行的那一句不再调任何接口（等进程收尾完再问一遍来核对）。打包后的 app 不给服务进程开调试端口，校验安装包时不跑这两条。Linux 的 `scripts/ci-linux-desktop.sh` 使用 `xvfb-run -a` 提供显示环境。在限制非特权用户命名空间的 Ubuntu runner 上，脚本为本次测试的 Electron 或临时解压目录内的 ActSpace 加载 AppArmor 规则，允许 Chromium 创建沙箱，退出时卸载规则。日志只保留测试名、失败环节、平台和复现命令，不上传测试数据目录。运行失败时先按对应平台命令复现。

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

- 每档运行 `node scripts/desktop-release.mjs verify`，从清单检查平台、架构、版本、提交和大小。在源码树外解压 ZIP 或 tar.gz，使用包内 Electron 和服务重跑原生用例，确认 Windows 平铺布局可加载插件。macOS 另用 `hdiutil verify` 校验 DMG。通过后清单才写入 SHA-256。macOS 短版本只保留三段数字，构建号由工作流运行序号和重试号构成，应用包与清单保留完整版本。
- 发布任务生成来源证明和 SBOM，再运行 `node scripts/desktop-release.mjs notes`，核对四份清单和六个应用包，生成双语说明、完整对比、下载指引和校验文件。验收失败即停止。
- 同提交的发布运行按 SHA 串行，最后的发布任务再按标签串行。公开前复查标签和已有 Release，避免竞争或覆盖。只有最后的任务可写入发布和来源证明。`gh release create` 上传全部附件后自动公开。若上传中断，工作流仅清理带有本次运行和尝试编号的未公开记录。自动路径用 `--target` 指定通过 CI 的提交，`GITHUB_TOKEN` 创建的标签不会重复触发标签推送流程。已公开的版本使用新版本号修订，回退前用副本确认数据兼容性。

### 产物

每个公开 Release 提供以下文件和证明。

- `actspace-desktop-darwin-arm64.tar.gz` / `.dmg`、`actspace-desktop-darwin-x64.tar.gz` / `.dmg`：macOS，`.dmg` 里拖 `ActSpace.app` 到 Applications。
- `actspace-desktop-linux-x64.tar.gz`：解压后运行 `./actspace`。
- `actspace-desktop-windows-x64.zip`：解压后运行 `ActSpace.exe`。portable 布局，没有安装器、没有图标和 Authenticode 签名，首次运行 SmartScreen 会提示；Windows 随包在 `resources/app/sandbox-components/win32-x64` 提供 `wxc-exec.exe`、`LICENSE.md`、`appcontainer.exe` 和 `appcontainer.exe.sha256`。解包后逐个比对原始构建文件，另核对 AppContainer 的 SHA-256。实际隔离能力由执行主机探测。`resources/app/node_modules` 用 pnpm 的 `node-linker=hoisted` 平铺（zip 装不下 pnpm 默认布局里的 junction，归档工具跟着 junction 走还会在循环依赖里无限递归），所以 zip 比 tar.gz 大一些。
- `release-manifest.json`：四个平台的 manifest 合成一份，每个平台标明 archive / dmg 大小、`signed`、`notarized`、`signature`、`packaging`。`signature: "ad-hoc"` 代表本地临时签名，不是 Developer ID 分发签名。
- `sbom.spdx.json` 为 SPDX SBOM，`SHA256SUMS` 覆盖六个应用包、合并清单和 SBOM。
- 每个 archive / dmg / zip 还有一份 GitHub artifact attestation（build provenance），在 Release 页或 `gh attestation verify` 里看。

本地 `pnpm package:desktop` 产出当前平台的那一份，manifest 名为 `release-manifest-<platform>-<arch>.json`。当前交付链路产出真实桌面应用 archive 和 macOS 本地安装介质，但不是正式签名分发包。

### Runner

| 平台 | runner | 说明 |
|---|---|---|
| macOS arm64 | `macos-latest` | 当前 Apple Silicon 镜像 |
| macOS x64 | `macos-15-intel` | GitHub 为 public 仓库保留的免费 Intel 标准 runner；`macos-*-large` 是付费 larger runner，不要用 |
| Linux x64 | `ubuntu-latest` | |
| Windows x64 | `windows-latest` | 用 Git Bash 跑同一份 `release-package.sh` |

产物支持的最低系统随 Electron 走：Electron 45 要求 macOS 13+、Windows 10+（64 位）。

四个 job 都用 `actions/setup-go` 装 `go.mod` 要求的 Go 版本（打包要 `go build` 浏览器桥 CLI），用 `pnpm/action-setup` 装 pnpm。缓存只开读得到、读了也省时间的那部分。一次运行只读得到本分支和 `main` 存的缓存：

- Linux job：`setup-node` 的 pnpm store 和 `setup-go` 的编译缓存都开。这两份 `ci.yml` 在 `main` 上存过（key 相同），发版和 PR 上都直接命中。
- macOS 与 Windows 的打包任务不恢复 pnpm store。原生 CI 会在 main 缓存，但在打包任务上，恢复它的耗时与冷安装接近。Go 缓存只在 PR 使用，同一 PR 后续推送可复用。

缓存策略参考改动前 13 次发布运行的逐步骤对比，和在同一台 macOS runner 上交替「恢复 store / 现下载」的对照，见 `docs/exec-runs/20261113-ci-speedup-round2/execution-process.md` 步骤 13、15。

darwin-x64 的 job 第一步是 `sudo mdutil -a -i off`，关掉 Spotlight 索引。macOS runner 上索引默认开着，`pnpm install` 往磁盘上写的几万个文件会被它跟着建索引；Intel runner 只有 4 个核，安装依赖期间 Spotlight 的进程平均占 0.7–1.1 个核，同机对照里紧接着的 desktop 构建因此慢 20–42 秒。arm64 runner 上测不出差别，所以只在 Intel 上关。这一步只是为了快，设成 `continue-on-error` 并限时 1 分钟：它失败或卡住时 job 照常打包、不会变红，要点开这一步的输出才看得出来。打包脚本用到的 `ditto`、`codesign`、`hdiutil`、`notarytool` 都不依赖 Spotlight。对照的做法和数字见同一份执行过程的步骤 15。

原生 CI 使用一个 macOS runner，发布工作流使用两个，额度与其他工作流共享。

## 可选 macOS 签名接口

release 脚本默认不要求证书；只有显式提供环境变量时才启用 Developer ID 签名或 notarization：

- `ACTSPACE_MAC_CODESIGN_IDENTITY`：Developer ID Application 证书名称。存在时脚本会执行 `codesign --options runtime --timestamp`。
- `ACTSPACE_MAC_NOTARIZE=true`：启用 notarization；需要同时提供 Developer ID 签名。
- `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`：notarytool 所需凭据。
- `ACTSPACE_MAC_ADHOC_SIGN=true`：显式启用 ad-hoc signing；脚本会对 Electron 内置组件、主可执行文件与外层应用做临时签名。这不是 Developer ID 分发签名，不提供开发者身份背书，也不等同于 notarization。
