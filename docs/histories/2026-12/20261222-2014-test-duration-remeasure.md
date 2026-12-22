## [2026-12-22 20:14] | Task: 重新量全量测试耗时

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核 16 GB，Node 22.24.0，Vitest 5.1.2）；CI 的数取自 GitHub Actions 在同一个提交上的那一轮`

### 📥 User Query

> （在后续事项里选了这一项）重新量全量测试耗时，更新技术债表里过时的那一行。单独一个 PR。

### 🛠 Changes Overview

**Scope:** 只改文档：`docs/exec-plans/tech-debt-tracker.md`、`docs/CICD.md`、`docs/design-docs/agent-plugin-runtime/agent-testing.md`。没有改代码、测试和 CI。

**Key Actions:**

- **技术债表**「测试套件遗留」的「测试 / 耗时」一行整行换掉。原来那行是 2026-12-19 量的（全量约 23 分钟），这三天里性能清单「启动」S1、渲染端测试换池等几项合进了 `main`，数字已经对不上。新的一行写了 2026-12-22 的数、现在慢在哪、三件可以做的事。
- **`docs/CICD.md`** 的 `test-packages` 一条：补上 2026-12-22 这一轮 CI 的耗时。
- **`agent-testing.md`**：「整套测试在 4 核机器上要二十多分钟」改成 13 分钟左右，指到技术债表那一行。

### 📊 量法和数据

都在 `main` 的 `05700069` 上量，量之前 `pnpm install`、`pnpm build:deps`、`pnpm --filter @actspace/desktop build:electron`。每一项只量了一遍（各包单独跑量了两遍），同一台机器，没有别的任务在跑。

**1. 全量 `pnpm test`**：120 个单元，12 分 56 秒，全部通过。脚本那一段 5 分 17 秒，各包 7 分 39 秒。各包那一段里用时最长的单元（`logs/test/last/timings.txt`，和别的单元同时跑时的用时）：`apps/desktop` 219 秒、`runtime` 175 秒、`plugin-manager` 130 秒、`apps/cli` 46 秒、`apps/web` 24 秒、`harness-evaluation` 16 秒、`tool-shell` 15 秒、`agent-host` 14 秒。这一遍开始时 `node_modules/.vitest-cache` 还不存在（`pnpm install` 会清掉它），所以是没有转换缓存的一遍。

**2. `scripts/test/` 的 77 个文件**（`node --test --test-concurrency=4`，每个文件的耗时取 TAP 里文件一级的 `duration_ms`）：整段 331 秒，569 条用例（561 条通过、8 条跳过）。各文件耗时加起来 895 秒：

| 文件 | 秒 | 用例 |
|---|---|---|
| `host-roundtrip-process.test.mjs` | 295 | 35 |
| `plugin-edit-process.test.mjs` | 140 | 16 |
| `desktop-forwarding.test.mjs` | 96 | 7 |
| `host-prompt-cache-prefix-process.test.mjs` | 44 | |
| `harness-recovery-process.test.mjs` | 34 | |
| `startup-budget.test.mjs` | 33 | |
| `v2-space-restart.test.mjs` | 32 | |
| `session-list-scale.test.mjs` | 29 | |
| `host-startup-scale.test.mjs` | 26 | |
| `host-tools-process.test.mjs` | 23 | |

前三个合起来 531 秒，占 59%。`host-roundtrip-process.test.mjs` 单独跑（没有别的文件抢 CPU）225 秒，2026-12-19 是 507 秒。

**3. 每个包单独跑**（一个接一个，`pnpm run test --reporter=json --outputFile=…`，文件耗时取 JSON 里每个文件的 `endTime - startTime`）。跑了两遍：第一遍紧接在全量那一遍后面，转换缓存是热的；第二遍先删掉 `node_modules/.vitest-cache`。

| | 第一遍（有缓存） | 第二遍（没有缓存） |
|---|---|---|
| 整段用时 | 565 秒 | 604 秒 |
| 包 / 文件 / 用例 | 104 / 1,102 / 9,937 | 一样 |
| 文件耗时合计 | 970 秒 | 943 秒 |
| 最慢 10 个文件 | 425 秒（44%） | 402 秒（43%） |
| `apps/desktop`（369 个文件） | 280 秒 | 279 秒 |
| `plugin-manager`（17 个文件） | 270 秒 | 247 秒 |
| `runtime`（67 个文件） | 230 秒 | 227 秒 |
| `apps/cli`（16 个文件） | 60 秒 | 61 秒 |
| `plugin-roundtrip.test.ts`（49 条） | 115 秒 | 115 秒 |
| `passive.test.ts`（25 条） | 80 秒 | 73 秒 |
| `edits.test.ts`（23 条） | 64 秒 | 56 秒 |
| `agents.test.ts`（13 条） | 33 秒 | 30 秒 |
| `check-command.test.ts`（7 条） | 32 秒 | 31 秒 |

9,937 条里 9,869 条通过、68 条跳过、没有失败。两遍的差别比转换缓存能解释的还小（没有缓存的那一遍文件耗时反而少 3%），是两遍之间的波动。技术债表里写的是第二遍的数。包的个数：仓库有 105 个包，其中 104 个的 `test` 脚本跑 Vitest。

**4. CI**（`main` 上 `05700069` 那一轮，run 51042255740）。测试步骤的用时：「包测试」第 1 片 227 秒（整个 job 4 分 52 秒）、第 2 片 253 秒（5 分 28 秒），「仓库脚本与进程级测试」313 秒（6 分 18 秒），「桌面端测试」三片 73、67、58 秒。包：`plugin-manager` 192 秒、`runtime` 179 秒、`apps/cli` 99 秒、`apps/web` 47 秒、`tool-shell` 23 秒、`agent-host` 20 秒。文件：`plugin-roundtrip.test.ts` 150 秒、`passive.test.ts` 113 秒、`check-command.test.ts` 89 秒、`edits.test.ts` 86 秒、`agents.test.ts` 45 秒、`space-acceptance.test.ts` 37 秒、`launch.test.ts` 35 秒、`idle.test.ts` 34 秒。

**5. CPU 采样**（`NODE_OPTIONS="--cpu-prof"`，Vitest 加 `--pool=threads --maxWorkers=1`；默认的 forks 池里 worker 进程的采样文件写不出来）。

| | `passive.test.ts`（采到 68.5 秒） | `plugin-roundtrip.test.ts`（采到 96.2 秒） |
|---|---|---|
| `child_process.spawn` 自身 | 27.2 秒（40%） | 5.7 秒（6%） |
| `checkTypes`（`plugin-manager/src/build.ts`） | 23.3 秒（34%） | 18.0 秒（19%） |
| 其中 `ts.createProgram` | 13.2 秒 | 10.6 秒 |
| 其中 `ts.getPreEmitDiagnostics` | 10.1 秒 | 7.5 秒 |
| 主线程空等 | 6.9 秒（10%） | 36.8 秒（38%） |
| 垃圾回收 | 4.8 秒（7%） | 5.3 秒（6%） |

`passive.test.ts` 里 git 起了多少次：在 `PATH` 最前面放一个记一行日志再转给真 git 的脚本，25 条用例一共 4,537 次，git 自己的运行时间合计 7.7 秒。`spawn` 的 27 秒是主线程停在启动子进程这一步上的时间（同步的 `fork` 加 `exec`），平均每次 6 毫秒。

**和 2026-12-19 比，快在哪。** `scripts/run-tests.mjs` 和 `scripts/run-script-tests.mjs` 这三天没有改过，分批和并发没变。变的是用例本身，有两处，各占多少没有分开量：

- 启动真实 Host 的用例：S1（2026-12-20，`356cbcb2`）之后 Host 启动和原地应用插件修改不再重新解析内置插件的模块。`plugin-roundtrip.test.ts` 在 CI 上从 295 秒到 150 秒，`check-command.test.ts` 从 174 秒到 89 秒，`host-roundtrip-process.test.mjs` 单独跑从 507 秒到 225 秒。
- 桌面端的测试：2026-12-21 不渲染组件的 `.test.ts` 改到 node 里跑，2026-12-22 要 DOM 的文件换到 vmForks 池。这两次的数不是这一轮量的，在 `20261221-2045-renderer-test-speed.md` 和 `20261222-1800-vitest-5-upgrade.md` 里（换池前后桌面端一遍约 227 秒和 133 秒）。

### 🧠 Design Intent (Why)

技术债表那一行是后面排「先优化哪几个测试」的依据，数字过时以后会把人引到已经不是最慢的地方（原来写的是 `runtime` 最慢，现在 CI 上最慢的包是 `plugin-manager`）。这次只量、只改文档，不动测试，原因是剩下的慢处有两处在产品代码里（插件修改的类型检查每次重新解析类型声明、一条用例平均起 181 次 git），该先量它们在 Host 里的耗时再决定怎么改，不该为了测试快去绕开。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 都是一台云端 Linux 机器上的数，除各包单独跑以外每项只量了一遍。全量那一遍和各包单独跑两遍之间，同一个文件的耗时相差最多约 10%。
  - macOS 和 Windows 上没有量；CI 上这两个平台只跑构建和原生验证，不跑整套测试。
  - 采样时把 Vitest 换成了线程池、单 worker，和平时的运行方式不一样，占比只用来看慢在哪一类事情上。
  - 4,537 次 git 里夹具建仓库占多少、产品代码占多少没有分开：采样里异步调用的调用栈接不上调用方。
- **遗留**（都写进了技术债表那一行的「后续动作」）：
  - `checkTypes` 每次新建 TypeScript Program。
  - 数清楚 git 起了多少次、有没有重复读。
  - `host-roundtrip-process.test.mjs` 一个文件 225～295 秒，是脚本那一段的下限。

### 📁 Files Modified

- `docs/exec-plans/tech-debt-tracker.md`
- `docs/CICD.md`
- `docs/design-docs/agent-plugin-runtime/agent-testing.md`
- `docs/histories/2026-12/20261222-2014-test-duration-remeasure.md`
