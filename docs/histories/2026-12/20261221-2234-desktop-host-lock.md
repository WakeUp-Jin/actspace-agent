## [2026-12-21 22:34] | Task: 桌面主进程不再加载、桌面端不再安装 Host 的代码

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核，Node 22.24.0，Electron 45.2.3）`

### 📥 User Query

> 后续项里选了「把桌面主进程用的三个 admin 函数挪到依赖少的包里：主进程启动少加载 60 个文件，安装包少装约 37 MB 用不到的包」，单独一个 PR。

### 🛠 Changes Overview

**Scope:** 新包 `packages/host/host-lock`；`packages/host/agent-host`、`packages/session/session-persistence-jsonl`、`packages/session/session-journal`、`packages/sandbox/sandbox` 的入口；`apps/desktop` 主进程的两处 import 和依赖；`scripts/startup-budget.json`、`scripts/perf-guards.json`、`scripts/test`；CI 的 Windows 步骤；文档。

**先说和选项里写的不一样的地方。** 选项里的「60 个文件只因为 `admin` 才加载」是我前一天记错的：当时按「谁第一个 import 它」归的账，不是「只有谁 import 它」。60 个里有 21 个（`cordis-adapter` 的 18 个和三个 cordis 第三方包）`@actspace/sandbox` 的主入口也会带进来，主进程找随包 nono 时引的就是这个主入口。所以只搬三个函数，主进程少加载的是 35 个文件（少 39 个，新包和租约自己要 4 个）。要到选项里说的数，还得改第二处，这个 PR 一起改了，各一个提交。

**Key Actions:**

- **新包 `@actspace/host-lock`**（库，不是插件）：`readHostOwner`、`verifyHostOwner`、`acquireDesktopLauncher` 从 `agent-host` 的 `admin.ts` 原样搬过来，函数体没有改。另导出 `hostLockConflict`、`sameHostOwner`，`HostAdmin` 接着用同一个错误和同一种比较。
- **两个包加了只带一个文件的入口**：JSONL 包的 `./writer-lease`、`./process-start`，日志包的 `./errors`。`writer-lease.ts` 改从 `@actspace/session-journal/errors` 取 `SessionError`。`host-lock` 只引这两个 JSONL 入口和 `@actspace/shared/host-protocol`，除共享契约外一共加载四个文件。
- **桌面端的依赖**：`dependencies` 里 `@actspace/agent-host` 换成 `@actspace/host-lock`。`agent-host` 还有两条主进程测试在用它的 `node-ports`，挪到 `devDependencies`。
- **`agent-host`**：`admin.ts`、`model-command.ts` 从 `@actspace/host-lock` 取这几个函数；`./admin` 入口和对应的 `typesVersions` 没有人用了，删掉。`@actspace/agent-host` 的主入口不再导出这三个函数。
- **主进程找随包 nono**（`sandbox-resources.ts`）：`findBundledNono`、`repoNonoPath` 改从已有的 `@actspace/sandbox/node-ports` 取，它只引 `shared`。
- **`typesVersions`**：桌面主进程按 CommonJS 编译，类型解析用 node10，不读 `exports`。JSONL 包给 `writer-lease`、沙箱包给 `node-ports` 各加一条。不加的话编译照样通过，但 `acquireDesktopLauncher` 返回的租约类型会悄悄变成 `any`（用 `tsc --traceResolution` 看到「was not resolved」，加了之后解析到 `dist/writer-lease.d.ts`）。
- **启动预算**：`desktopMain` 收紧到 213 个文件（现在 202 个加 5%），第三方包的名单只剩 `ws`。
- **测试**：
  - `admin-release.test.ts` 跟着代码搬到 `host-lock/src/test/release.test.ts`（它给被测模块换掉 `node:fs/promises`，得和代码在一个包里）。
  - `admin-export.test.ts` 测的是删掉的 `./admin` 入口，换成 `host-lock/src/test/load.test.ts`：在子进程里挂加载钩子，加载构建产物，除 `shared` 外加载到的文件必须正好是那四个。
  - 新加 `owner.test.ts` 四条：读到的记录和锁上的一致、改任何一个字段都核对不过、释放后读不到；锁还在但进程启动时间对不上时核对不过（`verifyHostOwner` 的这条分支原来没有用例走到）；不是 Host 写的锁被拒绝；启动器的锁按真实目录算、和 Host 的锁分开。
  - `scripts/test/desktop-runtime.test.mjs` 加一条：从各包的 `package.json` 算出桌面端的生产依赖会装哪些包，和名单（10 个工作区包、8 个第三方包）逐个比。
  - CI 的「Windows Host, Space and background tasks」加上 `@actspace/host-lock`，搬走的用例照旧在 Windows 上跑。
- **登记**：守卫 `desktop-main-without-host`；契约矩阵的包清单、构建图、共享模块名单（多一条 `@actspace/session-journal/errors`）、lockfile；包地图、`host/` 目录和三个包的 README；架构总览；性能清单已完成表加一行，并更正前一天那一行里的「60 个」；技术债「构建 / 安装包体积」① 改成还剩的部分；发布记录一条。

**量到的数（4 核 Linux）：**

| 量的是什么 | 改之前（`31285b8a`） | 只搬三个函数（`64504419`） | 两处都改（`b28bb8a8`） |
|---|---|---|---|
| 主进程到输入框可用时加载的脚本文件 | 267 | 232 | 202 |
| 其中自己的代码 | 1,342,987 字节 | 约 1,135 KB | 1,041,389 字节 |
| 其中第三方 | 237,526 字节，4 个包 | 约 232 KB，4 个包 | 134,890 字节，只有 `ws` |
| 桌面端自己的 `node_modules` | 59.0 MB、5,487 个文件、140 个包 | 没有单独量 | 23.3 MB、595 个文件、24 个包 |
| 同一个目录用 `tar -czf` 压出来 | 11.8 MB | 没有单独量 | 4.7 MB |

- 加载的文件数：`xvfb-run -a node scripts/check-startup-budget.mjs --desktop-main --list`，从源码启动真实的 Electron。
- 加载用时：用自带的 Electron 以 Node 模式单独加载改了引用的两个编译产物（`service.js`、`sandbox-resources.js`），新旧交替各 30 次取中位数，括号里是最小和最大：59.4（56.4–71.7）→ 34.5（31.2–37.0）毫秒，常驻内存 108.8 → 104.6 MiB。从启动到输入框可用在这台机器上是 2.6–2.8 秒，大头是等本机服务就绪，少的这 25 毫秒在整段时间里看不出来。
- `node_modules`：同一个干净工作区路径里改前改后各做一次 `pnpm --filter @actspace/desktop build`、`pnpm deploy --prod --legacy`、`scripts/prune-deploy-dir.sh`，再跑 `scripts/check-desktop-runtime.mjs <部署目录>`（两次都通过）。改之前的又重做了一遍，59,040,071 和 59,040,185 字节，包的名单一样。
- 不再装的是 `agent-host` 自己和它带进来的 116 个包，里面有模型 SDK（`openai`、`@google/genai`、`@anthropic-ai/sdk`、`pi-ai`、AWS SDK）；新装的只有 `host-lock`。合计少 35.8 MB。

### 🧠 Design Intent (Why)

- **为什么新建一个包，不把函数放进已有的包。** 三个函数要用写入租约。放进 `@actspace/shared` 会让最底层的契约包依赖存储实现；放进 JSONL 包，存储实现就得知道 Host 的锁目录和启动方式。`host/` 是装配层，本来就允许依赖 JSONL 这个实现包（`agent-host` 一直这样用），新包只是把这段代码连同这条依赖搬出来。
- **为什么给 JSONL 包加入口，不把写入租约单独拆成包。** 拆出去包的关系更干净，桌面端也能少装 JSONL 包和日志包。但租约的用例和存储的用例混在 `storage.test.ts`、`recovery-boundaries.test.ts` 里，共用对 `node:fs/promises` 的故障注入，要一起拆，改动大得多。这次只加入口，租约和它的测试都没有动位置。拆包记在技术债里。
- **为什么 `SessionError` 还是日志包的那个类。** `agent-service` 拿不到写锁时靠 `isSessionError(error) && error.code === "SESSION_WRITER_LOCKED"` 重试，认的是错误的名字。在新包里另写一个同名的类就成了两份要手工保持一致的东西，所以给日志包的 `errors.ts` 开一个入口（这个文件没有 import）。
- **为什么删掉 `./admin` 入口，不留着转发。** 仓库里已经没有人引它。留着的话它还是会加载整个 `admin.ts`，下一个从它取函数的人又把 Host 的代码带进来。
- **为什么第二处改动放在同一个 PR。** 用户选这一项要的是那两个数。只搬函数达不到，而第二处是同一类改动（主进程改引依赖少的入口），改一行加一条 `typesVersions`。
- **为什么桌面端装哪些包用一份写死的名单。** `pnpm deploy` 按 `dependencies` 装，不看主进程实际引了什么：懒加载地引回 `agent-host`，启动预算看不出来，安装包却又多 36 MB。名单只有工作区包和它们直接依赖的第三方包，从 `package.json` 算，不用装依赖，第三方包自己的依赖变了不会误报。往这条依赖链上加包是少有的、该有人看一眼的事。
- **为什么 `load.test.ts` 数的是实际加载的文件。** 只检查源码里的 import 写法，拦不住 `writer-lease.ts` 以后多引一个重的模块。在子进程里真的加载一次，任何一层多带进来一个文件都会失败。
- **发布记录写了一条。** 前一天「安装包更小」那条是先例。下载包小了约 7 MB 这个数，是把桌面端的 `node_modules` 单独用打包时的 `tar -czf` 压了比出来的，没有打整个安装包。
- **反向核对。** 七处改坏，每处对应的用例都失败，改回去通过：`host-lock` 改引 JSONL 包的主入口（`load.test.ts` 报多出 54 个文件）；`writer-lease.ts` 改回引整个日志包（多出 40 个）；`verifyHostOwner` 去掉进程启动时间的比较；`sameHostOwner` 去掉启动方式的比较；锁记录的启动方式放宽成任何字符串；启动器的锁拿到 Host 的锁目录里（以上四处各让 `owner.test.ts` 的一条失败）；`sandbox-resources.ts` 改回引沙箱包的主入口（启动预算报 6 处超出，`platform.test.mjs` 那条用例失败）。另外把 `@actspace/agent-host` 加回桌面端的 `dependencies`，名单那条用例失败并列出多出来的包。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 只在 Linux 上量过、跑过。`host-lock` 的用例在 CI 的 Windows 任务里会跑；主进程的启动预算那条用例只在 CI 的 Linux 上跑。Windows 和 macOS 上主进程少加载多少没有量。
  - 没有打完整的安装包，也没有从安装包启动。量的是打包脚本里「生产部署加裁剪」这一步的结果，并用 `check-desktop-runtime.mjs` 的部署模式核对了编译产物的引用都解析得到。发布流程校验 Linux 安装包时会用解开的安装包再跑一次启动预算。
  - 用时只在这台云端机器上量过，文件都在页缓存里。
- **行为上的变化**：`@actspace/agent-host` 不再导出 `readHostOwner`、`verifyHostOwner`、`acquireDesktopLauncher`，`@actspace/agent-host/admin` 这个入口没有了。仓库里的引用都改了；Host 的行为没有变。
- **遗留**（登记在 `docs/exec-plans/tech-debt-tracker.md`「构建 / 安装包体积」①）：桌面端自己的 `node_modules` 还有 23.3 MB，其中 21.6 MB、15 个包主进程和 preload 走不到，`typescript` 占 19.9 MB。它是 `@actspace/cordis-adapter` 的生产依赖，而沙箱包、JSONL 包、日志包都依赖 `cordis-adapter`。两种去法要用户定：把主进程用的那几样放到不依赖 `cordis-adapter` 的包里；或者打包时按编译产物的引用删掉走不到的包。
- **顺带看到、没有动的**：
  - 根 `package.json` 的 `dependencies` 里有 `@actspace/context-texts`。`pnpm deploy --legacy` 把它和它用的 `yaml`（共 0.6 MB）也放进了桌面端的部署目录，没有任何包引用。
  - `packages/README.md` 第 3 节关于实现包、`host/*` 的两句话没有脚本核对，这次是手改的。

### 📁 Files Modified

- `packages/host/host-lock/`（新包：`src/index.ts`、`src/test/{load,owner,release}.test.ts`、`package.json`、`tsconfig.json`、`tsconfig.build.json`、`README.md`）
- `packages/host/agent-host/src/admin.ts`、`src/model-command.ts`、`src/test/admin.test.ts`、`package.json`、`tsconfig.build.json`、`README.md`
- `packages/session/session-persistence-jsonl/package.json`、`src/writer-lease.ts`、`README.md`
- `packages/session/session-journal/package.json`
- `packages/sandbox/sandbox/package.json`
- `apps/desktop/package.json`、`src/main/service.ts`、`src/main/verify-desktop.ts`、`src/main/sandbox-resources.ts`
- `scripts/startup-budget.json`、`scripts/perf-guards.json`、`scripts/contract-matrix/source-registry.mjs`
- `scripts/test/desktop-runtime.test.mjs`、`scripts/test/desktop-service.test.mjs`、`scripts/test/desktop-forwarding.test.mjs`
- `.github/workflows/ci.yml`
- `packages/core/runtime/src/harness/shared-modules.generated.ts`、`docs/design-docs/agent-plugin-runtime/agent-contract-matrix.generated.md`、`pnpm-lock.yaml`（生成的）
- `packages/README.md`、`packages/host/README.md`、`docs/ARCHITECTURE.md`
- `docs/exec-plans/perf-backlog.md`、`docs/exec-plans/tech-debt-tracker.md`、`docs/releases/feature-release-notes.md`、`docs/learnings/2026-12/loaded-modules-debugger-not-require-cache.md`
