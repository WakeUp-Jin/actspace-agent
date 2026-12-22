## [2026-12-21 20:45] | Task: 渲染端不渲染组件的测试不再起 jsdom

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核）`

### 📥 User Query

> 前端审计后续项：renderer 测试提速，纯逻辑的用例不再起 jsdom（改前改后各量一遍）。

来自前端审计的「纯逻辑测试也起 jsdom」一项。

### 🛠 Changes Overview

**Scope:** `apps/desktop`（`vitest.config.ts`、`src/renderer/test/`）、`docs/`

**Key Actions:**

- **配置分成三个 project**（`apps/desktop/vitest.config.ts`）：
  - `main`：主进程测试，node，没有变。
  - `renderer`：要 DOM 的，jsdom。`.test.tsx`，加上文件里写了 `// @vitest-environment jsdom` 的 `.test.ts`。
  - `renderer-logic`：其余的 `.test.ts`，node。
  - 哪些 `.test.ts` 要 DOM 由配置在加载时扫出来：用 Vitest 认这行注释的同一个正则找 `src/renderer` 下的 `.test.ts`，找到的放进 `renderer` 的 `include`、`renderer-logic` 的 `exclude`。
- **setup 拆成两个文件**：
  - `src/renderer/test/setup.ts`：两种环境都加载。接报错守卫，有 DOM 时再加载 `setup-dom.ts`，最后接计时器清理。hook 的注册顺序和原来一样。
  - `src/renderer/test/setup-dom.ts`：原来 `setup.ts` 里和 DOM 有关的部分，内容没有变（jest-dom、给 `render` 包的 `TooltipProvider`、等 Promise 链落地、默认 mock bridge、jsdom 缺的几个接口）。
- **25 个 `.test.ts` 第一行加了 `// @vitest-environment jsdom`**：24 个在 node 里跑不了（用了 `renderHook`、`document`、`localStorage` 或 mock bridge）。`mock-bridge.test.ts` 在 node 里也全过，但 mock 场景读地址栏参数的地方会走「没有 `window`」那一支，浏览器里走的那一支就没人测了，所以也留在 jsdom。原来就写了这行注释的有 `remoteArtifact.test.ts`。
- **两个新的测试文件**，守这套接线：
  - `setup-node-environment.test.ts`：没写注释的 `.test.ts` 里没有 `document` 和 `window`；报错守卫在 node 里也接着（`it.fails`）。
  - `setup-dom-environment.test.ts`：写了注释的 `.test.ts` 里有 DOM、jest-dom 和默认 mock bridge；它和 `.test.tsx` 在同一个 project 里。
- **文档**：`docs/CICD.md`（`test-desktop` 一段）、`docs/design-docs/frontend/front-preload-bridge与mock规范.md` §8、`front-新功能开发清单.md` §8、`front-会话状态与数据流规范.md`（一处文件名）、`docs/exec-plans/tech-debt-tracker.md`。

现在一共 359 个测试文件：`main` 57、`renderer` 237（210 个 `.test.tsx`、27 个 `.test.ts`）、`renderer-logic` 65。没有删用例、没有跳过、没有改断言；改前的 4037 条用例都还在，名字和结果逐条一样，多了 4 条新的。

### 量到的数

都在同一台 4 核云端虚拟机上，`pnpm exec vitest run`，每次跑之前删掉 Vitest 的结果缓存，改前（`f5bdd4dce`）改后交替跑，各两轮。数字是 Vitest 自己报的 Duration（秒）。

和 CI 一样的三个分片：

| 分片 | 改前 | 改后 | 差 |
|---|---|---|---|
| 1/3 | 69.35、66.80 | 67.36、63.19 | −2.0、−3.6 |
| 2/3 | 80.37、77.86 | 74.78、74.18 | −5.6、−3.7 |
| 3/3 | 61.85、61.80 | 57.22、56.76 | −4.6、−5.0 |
| 三片合计 | 211.57、206.46 | 199.36、194.13 | −12.2、−12.3（约 6%） |

一次跑完渲染端的全部测试文件（改前 300 个，改后 302 个）：196.03、200.67 → 185.78、188.39，少 10.3、12.3 秒（5%–6%）。

按文件类别看各 worker 的累计耗时（两轮，秒）：

| 类别 | 文件数 | 改前 | 改后 |
|---|---|---|---|
| 不渲染组件的 `.test.ts` | 64 | 47.4、48.2（每个约 0.75 秒） | 10.9、10.3（每个约 0.17 秒） |
| 要 DOM 的 `.test.ts` | 26 | 26.3、26.4 | 26.7、27.1 |
| `.test.tsx` | 210 | 477.6、489.9 | 483.8、492.2 |

- 那 64 个文件改前的 47 秒里，起 jsdom 占 21 秒、setup 占 21 秒，用例本身只有 2.3 秒。改后没有 jsdom，setup 0.7 秒；导入从 2.5 秒涨到 7.9 秒，因为 `renderer-logic` 有自己的转译缓存，和 `renderer` 共用的模块要再转译一遍。
- **收益比审计时以为的小**。这 64 个文件只占渲染端累计耗时的 8.5%，省下的 37 秒摊到 4 个 worker 上是 10 秒左右。剩下的时间都在要 DOM 的 237 个文件上，它们每个在跑用例之前固定要约 0.67 秒（起 jsdom 约 0.33 秒、setup 约 0.35 秒），这次没有动。
- `.test.tsx` 的 setup 每个文件多了约 15 毫秒（中位数 309 → 324）。单独拿 43 个 `.test.tsx` 量了三轮：现在按环境加载的写法每个文件多约 8 毫秒，把 `setup-dom.ts` 改成静态 import 是约 12 毫秒，都在噪声边上，所以保留按环境加载的写法。剩下的几毫秒没有查清，估计是同时在跑的文件变了。

### CI 上量到的

这个 PR 第一次 CI（`657529022`）三片的 Duration 是 111.01、84.22、101.97 秒，合计 297.2 秒。2026-12-21 当天没有这项改动的 19 次运行（`main` 上的 12 次推送，#221、#222、#225、#227 的 7 次）合计是 244.2–328.1 秒，中位 287.9 秒。**单看用时看不出变快**：每次分到的机器快慢不一样，同一片在这 19 次里最慢的是最快的 1.6–1.75 倍，而这项改动只有 6% 上下。

按 `docs/learnings/2026-11/runner-image-rollout-mixes-old-and-new.md` 的办法，取一个不受改动影响的读数来折算。用的是 Vitest 汇总行里的 `tests`（各 worker 里用例本身的累计时间）：本机改前改后它没有变（三片合计 260.1、254.2 → 257.7、252.5 秒），机器慢的时候它跟着变大（这 19 次是 297–396 秒，这个 PR 那次是 378 秒）。下表是三片合计的各项除以 `tests`：

| | Duration | 环境 | setup | 转换 | 导入 |
|---|---|---|---|---|---|
| CI 上 19 次基线（范围；均值） | 0.812–0.856；0.834 | 0.388–0.438；0.410 | 0.430–0.462；0.448 | 0.136–0.155；0.145 | 0.460–0.496；0.475 |
| CI 上这个 PR | 0.787（−5.7%） | 0.318（−22%） | 0.367（−18%） | 0.171（+18%） | 0.510（+7%） |
| 本机改前（两轮） | 0.813、0.812 | 0.374、0.374 | 0.389、0.390 | 0.175、0.174 | 0.505、0.500 |
| 本机改后（两轮） | 0.773、0.769 | 0.296、0.296 | 0.332、0.328 | 0.183、0.180 | 0.524、0.515 |

- Duration 那一列，这个 PR 比 19 次基线的每一次都低，比均值低 5.7%（只和 `main` 的 12 次比是 4.9%，只和 PR 的 7 次比是 7.0%），和本机量到的对得上。这是折算出来的，而且只有一次运行。
- 各项的方向和本机一样：起 jsdom 和 setup 少了两成上下，转换和导入多了一点（共用的模块在 `renderer-logic` 里要再转译一遍）。转换在 CI 上多得比本机多（+18% 对 +4%），原因没有查。

**2026-12-22 补：之后又看了 5 次带着这项改动的运行**，上面「只有一次运行」的保留可以去掉了。同样是三片合计的各项除以 `tests`，括号里是和 19 次基线的均值比：

| 运行 | 三片 Duration 合计 | Duration | 环境 | setup | 转换 | 导入 |
|---|---|---|---|---|---|---|
| 这个 PR 第一次（`657529022`，上表那一行） | 297.2 秒 | 0.787（−5.7%） | 0.318 | 0.367 | 0.171 | 0.510 |
| 这个 PR 第二次（`3695cd34e`，只多了文档） | 229.4 秒 | 0.779（−6.6%） | 0.311 | 0.349 | 0.181 | 0.513 |
| 合并后的 `main`（`bfaf9d786`） | 234.5 秒 | 0.783（−6.2%） | 0.315 | 0.357 | 0.178 | 0.513 |
| #227 合并 `main` 之后（`de57c7398`） | 258.7 秒 | 0.783（−6.1%） | 0.319 | 0.354 | 0.170 | 0.511 |
| `main`（`41a683476`） | 301.1 秒 | 0.791（−5.1%） | 0.332 | 0.364 | 0.168 | 0.511 |
| #235（`793e20514`） | 287.8 秒 | 0.803（−3.7%） | 0.344 | 0.374 | 0.167 | 0.519 |

- 6 次的 Duration 比值是 0.779–0.803，都比 19 次基线的每一次（0.812–0.856）低；均值 0.788，比基线均值低 5.6%。
- 单看用时仍然看不出来：这 6 次三片合计是 229–301 秒，基线是 244–328 秒，两个范围大半重合。
- 后四次不是同一份代码：`main` 上别的改动也在加测试，#235 自己又加了几个，三片合计的文件数从 359 个涨到 362、364、364、366 个。最后两次的比值高一点（0.791、0.803），没有查是新加的文件带来的还是机器的差别。

### 🧠 Design Intent (Why)

- **为什么按「默认 node，要 DOM 的写注释」。** 新写的纯逻辑测试不用做任何事就在快的那一边；用到 DOM 的会直接报 `document is not defined`、`window is not defined` 这类错，文档里写了怎么改。反过来（默认 jsdom，纯逻辑的写 `// @vitest-environment node`）的话，没人会想起来加，收益慢慢流失。
- **为什么要 DOM 的 `.test.ts` 和 `.test.tsx` 放在同一个 project。** 先做过一版把它们留在 `renderer-logic` 里、只靠注释换环境。每个 project 有自己的转译缓存，这些文件引到的界面模块在那边要再转译一遍，而且落在用例自己的时间里：`main-bridge-install.test.ts` 里在用例内加载整个 App 的那一条从 863 毫秒涨到 2741 毫秒（默认超时 5 秒；它单独冷跑本来就要 2.3 秒，是靠同一片里排在前面的文件先把 App 转译过才快的）。放回同一个 project 之后它是 760–832 毫秒，和改前一样。三片合计也从少 7–10 秒变成少 12 秒。
- **为什么不把这 26 个文件改名成 `.test.tsx`。** 规则最简单，但分片按文件路径的哈希算，改名会让 20 个文件换片（按 Vitest 的算法模拟的），每一片里第一个付懒加载冷转译的用例跟着换，CI 上可能出现偶发超时（`docs/learnings/2026-11/vitest-shard-count-moves-lazy-cold-load.md`）。现在的做法只有一个主进程测试文件换片。
- **为什么不在配置里写死文件名。** 名单要人维护；漏登记的文件能跑，只是悄悄回到上面那个转译两遍的状态。现在文件自己声明，配置照着归类，`setup-dom-environment.test.ts` 的第二条会在归类坏掉时变红。
- **为什么 setup 是一个入口按环境加载，而不是两个 project 各写一份。** 报错守卫和计时器清理两种环境都要，写两份迟早有一份漏改。按 `typeof document` 判断还有一个好处：watch 模式下给文件加了注释、还没重启 Vitest 时，这个文件留在 `renderer-logic` 里也能正常跑（只是慢一点）。
- **为什么没有再往下做。** 量过另外三条路，都在同一批 60 个文件上比（基线 38.8、39.7 秒）：Node 的编译缓存 40.8 秒，没有用；线程池 39.0 秒，没有用；vm 池（`--pool=vmForks`）30.9 秒，快两成，但有 6 条用例在 vm 里每次都失败，全量跑时还有 worker 异常退出。vm 池值得单独评估，登记在技术债里。

### 验证

- **改前改后逐条一样**：三个分片的 json 报告，改前 4037 条、改后 4041 条，共有的 4037 条名字和结果完全一样（4027 条通过，3 条是守卫自己的 `it.fails`，7 条跳过），两轮之间也没有不一致。按「文件 + 用例名」比的；有 4 条用例同名（`runtime-v2-subagent-activity.test.ts` 里一个 `it.each` 的四组数据），它们按一条比。
- **去 node 的文件测到的东西没有变少**：65 个候选文件改前改后各带覆盖率跑一遍，130 次都通过。30 个文件覆盖到的语句和分支完全一样；35 个有差别，差的都是旧 setup 每个用例建默认 mock bridge 时带到的几处（`packages/util/shared/src/context-panel.ts`、`space/agent.ts`、`desktop-bridge/build-bridge.ts`、`api/bridge.ts`），不是用例自己走到的。唯一实质的差别就是上面说的 `mock-bridge.test.ts`。
- **守卫还在**（各改一处再跑，跑完还原）：
  - `renderer-logic` 的环境改回 jsdom → `setup-node-environment` 的「跑在 node 里，没有 DOM」失败。
  - `setup.ts` 拿掉报错守卫 → node 里那条 `it.fails` 和 `console-error-guard.test.tsx` 的三条 `it.fails` 都失败。
  - `setup.ts` 不加载 `setup-dom.ts` → `console-error-guard.test.tsx` 里 Promise 链那一条失败。
  - 配置里要 DOM 的 `.test.ts` 名单改成空 → `setup-dom-environment` 的「和 .test.tsx 在同一个 project 里」失败，另一条照样通过。
- **分片**（按 learning 文档的办法，删结果缓存、新旧各两轮、逐条比耗时）：
  - 换片的只有 `src/main/test/remote-host-approval.test.ts`（2 → 1，13 条用例共 0.12 秒）；两个新文件都在第 2 片。要 DOM 的文件在各片里的先后不变。
  - 共有的、跑了的 4030 条用例里，变慢 150 毫秒以上的两条，没有变快 150 毫秒以上的。一条是 `conversation-turns.test.ts` 里在用例内 `import()` 一个 hook 模块的那条：106 → 379 毫秒，那个模块的依赖在 `renderer-logic` 里要重新转译；它等的是 `import()` 本身，上限是用例的 5 秒。另一条是 `session-ipc-budget.test.tsx` 打开 2000 条事件的会话：4.31 → 4.48 秒，上限 30 秒；它自己两轮之间就差 0.6 秒，估计是同时在跑的文件变了。
  - 模拟慢 runner（`taskset -c 0,1`、`--maxWorkers=3`）把改后的三片各跑一遍：全部通过（107.9、123.9、96.0 秒），上面那条 `import()` 的用例是 604 毫秒。
- `pnpm --filter @actspace/desktop typecheck`、`pnpm lint`、`pnpm check:test-suite`、`pnpm check:guard-data`、`pnpm check:docs`、`pnpm check:current-docs`、`npm run ci` 通过。`vitest.config.ts` 不在任何 tsconfig 里，另外单独用 `tsc --noEmit` 查过。
- 全量测试：先 `pnpm build:deps`，再 `pnpm test`，119 个单元全部通过，用时 14 分 27 秒。其中桌面端 359 个文件（357 个通过，2 个整个文件跳过）、4041 条用例：4030 条通过，4 条是守卫自己的 `it.fails`，7 条跳过。跳过的都是 main 上原有的。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - CI 上没有做改前改后交替的对照。单看用时看不出变快，折算之后和本机的数对得上：写这篇时只有这个 PR 的一次运行，2026-12-22 补到 6 次，见「CI 上量到的」。
  - Windows 上没有实跑。配置扫文件时把反斜杠换成了正斜杠，桌面端的 Vitest 全量在 CI 里只在 Linux 上跑。
  - watch 模式下给一个 `.test.ts` 加上或去掉注释，要重启 Vitest 才换 project；不重启也能跑，没有专门的用例。
- **遗留**（已登记到 `docs/exec-plans/tech-debt-tracker.md`）：
  - 渲染端测试剩下的时间都在每个 DOM 文件固定的 0.67 秒上，以及量过没采用的几条路（「测试套件遗留」的「测试 / 渲染端耗时」）。
  - 这台机器上用 `npx vitest` 跑主进程测试会有一条失败，用 `pnpm exec vitest` 没有：`npx` 给子进程设了 `npm_config_prefix`，nvm 为此多打两行，`runtime-v2-output-reference-flow.test.ts` 按行数断言。补在了「CI 与工程化遗留」2026-11-08「测试环境」那一行里。

### 学习沉淀

- 扩写 `docs/learnings/2026-11/runner-image-rollout-mixes-old-and-new.md` 的「镜像版本相同，机器之间也会差一截」一节：桌面端测试的分片可以拿 Vitest 汇总行里的 `tests` 当不受改动影响的读数，带上这次的数。

### 📁 Files Modified

- `apps/desktop/vitest.config.ts`
- `apps/desktop/src/renderer/test/setup.ts`
- `apps/desktop/src/renderer/test/setup-dom.ts`（由原来的 `setup.ts` 改名）
- `apps/desktop/src/renderer/test/setup-node-environment.test.ts`
- `apps/desktop/src/renderer/test/setup-dom-environment.test.ts`
- `apps/desktop/src/renderer/test/` 下 25 个 `.test.ts`（第一行加注释）：`api-sessions`、`appearance`、`code-source-selection`、`main-bridge-install`、`markdown-editor-config`、`markdown-editor-links`、`markdown-editor-math-fail`、`markdown-editor-widgets`、`mermaid-renderer`、`mock-bridge`、`model-catalog`、`open-workspace-path`、`pending-submission`、`remote-session-prefs`、`session-gateway`、`space-api`、`space-approval-queue`、`space-model-live-effects`、`space-tab-flight`、`stream-frame-batching`、`uncaught-errors`、`use-conversation-scroll`、`use-settings`、`use-shallow-stable`、`use-stick-to-bottom`
- `apps/desktop/src/renderer/test/console-error-guard.test.tsx`、`apps/desktop/src/renderer/test/helpers/bridge.ts`（注释里的文件名）
- `docs/CICD.md`
- `docs/design-docs/frontend/front-preload-bridge与mock规范.md`
- `docs/design-docs/frontend/front-新功能开发清单.md`
- `docs/design-docs/frontend/front-会话状态与数据流规范.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/learnings/2026-11/runner-image-rollout-mixes-old-and-new.md`
- `docs/histories/2026-12/20261221-2045-renderer-test-speed.md`
