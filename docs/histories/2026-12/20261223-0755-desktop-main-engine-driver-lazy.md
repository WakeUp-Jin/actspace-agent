## [2026-12-23 07:55] | Task: 修 main 上红的两处：桌面主进程用到引擎路径时才加载外部引擎驱动，桌面端装哪些包的名单加上这个驱动

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核、16 GB）`

### 📥 User Query

> User questions responses: Question next_items_7: Selected option(s) fix_main_red, follow_bottom, jsdom31_shim, cn_rewrite Question pr_split_7: Selected option(s) main_fix_alone_rest_one

这一份只记 `fix_main_red`。提问里的原话：「修 main 上现在红的两处：先试不改名单和预算的修法，走不通再问你」。分法是「修 main 的单独一个 PR，其余并成一个」，另外三项在另一个 PR 里，另记一份。

名单那一处没有找到不改名单的修法，问了用户，回答是：

> Question desktop_package_list: Selected option(s) add_engine_driver

选项的原话：「名单加上 @actspace/engine-driver，18 个变 19 个，改动加在 #256 上」。另一个选项是把读路径、检查文件的两个函数拆成一个新的小包。

### 🛠 Changes Overview

**Scope:** `apps/desktop` 主进程的 `engine-paths.ts` 和一条新用例，桌面端装哪些包的名单（`scripts/test/desktop-runtime.test.mjs`），性能守卫清单，性能待办，架构文档

外部引擎路径设置（`20261222-2322-engine-paths.md`）合并后，`main` 自己的 CI 红在两处。第一处没有动预算就修了；第二处绕不开名单，用户定了把驱动加进名单。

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

**第二处：桌面端装哪些包的名单（用户定了加上 `@actspace/engine-driver`，18 → 19）**

- 现象：「仓库脚本与进程级测试」里 `scripts/test/desktop-runtime.test.mjs` 报桌面端多装了 `@actspace/engine-driver`（名单上是 18 个包）。
- 为什么没有找到不改名单的修法：主进程确实要用驱动里的两个函数（`inspectEnginePath`、`checkEngineCommand`）。设计上 Host 协议不提供读写路径的接口，当前路径由主进程自己查、所选文件由主进程自己运行 `--version` 检查，所以不能改成让 Host 去查。这两个函数要用驱动里的自动查找（登录 shell 的 PATH、NVM 目录、运行 `--version`），名单上已有的 18 个包里没有合适放它们的地方：`@actspace/shared` 是协议和纯函数，不启动子进程；其余是锁、沙箱、会话存储、Python 运行时。
- 改动：名单里加上 `@actspace/engine-driver`，用例名里的 18 改成 19，用例上面的注释写明为什么装它；`scripts/perf-guards.json` 里 `desktop-main-without-host` 登记的用例名跟着改；`docs/ARCHITECTURE.md` 的 `apps/desktop` 一节补一句。
- 多装了什么：照发布脚本的做法把桌面端的生产依赖部署出来再清理（`pnpm --filter @actspace/desktop --prod deploy --legacy`，然后 `scripts/prune-deploy-dir.sh`），多出来的只有这个包自己的目录；它的两个依赖（`@actspace/host-methods`、`@actspace/shared`）本来就在名单里。本机量到的是 12 个文件、119,735 字节，其中 `dist/.tsbuildinfo` 62,717 字节是本机增量构建留下的（技术债表 2026-12-20「构建 / 安装包体积」②，CI 从干净检出构建，没有这个文件）。去掉它是 11 个文件、57,018 字节：9 个 JS 文件 48,901 字节，加上 `package.json` 和 `README.md`。提问时给用户的数「约 170 KB」是清理之前 `dist` 目录的大小，把类型声明、source map 和 `.tsbuildinfo` 也算进去了，偏大。
- 这一处算放宽守卫：`pnpm check:guard-data` 列出 1 处，是性能守卫清单里 `desktop-main-without-host` 登记的用例换了名字。用户同意了改名单；PR 上的「守卫数据检查」要等用户本人加 `允许放宽守卫` 标签才通过。

### 🧠 Design Intent (Why)

- **为什么在 `engine-paths.ts` 里按需加载，不在 `ipc/native.ts` 里**：要驱动的是 `engine-paths.ts`，由它自己决定什么时候加载，`ipc/native.ts` 注册处理函数的写法不用变；原有的集成用例（`engine-paths.test.ts`）走的还是同一个接口。
- **为什么不改预算**：`scripts/check-startup-budget.mjs` 开头写的修法顺序里，启动时用不到的代码先改成用到时再加载，改预算排在最后，而且要用户同意。
- **为什么名单那一处先问再改**：用户定的是「先试不改名单和预算的修法，走不通再问你」；名单是用例的期望值，改它按约定要用户同意。
- **为什么加整个驱动，不拆小包**：用户选的。拆出来的小包装进去的代码更少（驱动里启动引擎、对话的代码不进桌面端），但多一个包要维护，驱动要改成从它转出查找逻辑；整个驱动清理后只有 57 KB，而且启动时不加载。

### 验证

- 新用例改之前失败（引入时驱动已经加载了 1 次），改之后通过。桌面端主进程全部测试通过（58 个文件，705 条）。
- `node scripts/check-startup-budget.mjs --desktop-main --list`（`xvfb-run`）：改前报「比预算 1068 KB 多了 19 KB」，改后通过。CI 里失败的那条用例单独跑（`ACTSPACE_TEST_DESKTOP=1`，只选这一条）通过。
- 在真的 Electron 里走了一遍（Linux，`xvfb`，全新的数据目录，PATH 里没有两个命令行工具，系统文件选择器的返回值由脚本替换）：
  - 启动到输入框能用：主进程加载过 205 个脚本，没有驱动的。
  - 打开「设置 › 工具」：两行都显示「自动查找」和「未找到可用的命令。」，驱动的 8 个文件这时才加载。
  - 取消选择：不变。选一个版本输出不是 Claude Code 的文件：报「指定路径无法运行 Claude Code，请重新选择或恢复自动查找。」，原来的状态不变。选一个对的：显示「自定义」和路径，`engine-paths/claude-code.json` 里记下了路径。恢复自动查找：回到「自动查找」，文件里不再有路径。
- `pnpm lint`、桌面端类型检查、`npm run ci`（含 `check-desktop-runtime.mjs`）、`check:current-docs`、`check:perf-guards`（46 项）、`check:guard-data`（「守卫数据没有放宽」）通过。以上是改名单之前的结果。
- 改名单之后：`scripts/test/desktop-runtime.test.mjs` 的 5 条都通过（改之前名单那一条失败，报多出来 `@actspace/engine-driver`）；`pnpm test` 全量通过（123 个单元；「脚本与进程级测试」571 条里 564 通过、0 失败、7 跳过）；`pnpm lint`、`npm run ci`、`check:docs`、`check:current-docs`、`check:perf-guards`（46 项）通过；`check:guard-data` 只列出上面说的那 1 处放宽。

### Unverified & Leftovers（未验证与遗留）

- 没有在 macOS 和 Windows 上跑真的 Electron。编译产物里按需加载走的是和原来静态引入同一个 `require`，CI 的三端构建会各启动一次桌面端，但不会打开「设置 › 工具」。
- 名单的改动让「守卫数据检查」失败，要用户本人给 PR 加 `允许放宽守卫` 标签；放行只对加标签时的那个提交有效，之后分支再有新提交要去掉再加一次。
- 量安装包里多装了什么，用的是本机部署出来的目录，没有解开 CI 打的安装包核对。

### 📁 Files Modified

- `apps/desktop/src/main/engine-paths.ts`
- `apps/desktop/src/main/test/engine-paths-startup.test.ts`
- `scripts/test/desktop-runtime.test.mjs`
- `scripts/perf-guards.json`
- `docs/exec-plans/perf-backlog.md`
- `docs/ARCHITECTURE.md`
