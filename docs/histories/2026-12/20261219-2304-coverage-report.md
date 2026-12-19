## [2026-12-19 23:04] | Task: 接上覆盖率报告，只出数字不设门槛

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核）`

### 📥 User Query

> 维护审计之后的后续项里选了「接覆盖率报告：只出报告，不设门槛」。审计时登记的缺口是：仓库里没有覆盖率数据，回答不了「哪些代码一条用例都没有跑到」。

### 🛠 Changes Overview

**Scope:** 根 `package.json`、`pnpm-workspace.yaml`、`pnpm-lock.yaml`、`scripts/run-tests.mjs`、`scripts/test-coverage.mjs`、`.github/workflows/coverage.yml`、测试策略和 CI 文档

**Key Actions:**

- **命令**：`pnpm test:coverage` 带着覆盖率把 103 个 Vitest 包的测试跑一遍；`pnpm test:coverage <包名>` 只跑一个包，并列出这个包里没测到的语句最多的 15 个文件；`--html` 再出逐行的网页报告。走的是 `pnpm test` 同一个入口（`run-tests.mjs --coverage`），并发、日志位置、失败摘录都不变。
- **输出**：全量跑完，终端上是一行合计、没测到的语句最多的 15 个包、两行说明，共 23 行。全部包的表在 `logs/coverage/summary.txt`，每个文件的数字在 `logs/coverage/<包>/coverage-summary.json`。
- **依赖**：根目录加开发依赖 `@vitest/coverage-v8`，版本进 `pnpm-workspace.yaml` 的 catalog。各包的 `package.json` 和 Vitest 配置一个都没动，覆盖率的参数由入口加在命令行上。
- **CI**：新 workflow `coverage.yml`，每周一跑一次，也可以手动跑；改到 workflow 或 `scripts/test-coverage.mjs` 的 PR 也会跑。表写进运行的摘要页，每个文件的数字作为附件留 30 天。不是必需检查。
- **文档**：测试策略加「覆盖率」一节，讲数字算的是什么；`docs/CICD.md` 的 workflow 表和本地命令各加一行；技术债里「仓库里没有覆盖率数据」那一行改成报告没算进去的部分和数字指向的包。

### 🧠 Design Intent (Why)

**只出报告。** 用户选的就是不设门槛。门槛会让 Agent 为了过线去补容易测的代码，而不是补要紧的。

**统计语句，不统计行。** 这个仓库常把几条语句写在一行，一行里有一条跑到，这一行就算测到了。全量量下来行是 86.3%，语句是 81.1%，差 5 个点。报告里只有语句、分支、函数三列，排序按「没测到的语句数」而不是百分比：百分比最低的往往是只有几条语句的小包。

**数字是下限，报告和文档里都写明。** 每个包只算自己的 Vitest 测试跑到的自己 `src` 下的源码。包之间引用的是 `dist`，别的包的测试跑到的不算；`scripts/test` 下的进程级测试不用 Vitest，也不算。不写明的话，进程入口这类文件显示 0%，会被当成没测。

**不改各包的配置。** 103 个包各有各的 Vitest 配置。覆盖率的参数（统计哪些文件、报告写到哪）由入口统一加在命令行上，要改只改一处。

**有用例没过照样出数字。** 带着覆盖率跑会慢，启动 Host 的用例个别会撞时限（见验证）。这条命令只管出报告：本地退出码还是按测试结果，并提醒一句用例过没过以 `pnpm test` 为准；CI 里有用例没过只给一条警告，报告出不来才失败。一个包的数字都没拿到算失败。

**不接 `--changed`。** 覆盖率要回答的是「这个包的测试测到了包里多少」，只跑改动相关的用例，数字没有意义。

### 验证

- 全量 `pnpm test:coverage`（这台 4 核机器）：23 分 21 秒，103 个包都拿到了数字。语句 81.1%（79,851 / 98,491），分支 73.7%，函数 80.6%。
- 这一次全量里有 1 条用例没过：`@actspace/runtime` 的 `context-bundle.test.ts` 撞了自己设的 60 秒时限。这个文件单独跑，不带覆盖率 20 秒通过，带着 59 秒通过。
- `pnpm test:coverage @actspace/shared`、`pnpm test:coverage --html @actspace/shared`：出了包内文件的表和网页报告。
- `node --test scripts/test/test-coverage.test.mjs scripts/test/run-tests.test.mjs`：16 条通过。新加的用例覆盖参数、读数字、合计、两种报告的行数上限、点名点到非 Vitest 单元报错、有单元没过时照样出数字并提醒、一个数字都没拿到算失败。
- `coverage.yml` 在 GitHub 上的第一次运行（这个 PR 上，2026-12-19）：成功，整个任务 36 分钟，其中测试 35 分 11 秒。语句 81.1%（79,854 / 98,491），分支 73.7%，函数 80.6%，和本地一样。摘要页有报告，附件 105 个文件。4 条用例带着覆盖率超时：`@actspace/runtime` 的 `in-place-tools`、`inspect-context`、`context-bundle` 各一条（时限 30～60 秒），`@actspace/plugin-manager` 的 `refresh.test.ts` 一条（默认的 5 秒）。运行是绿的，带一条提醒，和设计的一样。
- `pnpm lint`、`pnpm check:docs`、`pnpm check:test-suite`、`pnpm check:packages`、`bash scripts/check-action-pinning.sh`、`pnpm install --frozen-lockfile`、改过的文档的 markdownlint：通过。

### Unverified & Leftovers（未验证与遗留）

- 只在 Linux 上跑过。命令里带引号的通配符参数在 Windows 的 shell 里没有试。
- 带着覆盖率为什么慢这么多没有查。
- 87 个源文件（2,197 条语句）是 0%。进程入口是进程级测试在启动，只是没算进来；worker 线程文件没有核对是没测还是没算。已写进技术债。
- 跨包和进程级测试跑到的代码怎么算进来，没有试，已写进技术债。
- 这个 PR 的 CI 两次红在 Windows 上 `tool-pwsh` 的「PowerShell 5.1」一组，和改动无关。第一次从耗时看是探测 `powershell.exe` 版本超过了 5 秒时限；第二次探测通过了，组里第一条用例撞了 15 秒时限。两天里 Windows 任务跑完 85 次，红在这一组上 4 次。没有修，登记在技术债「测试 / 偶发失败」。

### 📁 Files Modified

- `package.json`
- `pnpm-workspace.yaml`
- `pnpm-lock.yaml`
- `scripts/run-tests.mjs`
- `scripts/test-coverage.mjs`
- `scripts/test/run-tests.test.mjs`
- `scripts/test/test-coverage.test.mjs`
- `.github/workflows/coverage.yml`
- `docs/CICD.md`
- `docs/design-docs/agent-plugin-runtime/agent-testing.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/histories/2026-12/20261219-2304-coverage-report.md`
