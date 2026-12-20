## [2026-12-20 11:20] | Task: 两套前端体积检查并成一套，收紧上限，给两项体积优化登记守卫

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核）`

### 📥 User Query

> 两套体积检查并成一套，收紧上限，给前端第一批修复里的两项优化登记守卫

同一天有两个 PR 各加了一套「首屏不能悄悄变大」的检查，都合进了 main：

| | 启动预算 `check:startup-budget` | 包体积 `check:bundle-size` |
|---|---|---|
| 量什么 | Host 启动加载的模块；渲染端首屏 JS、CSS；该懒加载的页面有没有进首屏 | 桌面渲染端和 Web 的首屏 JS |
| 什么时候跑 | 随 `pnpm test`，自己把渲染端构建到临时目录 | CI 的 `build` job 构建之后，读 `dist` |
| 渲染端首屏 JS 的上限 | 2,188,535 字节 | 1,780,000 字节 |

渲染端首屏 JS 被两处各量一遍，上限还不一样；Web 只有后一套在查。

### 🛠 Changes Overview

**Scope:** `scripts/`（检查脚本、预算文件、守卫清单、单测）、`.github/workflows/ci.yml`、`package.json`、文档。没有改产品代码。

**Key Actions:**

- **只留启动预算一套**。`scripts/check-startup-budget.mjs` 现在量三部分，`--host`、`--renderer`、`--web` 各选一部分，不写就都量。
  - 新增 Web 端：同样的办法把 `apps/web` 构建到临时目录，量首屏 JS 和 CSS。
  - 首屏 JS 的认法换成包体积检查那一种：`index.html` 里的入口脚本和预加载清单，加上每个文件开头静态 import 的 chunk。原来只读预加载清单，入口静态引用了却没写进清单的 chunk 会漏掉。渲染端量出来的数没变（入口只有一个文件）。
  - 新增「只该有一份的库」：预算里 `renderer.singleCopy` 登记库名和它自己的一段文字，构建后在全部 JS 里数这段文字，两份就失败，一份都数不到也失败（库升级后文字变了，检查不会悄悄失效）。现在登记了 highlight.js。
  - `--list` 对前端列出首屏的每个文件和大小。
- **上限**（`scripts/startup-budget.json`）：

  | | 原来 | 现在 | 这次量到 |
  |---|---|---|---|
  | 渲染端首屏 JS | 2,188,535 | 1,780,000 | 1,727,942 |
  | 渲染端首屏 CSS | 271,166 | 271,166 | 258,915 |
  | Web 首屏 JS | 610,000（在另一份文件里） | 610,000 | 592,918 |
  | Web 首屏 CSS | 没有 | 61,097 | 58,187 |

  渲染端首屏 JS 原来的上限是在两项体积优化之前量的，比现在的实际大小高 27%，多进来 460 kB 都不会报。两个首屏 JS 的上限沿用包体积检查定下的数（比当时的实际大小多 3%），没有放宽；Web 的 CSS 是新加的，按启动预算的规则多留 5%。Host 一节没动。
- **删掉包体积检查**：`scripts/check-frontend-bundle-size.mjs`、`scripts/frontend-bundle-budget.json`、`scripts/test/frontend-bundle-size.test.mjs`、`package.json` 的 `check:bundle-size`、`ci.yml` 里 `build` job 的「Check frontend bundle size」一步。
- **单测**：删掉的那份有 14 条。认首屏文件、认静态 import、量不全就报错、超上限、少登记上限、库被打进两份这几类搬进了 `scripts/test/startup-budget.test.mjs`（5 条新用例，加上原有的 3 条）；「整个检查通过 / 失败」由真的构建一次的两条用例代替。没有搬的 3 条测的是 `--update-budget`（写上限、3% 取整、上限文件里每个数都符合这条规则），这个开关没有保留。
- **守卫清单**（`scripts/perf-guards.json`）：`startup-budget` 加上 Web 那条用例；新登记两项优化：
  - `model-catalog-out-of-frontend`：生成的模型目录不进两个前端的首屏。守卫是 shared 包的入口边界测试，加上渲染端、Web 两条预算用例。
  - `highlight-single-copy`：渲染端只打包一份 highlight.js。守卫是渲染端那条预算用例。
- **验证守卫真的拦得住**（改完验完都已改回）：
  - 去掉 `apps/desktop/vite.config.mts` 的 `dedupe`：渲染端那条失败，报首屏 JS 多了 99 KB、highlight.js 有 2 份。
  - `@actspace/shared` 根入口改回 `export *`：渲染端多 152 KB、Web 多 186 KB，两条都失败；入口边界测试也失败。
- **文档**：性能与内存约定第 8、10 条、`docs/CICD.md`、`docs/FRONTEND_VERIFICATION.md`、新功能开发清单、学习沉淀第 5 节、技术债「构建 / 前端包体积」一行。

### 🧠 Design Intent (Why)

- **留启动预算，不留包体积检查**：启动预算随 `pnpm test` 跑，本地提交前就能看到；它自己构建，不用先 `pnpm build`；CSS 和懒加载页面它本来就在查。包体积检查只在 CI 构建之后跑，本地要先完整构建一次。
- **首屏 JS 只留 3%，其余留 5%**：不想借合并把已经定下的上限放宽。
- **没有保留 `--update-budget`**：它一条命令就能把上限调高到当前大小加 3%。启动预算的规则是调高只能手改，并在 PR 里写明多出来的是什么，放宽要用户同意；`--tighten` 只会把数改小。
- **用库里的一段文字数份数**：构建产物里没有模块路径，也不带 source map，数不了「包名@版本」。一段只在这个库里出现的文字（这里是它的报错信息）在产物里出现几次，就是打进了几份。
- **测试多跑 3 秒**：Web 构建一次约 3 秒，测试文件从 17 秒变成 20 秒。CI 的 `build` job 少一步。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 只在这台 Linux 机器上跑过。预算只在 Linux 上比对，macOS 和 Windows 上只量不比，和原来一样。
  - CI 上「仓库脚本与进程级测试」这个 job 现在多构建一次 Web，推送后看它的结果。
- **遗留**（已更新技术债「构建 / 前端包体积」一行）：
  - 懒加载分块的大小仍不查。
  - 重复的库只认登记过的。Web 端一个都没登记，渲染端只登记了 highlight.js。
  - 上限以内的慢慢变大看不出来。

### 📁 Files Modified

- `scripts/check-startup-budget.mjs`
- `scripts/startup-budget.json`
- `scripts/test/startup-budget.test.mjs`
- `scripts/perf-guards.json`
- `scripts/check-frontend-bundle-size.mjs`（删除）
- `scripts/frontend-bundle-budget.json`（删除）
- `scripts/test/frontend-bundle-size.test.mjs`（删除）
- `package.json`
- `.github/workflows/ci.yml`
- `docs/coding-standards/perf-memory-conventions.md`
- `docs/CICD.md`
- `docs/FRONTEND_VERIFICATION.md`
- `docs/design-docs/frontend/front-新功能开发清单.md`
- `docs/learnings/2026-10/20261006-dev-only-code-out-of-bundle.md`
- `docs/exec-plans/tech-debt-tracker.md`
