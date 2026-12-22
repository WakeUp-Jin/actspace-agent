## [2026-12-23 07:55] | Task: 修 main 上红的启动预算：桌面主进程用到引擎路径时才加载外部引擎驱动

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核、16 GB）`

### 📥 User Query

> User questions responses: Question next_items_7: Selected option(s) fix_main_red, follow_bottom, jsdom31_shim, cn_rewrite Question pr_split_7: Selected option(s) main_fix_alone_rest_one

这一份只记 `fix_main_red`。提问里的原话：「修 main 上现在红的两处：先试不改名单和预算的修法，走不通再问你」。分法是「修 main 的单独一个 PR，其余并成一个」，另外三项在另一个 PR 里，另记一份。

### 🛠 Changes Overview

**Scope:** `apps/desktop` 主进程的 `engine-paths.ts` 和一条新用例，性能守卫清单，性能待办

外部引擎路径设置（`20261222-2322-engine-paths.md`）合并后，`main` 自己的 CI 红在两处。这一份修了第一处，第二处等用户定。

**第一处：启动预算（已修，预算没有动）**

- 现象：「构建与原生验证 (ubuntu-latest)」里 `scripts/test/platform.test.mjs` 的启动预算用例失败，桌面主进程到输入框能用时加载的自己的代码是 1087 KB，预算 1068 KB。
- 原因：`ipc/native.ts` 在启动时引入 `main/engine-paths.ts`，后者静态引入了 `@actspace/engine-driver` 的根入口。驱动整个包（两种引擎的启动、协议、进程管理，8 个文件 48,854 字节）跟着在每次启动时加载，而它只有「设置 › 工具」读路径、检查所选文件时用得到。
- 改法：`engine-paths.ts` 里把静态引入换成第一次用到时才 `import()`，`get`、`select` 里各等一次。`ipc/native.ts` 和驱动没有动。
- 量到的数（4 核 Linux，从源码启动到输入框可用，改前改后各量一次）：

  | | 脚本文件 | 自己的代码 | 第三方代码 |
  |---|---|---|---|
  | 改前 | 213 个 | 1,113,338 字节 | 134,890 字节 |
  | 改后 | 205 个 | 1,066,099 字节 | 134,890 字节 |
  | 预算 | 213 个 | 1,093,459 字节 | 141,635 字节 |

  少的是驱动的 8 个文件；`engine-paths.js` 自己多 1,615 字节（编译出来的动态引入辅助函数）。
- 新用例 `apps/desktop/src/main/test/engine-paths-startup.test.ts`：引入 `engine-paths`、建好三个处理函数时驱动还没有加载，第一次读路径时才加载。它在改之前失败。
- 性能守卫清单（`scripts/perf-guards.json`）加一项 `desktop-main-engine-driver-on-demand`，登记这条新用例和启动预算那条用例；清单从 45 项变成 46 项。性能待办的「已完成」表加一行。

**第二处：桌面端装哪些包的名单（没有动，等用户定）**

- 现象：「仓库脚本与进程级测试」里 `scripts/test/desktop-runtime.test.mjs` 报桌面端多装了 `@actspace/engine-driver`（名单上是 18 个包）。
- 为什么没有找到不改名单的修法：主进程确实要用驱动里的两个函数（`inspectEnginePath`、`checkEngineCommand`）。设计上路径只在桌面端读写、所选文件由主进程自己运行 `--version` 检查，Host 协议不提供读写路径的接口，所以不能改成让 Host 去查。这两个函数要用驱动里的自动查找（登录 shell 的 PATH、NVM 目录、运行 `--version`），名单上已有的 18 个包里没有合适放它们的地方：`@actspace/shared` 是协议和纯函数，不启动子进程；其余是锁、沙箱、会话存储、Python 运行时。
- 可以选的两种改法都要动名单：名单里加上 `@actspace/engine-driver`（它自己的两个依赖已经在名单里，多装的只有它一个，`dist` 目录约 170 KB）；或者把查找和检查拆成一个新的小包，名单里加那个小包。

### 🧠 Design Intent (Why)

- **为什么在 `engine-paths.ts` 里按需加载，不在 `ipc/native.ts` 里**：要驱动的是 `engine-paths.ts`，由它自己决定什么时候加载，`ipc/native.ts` 注册处理函数的写法不用变；原有的集成用例（`engine-paths.test.ts`）走的还是同一个接口。
- **为什么不改预算**：`scripts/check-startup-budget.mjs` 开头写的修法顺序里，启动时用不到的代码先改成用到时再加载，改预算排在最后，而且要用户同意。
- **为什么名单那一处不自己改**：用户定的是「先试不改名单和预算的修法，走不通再问你」。

### 验证

- 新用例改之前失败（引入时驱动已经加载了 1 次），改之后通过。桌面端主进程全部测试通过（58 个文件，705 条）。
- `node scripts/check-startup-budget.mjs --desktop-main --list`（`xvfb-run`）：改前报「比预算 1068 KB 多了 19 KB」，改后通过。CI 里失败的那条用例单独跑（`ACTSPACE_TEST_DESKTOP=1`，只选这一条）通过。
- 在真的 Electron 里走了一遍（Linux，`xvfb`，全新的数据目录，PATH 里没有两个命令行工具，系统文件选择器的返回值由脚本替换）：
  - 启动到输入框能用：主进程加载过 205 个脚本，没有驱动的。
  - 打开「设置 › 工具」：两行都显示「自动查找」和「未找到可用的命令。」，驱动的 8 个文件这时才加载。
  - 取消选择：不变。选一个版本输出不是 Claude Code 的文件：报「指定路径无法运行 Claude Code，请重新选择或恢复自动查找。」，原来的状态不变。选一个对的：显示「自定义」和路径，`engine-paths/claude-code.json` 里记下了路径。恢复自动查找：回到「自动查找」，文件里不再有路径。
- `pnpm lint`、桌面端类型检查、`npm run ci`（含 `check-desktop-runtime.mjs`）、`check:current-docs`、`check:perf-guards`（46 项）、`check:guard-data`（「守卫数据没有放宽」）通过。

### Unverified & Leftovers（未验证与遗留）

- 没有在 macOS 和 Windows 上跑真的 Electron。编译产物里按需加载走的是和原来静态引入同一个 `require`，CI 的三端构建会各启动一次桌面端，但不会打开「设置 › 工具」。
- `scripts/test/desktop-runtime.test.mjs` 的名单用例还是红的，「仓库脚本与进程级测试」和「CI 汇总」跟着红，等用户定改法。

### 📁 Files Modified

- `apps/desktop/src/main/engine-paths.ts`
- `apps/desktop/src/main/test/engine-paths-startup.test.ts`
- `scripts/perf-guards.json`
- `docs/exec-plans/perf-backlog.md`
