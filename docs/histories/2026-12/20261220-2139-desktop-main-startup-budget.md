## [2026-12-20 21:39] | Task: 桌面主进程加进启动预算，安装包里的主进程按同一份上限核对

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核），Node.js 22 和 pnpm，Electron 45.2.3；Linux 安装包在这台机器上用 scripts/release-package.sh 打出来`

### 📥 User Query

> （在后续事项里选了这一项）把桌面主进程加进启动预算，防止 TypeScript 这类大依赖再被带进来，并在安装包里核对一次。单独一个 PR。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（启动验收的报告）、`scripts/`（启动预算脚本、原生回归用例、守卫数据检查和两份清单）和对应文档。主进程启动时加载什么没有改。

**Key Actions:**

- **主进程报告它加载过的脚本文件**：`apps/desktop/src/main/verify-desktop.ts` 在发出「输入框能用了」的报告时，多带一个 `modules`，是这个进程到这时加载过的每个脚本文件。取法是在进程里打开一次调试器：调试器一打开就把进程里已有的脚本逐个报一遍，CommonJS 和 ES 模块都在里面。这段代码只在 `ACTSPACE_VERIFY_DESKTOP=1` 的启动验收里执行。
- **预算多一节 `desktopMain`**：`scripts/startup-budget.json` 里和 `host` 同样的四个字段。现在的数是 267 个脚本文件、自己的代码 1,336,772 字节、第三方 237,526 字节，上限各留 5%：281、1,403,611、249,403；允许的第三方包是 `ws`、`@deepseek-ai/cordis`、`@deepseek-ai/cordis-plugin-loader`、`@deepseek-ai/cosmokit`。
- **量和比**：`scripts/check-startup-budget.mjs` 多了 `measureDesktopMain()` 和 `--desktop-main`。比较用的函数原来只给 Host 用，现在两个进程共用，改名成 `compareProcess`、`summarizeModules`，提示里按进程换称呼。`moduleOwner` 认得安装包里装在 `node_modules` 下面的工作区包，仍算自己的代码。
- **用例**：`scripts/test/platform.test.mjs` 在 `ACTSPACE_TEST_DESKTOP=1`（或给了安装包）时多一条，只在 Linux 上登记：再启动一次桌面端，把主进程加载的代码和 `desktopMain` 比。CI 的「构建与原生验证」每个 PR 从源码跑它；发布流程校验 Linux 安装包时跑的是同一个文件，所以安装包里的主进程也按这份上限核对。登记进了 `scripts/perf-guards.json` 的 `startup-budget`。
- **守卫数据检查**：`scripts/check-guard-data.mjs` 认得 `desktopMain` 这一节，上限变大、允许的包变多算放宽。
- **文档**：性能与内存约定第 10 条、CI/CD 说明、性能待办的「启动」一节和已完成表、技术债「构建 / 安装包体积」一行。
- **学习沉淀**：新增 `docs/learnings/2026-12/loaded-modules-debugger-not-require-cache.md`，讲三种「看进程加载了哪些模块」的取法各看得到什么。

### 🧠 Design Intent (Why)

S1 做完后，桌面主进程不再加载 TypeScript 编译器是打安装包时手工量出来的，没有东西守着。主进程入口的第一行 import 经 `@actspace/agent-host/admin` 走到 `@actspace/cordis-adapter`，那里任何一个文件顶部多一行 import，8,899 KB 的编译器就会在 `app.whenReady` 之前同步加载回来，Host 的预算看不到这件事。

**为什么让主进程自己报告。** Host 的预算是用 `node --import` 往进程里注入一个记录模块加载的钩子量的。桌面端从源码启动时也能这样做（`electron -r`），但安装包里量不了：实测安装包的可执行文件带 `-r` 启动，钩子没有被加载；放进 `NODE_OPTIONS`，Electron 报「Most NODE_OPTIONs are not supported in packaged apps」。改成由启动验收那段代码在报告时列出已加载的脚本，源码和安装包走的是同一条路，量到的数可以直接比：两边都是 267 个文件，字节数一字节不差。这样安装包不是「核对过一次」，而是每次发布都核对。

两种取法对过一遍：从源码启动时，注入钩子记到 268 个文件，调试器报 267 个脚本，差的那一个是 `apps/desktop/package.json`（钩子把 JSON 也记下来，它不是脚本）。连跑 3 次，两边的名单都不变。

**为什么用例只在 Linux 上登记。** 预算本来就只在 Linux 上比对。这条用例要多启动一次 Electron，在另外两个平台上只能得到「量得出来」，而原有的启动用例已经在三个平台上执行了取名单的那段代码。

**为什么不放进 `pnpm test`。** 它要真实的 Electron、渲染端的构建产物和显示环境，和原有的桌面启动用例一样由 `ACTSPACE_TEST_DESKTOP` 打开。本地要看就跑 `node scripts/check-startup-budget.mjs --desktop-main`。

**反向核对。** 在编译产物 `packages/composition/cordis-adapter/dist/module-imports.js` 顶部加一行 `import "typescript"`，从源码启动的用例失败；在解开的安装包里对同一个文件做同样的改动，用例同样失败。两处报的都是：

```text
桌面主进程启动时多加载了第三方包 typescript（1 个模块，8899 KB）。启动时用不到就改成用到时再 import；确实要在启动时加载，把它加进预算的 desktopMain.externalPackages
桌面主进程启动时加载的第三方代码是 9131 KB，比预算 244 KB 多了 8887 KB。用 --list 看各个包占了多少
```

再换一个 ES 模块写的小包试（`import "@deepseek-ai/cordis-plugin-timer"`，3,961 字节），用例也失败，报「多加载了第三方包 @deepseek-ai/cordis-plugin-timer」。只看 `require.cache` 的检查看不到这一种。改动都已还原。

**量的时候看到的一件事。** 267 个文件里有 60 个（369 KB）只因为 `@actspace/agent-host/admin` 才加载：会话日志、JSONL 持久化、插件制品核对和 cordis，四个第三方包里除 `ws` 之外的三个也是这样进来的。主进程只用 `admin` 的三个函数。这一条技术债里已经有（「构建 / 安装包体积」的 ①，从安装包体积的角度记的；#218 合并之前它是 ②），这次在那一行补了收紧预算的后续动作，没有另外动代码。

**合并 main（2026-12-21）。** 用户先合并了 #214、#215、#217、#218、#219，这个分支和 `main` 在技术债「构建 / 安装包体积」一行上冲突：#218 去掉了评估命令行包那一项，剩下两项重新编号。取 `main` 上的这一行，把这次加的那句放回现在的 ①，性能待办里指向它的编号跟着改。合并后重新构建桌面端量了 4 次，主进程加载的仍是 267 个文件、1,336,772 和 237,526 字节、同样 4 个包，这五个 PR 没有改变主进程启动时加载的东西，预算和文档里的数都不用动。

### Unverified & Leftovers（未验证与遗留）

- **PR 上的「守卫数据检查」报两处，用户确认后放行**：这个检查用目标分支上的 `scripts/check-guard-data.mjs` 判断。它不认识预算里新加的 `desktopMain` 一节，按规则「看不懂的改动按放宽报」；判断用的脚本自己被改也会报。这两处都不是放宽，但脚本分不清，要维护者看过后给 PR 加「允许放宽守卫」标签才通过。本地用目标分支上的脚本跑过（合并 `main` 前后各一次），报的就是这两处，没有别的。用户 2026-12-21 看过这两处后确认，让 Agent 代加这个标签；仓库里原来没有这个标签。放行只对加标签时的那个提交有效，所以标签在合并 `main` 的提交推上去之后才加。
- **未验证**：macOS、Windows 的安装包里主进程加载了什么没有比对，预算只在 Linux 上比。这两个平台上取脚本名单的那段代码由 CI 验过：提交 `98c46f64` 上三个平台的「构建与原生验证」都通过，原有的启动用例会执行它。
- **发布流程里的那一次跑过两处**：在这台机器上用最终的代码打出 Linux 安装包，再跑发布流程校验它的那条命令（`bash scripts/ci-linux-desktop.sh archive node scripts/desktop-release.mjs verify`），7 条用例全过，其中第 7 条是新加的。这个 PR 改了 `platform.test.mjs` 和 `verify-desktop.ts`，触发了 `release.yml`：提交 `98c46f64` 上四个平台的打包和校验都通过，Linux 安装包那一次也是 7 条全过。
- **遗留**：主进程只在安装包里才走的代码（`app.isPackaged` 为真的分支）如果带进新的依赖，PR 上从源码启动的用例看不到，要到合并后发布流程校验安装包时才失败。改主进程的 PR 不会触发打包，这是原有的取舍，没有动。

### 📁 Files Modified

- `apps/desktop/src/main/verify-desktop.ts`
- `scripts/check-startup-budget.mjs`
- `scripts/startup-budget.json`
- `scripts/check-guard-data.mjs`
- `scripts/perf-guards.json`
- `scripts/test-suite-manifest.json`
- `scripts/test/platform.test.mjs`
- `scripts/test/startup-budget.test.mjs`
- `scripts/test/guard-data-check.test.mjs`
- `docs/coding-standards/perf-memory-conventions.md`
- `docs/CICD.md`
- `docs/exec-plans/perf-backlog.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/learnings/2026-12/loaded-modules-debugger-not-require-cache.md`
- `docs/learnings/README.md`
