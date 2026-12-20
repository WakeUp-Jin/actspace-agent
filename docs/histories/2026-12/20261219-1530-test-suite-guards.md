## [2026-12-19 15:30] | Task: 测试输出精简、按范围跑，拦住没在跑的测试和被丢掉的性能优化

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核）`

### 📥 User Query

> 从维护的角度看 ActSpace。担心三件事：测试套件不够全面，修好的问题下次又出现；性能优化做完以后被后面的功能悄悄丢掉，没有测试能发现，最后才看到启动变慢；测试输出太长，做完一个小功能就跑全量，要为整份输出付 token。再看看代码质量、架构设计、包的分类还有什么值得优化。文档维护由另一个 Agent 在做。

### 🛠 Changes Overview

**Scope:** 仓库根的测试入口和检查脚本（`scripts/`），`@actspace/client`、`@actspace/cordis-adapter`、`@actspace/runtime`、`@actspace/sandbox-appcontainer`、`@actspace/diagnostics` 的测试，测试与协作文档。没有改产品代码。

**Key Actions:**

- **精简输出**：`pnpm test` 改由 `scripts/run-tests.mjs` 调度。每个单元（一条 `check:*`、脚本测试、一个包）的输出写进 `logs/test/last/`，终端只留失败单元的摘录、重跑命令和一行汇总，每分钟一行进度。脚本测试加了只报失败的 `node --test` reporter（`scripts/quiet-test-reporter.mjs`）。`--verbose` 保留原来的输出。
- **按范围跑**：`pnpm test:changed` 跑改动的包、直接依赖它们的包、提到改动文件的脚本测试和全部静态检查；`pnpm test <包名|包目录|测试文件>` 只跑点名的；`--list` 只列出会跑什么。`test:changed` 会提示哪些包改了源码没改测试、哪些包的 `dist` 比源码旧、有没有删掉测试文件或用例、有没有动到守卫的基线。
- **并发不超过 CPU 数**：同时跑的包数乘以每个包的 Vitest worker 数不超过核数（4 核是 2 个包、各 2 个 worker）。包的测试不读开发机的用户级 git 配置。
- **测试完整性检查** `pnpm check:test-suite`：拦没有入口的测试文件、提交的 `.only`、没登记的 `.skip`、没登记的环境变量开关（含写在 `if` 块里的用例）、CI 没有对应平台步骤的用例、有 `test` 脚本却没有测试文件的包。例外登记在 `scripts/test-suite-manifest.json`。
- **性能守卫清单** `pnpm check:perf-guards`：`scripts/perf-guards.json` 登记 26 项做完的优化各由哪些测试守着，检查这些测试还在、没被跳过、没被环境变量关掉。`@actspace/client` 追加事件的基准原来只能手动开，补了一条常跑的计数测试。
- **启动预算** `pnpm check:startup-budget`：把 Host 真的启动一次，数就绪前加载的模块数、字节数和第三方包；把渲染端构建一次，量首屏 JS、CSS 字节数，核对整页组件和大依赖还在首屏之外。上限记在 `scripts/startup-budget.json`，同一份检查在 `scripts/test/startup-budget.test.mjs` 里随 `pnpm test:scripts` 和 CI 跑。
- **修了测试自身的问题**：`cordis-lifecycle.spec.ts` 的真实 Loader 用例由一个从没有人设过的环境变量关着，去掉开关后通过；`shell-scratch.test.ts` 和 `sandbox-appcontainer` 的 `workspace.test.ts` 各有一条偶发失败的用例；`@actspace/runtime` 里 6 条启动真实 Runtime 的用例（`src/startup/` 下三个 `*-boot.test.ts`）没写时限，补成 60 秒；`@actspace/diagnostics` 补了测试。
- **文档**：测试策略新增「测试要真的在跑」和按范围跑的表；性能约定新增第 9 条（做完的优化要有守卫）和第 10 条（启动预算）；`AGENTS.md`、协作约定、`CONTRIBUTING.md`、PR 模板写明不靠删用例、跳过用例、放宽基线让测试通过；`perf-backlog.md` 记了启动时量到的五项；技术债新增「测试套件遗留」，并删掉「约 20 个测试文件没引入 `vitest`、一直没在跑」那一条（这四个包的 `test` 脚本现在带 `--globals`，核对过那 12 个文件的 165 条用例都在跑）。

### 🧠 Design Intent (Why)

- **输出。** 原来的 `pnpm test` 通过时也打印 4,100 行、224 KB，Agent 每跑一次都要读完。通过的单元没有要看的内容，所以只留失败的部分，完整输出放在文件里按需读。
- **范围。** 全量在 4 核机器上要二十多分钟。大多数改动只碰一两个包，跑改动的包和直接依赖它们的包就能发现绝大多数问题，更远的依赖方留给提 PR 前的全量和 CI。
- **并发。** 第一版一次跑 4 个包、每个包开满 worker，十几个进程抢 4 个核，`@actspace/runtime` 里启动 Host 的用例撞 5 秒和 60 秒的时限，两次全量分别有 9 条和 7 条和改动无关的超时。原来的 `pnpm -r` 没出这个问题，是因为按依赖顺序跑，`runtime` 排在最后、几乎独占机器。CI 的包测试第 2 片早就因为同样的原因限成了 2 个包、各 2 个 worker。限制之后全量一次通过，各包这一段从 13 分钟降到 12 分钟。
- **启动用例的时限。** 每个包单独跑一遍，量出全仓库 9,555 条 Vitest 用例各自的耗时：空闲时超过 1.5 秒又没写时限的有 11 条，其中 6 条是 `runtime` 里启动真实 Runtime 的用例，空闲的 4 核机器上要 1.8～3.3 秒，而 Vitest 默认时限是 5 秒。只改文档和注释的 #167 就因为其中的 `session-storage-boot.test.ts` 超时重跑过一次 CI（提交 `533b28b5`）。同包其他启动 Runtime 的用例都写了 60 秒，这 6 条照这个写法补上。
- **完整性检查。** 测试文件在仓库里不等于它在跑。第一次运行就查出一组从没跑过的用例、13 个只在 Windows 或 macOS 上跑而 CI 没有对应步骤的文件、8 个只能手动打开的环境变量开关。规则做成检查，例外逐条登记并写明原因，清单只该变短。
- **性能守卫。** 性能优化的回归测试散在各个包里，后来的人看不出哪条测试守着哪项优化，删掉或跳过时也没有提示。清单把两者对上，守卫测试被删、被跳过、被开关关掉都会失败。
- **启动预算。** 按仓库的性能约定只量和机器无关的数（个数、字节），不断言毫秒。Host 启动时多 `import` 一个包、渲染端把整页组件写回静态 import，数字会立刻变，留 5% 余量避免小改动误报。预算只能收紧，放宽要用户同意。毫秒在 CI 上也当不了门槛：这个 PR 的一次 CI 里，三个 job 做同样的 `pnpm build:deps` 分别用了 14、20、22 秒，各自的测试步骤也按差不多的比例慢；`仓库脚本与进程级测试` 的测试步骤在近 9 次成功的运行里是 612～1,025 秒。

### 验证

- `pnpm test`（4 核云端 Linux）：118 个单元全部通过，23 分 13 秒，终端输出 24 行、2 KB（每分钟一行进度，最后一行汇总）。改动前同一台机器上是 25 分 27 秒、4,100 行、224 KB，其中 `shell-scratch` 那条用例失败。
- 反向验证，三处都已还原：
  - 在 `packages/core/runtime/dist/index.js` 顶部加 `import "esbuild"`，Host 预算报「多加载了第三方包 esbuild（1 个模块，95 KB）」。
  - 把 `lazy-pages.tsx` 里的 `SettingsPage` 改回静态导出，渲染端预算报首屏 JS 2,346 KB、比预算多 209 KB，并报 `SettingsPage` 不再是独立的 chunk。只加一条不带导出的 `import` 会被构建工具摇掉大半，涨 98 KB，在 5% 余量以内，拦不住。
  - 把客户端追加事件改回每次重扫窗口，新增的计数测试失败（窗口里有 1,000 和 10,000 个事件时分别多看了 200,000 和 2,000,000 次）。
- `pnpm check:test-suite`、`pnpm check:perf-guards`、`pnpm check:startup-budget`、`pnpm check:docs`、`pnpm lint`、`pnpm run ci` 通过。
- 合入 `main`（`e4f41f3d`）后在提交 `4591ba1f` 上再跑一次 `pnpm test`：118 个单元全部通过，22 分 56 秒。
- PR #172 在 `4591ba1f` 上的 CI：`ci.yml` 的 job 全部通过，包括三个平台的构建、两片包测试、三片桌面端测试。`仓库脚本与进程级测试` 跑了 495 条用例（488 条通过，7 条跳过：6 条只在 Windows 或 macOS 上跑，1 条是登记在案的手动开关 `ACTSPACE_UPLOAD_FAULT_DIR`），`main` 上原有的 454 条都在，多出的 41 条是这次新增的。
- CodeQL 在新脚本里报了 3 条，都是正则的写法：`check-startup-budget.mjs` 读 `index.html` 时只认小写的标签；`check-test-suite.mjs` 拼正则时只转义了 `$`；`test-scope.mjs` 的 `TEST_FILE` 把「在测试目录里」和「文件名以 `.test.ts` 结尾」写在一个正则的两个分支里，只有后一个带 `$`。改成标签和属性名不分大小写、用仓库里其他检查脚本同样的整套转义、拆成 `TEST_NAME` 和 `TEST_DIR` 两个正则，行为不变。本地用同一个查询集复查（CodeQL 2.27.7，`security-and-quality`）：改之前复现这 3 条，改之后没有。改完重跑了受影响的 5 个脚本测试文件（41 条用例）、`check:test-suite`、`check:perf-guards` 和 `pnpm lint`。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：新的测试入口在 Windows 和 macOS 上没有跑过，Windows 分支沿用原来的串行、单 worker 和时限参数，只有单元测试覆盖。启动预算只在 Linux 上比对。
- **遗留**：已登记到 `docs/exec-plans/tech-debt-tracker.md` 的「测试套件遗留」和 `docs/exec-plans/perf-backlog.md` 的「启动」。主要几项：13 个只在 Windows、macOS 上跑的测试文件 CI 没有覆盖，其中 12 个补一个 CI 步骤就能跑，1 个要真实音频设备；8 个只能手动打开的测试开关；没有覆盖率数据；全量测试的时间集中在少数几个文件上，每跑一次在系统临时目录里留下约 250 个目录；Host 启动时加载了 TypeScript 编译器、飞书 SDK 和邮件收发的代码，没有配置这些功能也会加载。

### 📚 学习沉淀

- 扩写 `docs/learnings/2026-11/runner-image-rollout-mixes-old-and-new.md`：镜像版本相同时，CI 的机器之间也会差约 1.5 倍。这次对比 `main` 和 PR 的 CI 耗时，脚本测试快了六分钟、包测试第 2 片慢了两分钟，两样都差点算到这次改动头上；取同一步骤（`pnpm build:deps`）和没动过的包的耗时当读数之后，才看出变的是机器。

### 📁 Files Modified

- `scripts/run-tests.mjs`、`scripts/test-scope.mjs`、`scripts/run-script-tests.mjs`、`scripts/quiet-test-reporter.mjs`
- `scripts/check-test-suite.mjs`、`scripts/test-suite-manifest.json`
- `scripts/check-perf-guards.mjs`、`scripts/perf-guards.json`
- `scripts/check-startup-budget.mjs`、`scripts/startup-trace-hook.mjs`、`scripts/startup-budget.json`
- `scripts/test/` 下对应的五个测试文件和两个夹具
- `packages/client/client/src/test/session-store-append-perf.test.ts`、`packages/composition/cordis-adapter/tests/cordis-lifecycle.spec.ts`、`packages/core/runtime/src/test/shell-scratch.test.ts`、`packages/core/runtime/src/startup/` 下的 `session-storage-boot`、`harness-stats-boot`、`subscription-boot` 三个测试文件、`packages/sandbox/sandbox-appcontainer/src/test/workspace.test.ts`、`packages/util/diagnostics/src/test/diagnostics.test.ts`、`packages/util/diagnostics/tsconfig.json`
- `package.json`、`AGENTS.md`、`README.md`、`CONTRIBUTING.md`、`.github/PULL_REQUEST_TEMPLATE.md`
- `docs/design-docs/agent-plugin-runtime/agent-testing.md`、`docs/coding-standards/perf-memory-conventions.md`、`docs/CICD.md`、`docs/REPO_COLLAB_GUIDE.md`、`docs/exec-plans/perf-backlog.md`、`docs/exec-plans/tech-debt-tracker.md`、`docs/learnings/2026-11/runner-image-rollout-mixes-old-and-new.md`
