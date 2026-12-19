## [2026-12-19 21:10] | Task: 给前端包体积加 CI 检查，首屏 JS 超过登记的上限就失败

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核）`

### 📥 User Query

> 给前端包体积加 CI 检查，超过预算就失败

前端第一批修复从桌面入口里拿掉了两样不该在里面的东西（被根入口带进来的模型目录、第二份 highlight.js），当时登记了技术债：入口再变大没有东西拦。这是用户选中的后续之一。

### 🛠 Changes Overview

**Scope:** `scripts/`（检查脚本、上限文件、单测）、`.github/workflows/ci.yml`、`package.json`、文档。没有改产品代码。

**Key Actions:**

- **`pnpm check:bundle-size`**（`scripts/check-frontend-bundle-size.mjs`）：读 `apps/desktop/dist/index.html` 和 `apps/web/dist/index.html`，把入口脚本和它静态引用的分块加起来，超过 `scripts/frontend-bundle-budget.json` 里的上限就失败。失败信息写明比登记时多了多少、先查什么、确实该变大时怎么改上限。
  - 数字是未压缩的字节数，和 `pnpm build` 时 Vite 打印的 kB 同一个口径。
  - 静态引用的分块从两处认：`index.html` 里的预加载清单，和每个文件开头的 import 语句。动态 `import()` 的分块不算。
  - 没有构建产物、上限文件里缺某一端时失败，不跳过。
- **上限文件**由 `--update-budget` 生成：记下当时的实际大小，上限取它的 103% 向上取到 10 kB。

  | | 首屏 JS | 上限 | 包含的文件 |
  |---|---|---|---|
  | 桌面渲染端 | 1725.92 kB | 1780 kB | 入口一个文件 |
  | Web / PWA | 591.54 kB | 610 kB | 入口 233.24、React 142.27、Markdown 157.65、其余依赖 58.38 |

- **CI**：`build` job 在 Linux 上构建之后跑这一步。PR 上是 `pnpm build` 之后，main 上是打包脚本和 `pnpm build:cli-web` 之后。
- **单测** `scripts/test/frontend-bundle-size.test.mjs` 14 条，随 `pnpm test:scripts` 跑；其中一条核对上限文件里每个上限都是按规则从登记的大小算出来的，手改会失败。
- **文档**：`docs/CICD.md`、`docs/FRONTEND_VERIFICATION.md`、新功能开发清单（文件拆分表加一行、交付前的命令加一条）、技术债那一行改成剩下的缺口、学习沉淀第 5 节补一条。

### 🧠 Design Intent (Why)

- **量首屏，不量总量**：两个应用都有懒加载分块，桌面端有 200 多个。总量随懒加载的功能增长，而那部分不影响启动；这次查出来的两个问题都在首屏。
- **上限留 3%，没有做成「只减不增」**：技术债里原来设想的是只减不增，做法同间距基线。入口本来就随功能增长，第一批修复里后四项做完就多了 2.8 kB；只减不增的话几乎每个前端 PR 都要改上限文件，改成习惯之后没人再看它。留 3%（桌面约 54 kB，Web 约 18 kB）：平常的增长不会撞上，这次查出来的两类问题（约 208 kB、153 kB）会。代价是上限以内的慢慢变大看不出来。
- **只在 Linux 上查**：核对过 CI 上三端构建出的首屏文件，文件名（带内容哈希）和大小完全相同，和本机也相同。
- **用未压缩的大小**：能和构建输出直接对上；压缩后的大小随压缩实现变，不同机器上未必是同一个数。
- **预加载清单之外再读一遍文件开头的 import**：只看 `index.html` 的话，哪天关掉 Vite 的 `build.modulePreload`，静态分块会从清单里消失，首屏被少算而检查照样通过。
- **不查 CSS**：样式表目前没有出过问题，先不加第二个上限。

### 验证

- **真实构建**：`pnpm build` 之后桌面 1,725,918 字节、Web 591,538 字节，检查通过。
- **变异**（都是改完重新构建，再跑检查）：
  - 去掉 `apps/desktop/vite.config.mts` 的 `resolve.dedupe`：桌面 1879.13 kB，检查失败，报比登记时多 153.21 kB。
  - 把模型目录重新从 `@actspace/shared` 根入口导出：桌面 1933.87 kB、Web 799.49 kB，两端都失败，各多 207.95 kB。
  - 两次都已还原并重新构建，入口文件名和大小回到原来的值。
- **静态 import 的解析**：两份构建产物里共 210 个 JS 分块，逐个和 `es-module-lexer` 的结果比对，全部一致（113 个分块有静态 import，共 407 条）。把 Web 的 `index.html` 里的预加载清单删掉再量，大小不变。
- **工程检查**：单测 14 条；`pnpm test:scripts`（462 通过、7 跳过）、`pnpm lint`、`pnpm check:docs`、`npm run ci`。
- **CI**：PR 的第一轮里，这一步在 Linux 的 `build` job 上跑了并通过，量出来的文件名和大小与本机相同（桌面 `index-CCtz10r0.js` 1725.92 kB，Web 四个文件共 591.54 kB）；macOS、Windows 的 job 没有这一步。
- **CodeQL 报的一条告警**（第一轮 CI 的「CodeQL」检查因此失败）：「Potential file system race condition」，指向读分块内容的那一行。同一个文件在前两行先用 `existsSync`、`statSync` 查过，规则认为查完到读之间文件可能变。改成直接读一次，用读到的字节数当大小，文件不存在按 `ENOENT` 处理；`index.html` 和上限文件是同样的先查后读，一起改了。改完量出来的数字不变，单测 14 条照常通过。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - main 上的那条构建路径（打包脚本加 `pnpm build:cli-web`）只在合并之后才会跑到。依据是打包脚本的第一步就是 `pnpm --filter @actspace/desktop build`，和 PR 上的构建是同一条命令。
  - macOS、Windows 上不跑这一步。哪天某一端的前端构建有了平台分支，要重新核对三端产物是否还相同。
- **遗留**（登记在 `docs/exec-plans/tech-debt-tracker.md`）：懒加载分块、CSS、上限以内的慢慢变大不在检查里。

### 📁 Files Modified

- `scripts/check-frontend-bundle-size.mjs`、`scripts/frontend-bundle-budget.json`、`scripts/test/frontend-bundle-size.test.mjs`
- `package.json`、`.github/workflows/ci.yml`
- `docs/CICD.md`、`docs/FRONTEND_VERIFICATION.md`、`docs/design-docs/frontend/front-新功能开发清单.md`
- `docs/exec-plans/tech-debt-tracker.md`、`docs/learnings/2026-10/20261006-dev-only-code-out-of-bundle.md`
