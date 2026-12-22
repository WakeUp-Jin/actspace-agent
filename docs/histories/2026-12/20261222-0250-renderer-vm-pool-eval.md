## [2026-12-22 02:50] | Task: 评估渲染端测试换成 vm 池

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核、16 GB）`

### 📥 User Query

> 227 的合并有冲突，你解决一下，然后我来合并。合并完成之后，BCDEF 都可以考虑来做。
>
> 继续执行任务吧，我已经合并了这个 227

这是其中的 D：评估 vm 池。上一轮记下的是「渲染端测试可能再快两成，要先查清 6 条失败的用例」。

### 🛠 Changes Overview

**Scope:** 只改文档。没有改 `apps/desktop/vitest.config.ts`，没有改任何测试。

**Key Actions:**

- **结论：在 Vitest 4.1.12 上不把渲染端测试换成 vm 池，等升级到 Vitest 5 之后再看。** 快得比上一轮估的多（三分之一，不是两成），6 条失败和 worker 异常退出的原因也都查清了，但其中一个原因在 Vitest 4.1.12 上没有稳妥的解法。
- **技术债**（`docs/exec-plans/tech-debt-tracker.md`「测试套件遗留」）：
  - 「测试 / 渲染端耗时」一行里 vm 池的部分换成这次量到的数、不采用的原因、升级之后要做的事。
  - 新增「测试 / 冷加载」一行：`main-bridge-install.test.ts` 里加载整个 App 的那条用例单独冷跑 2.5–2.6 秒，默认超时 5 秒。
- **补上一轮答应的数**：`20261221-2045-renderer-test-speed.md` 的「CI 上量到的」从 1 次运行补到 6 次；`docs/learnings/2026-11/runner-image-rollout-mixes-old-and-new.md` 里引用它的那一句跟着补了一句。

### 量到的

都在这台 4 核、16 GB 的机器上，`renderer` project（要 DOM 的测试），每遍之前删掉 `apps/desktop/node_modules/.vite/vitest`。用时是 Vitest 报的 Duration；内存是每秒采一次、Vitest 主进程和所有 worker 的常驻内存加起来的峰值。「排除两个文件」指 `chat-markdown-throttle.test.tsx` 和 `pending-timeouts.test.tsx`。

| 配置 | 文件数 | 用时（秒） | 结果 | 内存峰值（MB） |
|---|---|---|---|---|
| forks（现状） | 241 | 189.45、189.19 | 全过 | 1956、1942 |
| vm 池，不设内存上限 | 241 | 160.24、152.32 | 7 条、6 条失败；每遍 2 个 worker 堆内存溢出退出 | 6143、5974 |
| vm 池，`--vmMemoryLimit=1200MB` | 241 | 134.19 | 只剩那两个文件的 6 条失败，worker 不再退出 | 4230 |
| forks，排除两个文件 | 239 | 182.19、181.43 | 全过 | 1823、1914 |
| vm 池 1200MB，排除两个文件 | 239 | 120.71、121.57 | 全过 | 4125、4259 |
| 同上，上限 600MB | 239 | 125.75 | 全过 | 2983 |
| 同上，上限 800MB | 239 | 124.61 | 全过 | 3075 |
| 同上，上限 1600MB | 239 | 121.95 | 全过 | 5376 |
| 同上 1200MB，文件顺序随机（种子 11、22、33） | 239 | 126.64、135.50、127.79 | 全过 | 4273、4310、3616 |

- **快多少**：同样 239 个文件，182 秒变 121 秒，快三分之一。省下的是每个文件都付一遍的固定开销：各 worker 累计的 `environment` 从约 80 秒降到约 5.5 秒（jsdom 这个库每个 worker 只加载一次），`setup` 从约 84.5 秒降到约 46 秒，`import` 从约 106 秒降到约 79 秒。
- **用例本身没有变慢**：2613 条共有的用例，两种池各跑两遍取小的那次，累计 232.1 秒变 210.0 秒。vm 池里慢 150 毫秒以上的 4 条：`render-caches-bounded.test.tsx` 的「keeps settled markdown splits by characters…」755 → 2688 毫秒，`turn-rail-render.test.tsx` 两条 3325 → 3739、2249 → 2653 毫秒，`session-ipc-budget.test.tsx` 打开 2000 条事件的会话 4876 → 5200 毫秒。快 150 毫秒以上的 14 条。四遍之间没有结果不一致的用例。
- **内存**：平均占用 forks 约 1.0 GB，vm 池（1200MB 上限）约 2.6 GB；峰值 1.9 GB 对 4.2 GB。上限调到 600–800MB，峰值降到约 3 GB，用时多 4 秒。worker 数跟着核数走（核数减一），核多的机器上占用按比例更大。

### 三件事的原因

**一、worker 异常退出是堆内存溢出。** vm 池里每个测试文件有自己的一套模块，Node 不释放它们，worker 的堆只涨不降，靠 Vitest 在每个文件跑完后检查「堆用量到没到上限」来换新 worker。没有设 `vmMemoryLimit` 时，上限默认是「总内存 ÷ worker 数」（`getWorkerMemoryLimit`），这台机器上是 16 GB ÷ 3 ≈ 5.3 GB，而 Node 的堆上限是 2096 MB，worker 到不了换新的条件就先溢出了（日志里是 `FATAL ERROR: Ineffective mark-compacts near heap limit`，Vitest 报 `Worker exited unexpectedly`）。溢出的 worker 手里的文件没有结果：第一遍里 `open-workspace-path.test.ts` 的 25 条和 `space-dock-permission.test.tsx` 的 4 条没跑、1 条超时，第二遍里 `composer-engine.test.tsx`、`conversation-view-navigation.test.tsx` 没有结果。显式设了上限的 9 遍全量里没有再出现。

**二、`chat-markdown-throttle.test.tsx` 的 4 条是 Node 的 vm 模块并发链接的竞态。** vm 池用 Node 的 `vm.SourceTextModule` 加载不经 Vite 转译的外部 ESM 包。两个根模块同时 `link()`、又共用一个还没链接完的依赖时，后一个不等前一个链接完就往下走，报 `ERR_VM_MODULE_LINK_FAILURE: request for '…' is from a module not been linked`。

- 最小重现（Node 22.24.0，`node --experimental-vm-modules`）：两个模块 A、B 都 `import "S"`，S 再 `export … from "T"`，linker 是异步的。并发链接 A 和 B，结果是 A 求值成功、B 报上面那个错；改成先后链接，两个都成功。
- Vitest 4.1.12 的 `EsmExecutor.evaluateModule` 不排队。`apps/desktop/src/renderer/components/messages/markdown/lazy-plugins.ts` 在同一个 effect 里同时发起公式和 HTML 两组插件的动态加载，两串纯 ESM 包（unified 那一族）共用依赖，每次都撞上。插件加载失败被 `console.warn("Markdown 插件加载失败，按原文显示", …)` 吞掉，用例看到的是断言落空（`expected null not to be null`）或者等 10 秒超时，报错里没有 `ERR_VM_MODULE_LINK_FAILURE`。
- 确认这就是那 4 条失败的唯一原因：临时用一份配置把 unified 那一串包交给 Vite 转译（`test.server.deps.inline`，不走 Node 的 vm 模块），这个文件 9 条在 vm 池里全过。临时配置已删。
- 上游修了：Vitest PR #11096「fix(vm): link module graphs one at a time」，根模块的链接改成排队。核对过发布包：`vitest@5.1.2` 里有这段代码（`linkQueue`），装着的 4.1.12 里没有；4.1.12 是 4.x 的最后一版。
- 不只这一个文件有风险。上一轮全量里 `chat-markdown-syntax.test.tsx` 的「公式守卫（T21）」偶发失败过一次，同一个报错。这次把 17 个 Markdown、mermaid 相关的文件（303 条，不含 throttle）在 vm 池里反复跑了 20 遍，没有再出现；这次 11 遍 vm 池的全量里，除了 throttle 那一个文件也没有。渲染端还有别的地方会在同一拍里发起多个动态加载（`lazy-pages.tsx` 的 13 个 `React.lazy`、`katex.ts`、`mermaid-renderer.ts` 等），它们现在没撞上，不等于以后新写的用例不会撞上。

**三、`pending-timeouts.test.tsx` 的 2 条测的就是 Node 的计时器。** vm 池里测试代码的全局对象是 jsdom 的 window，`setTimeout` 是 jsdom 的：回调里的 `this` 是 Window，不是 Node 的 Timeout 对象；也没有 `util.promisify.custom`，`promisify(setTimeout)(0, "done")` 把 0 当成回调去调（`Function.prototype.apply was called on 0`）。这两条断言的正是这两个 Node 行为（`helpers/pending-timeouts.ts` 包的是 Node 的计时器），不是用例写错了。要用 vm 池，这个文件得留在一个仍用 forks 池的 project 里，不改断言。

### 🧠 Design Intent (Why)

**为什么不采用**：

- **链接竞态在 4.1.12 上没有稳妥的解法。** 现有用例里一个文件必然失败、另一个偶发过；以后任何「同一拍里发起两个动态加载、共用还没链接完的外部 ESM 包」的用例都可能偶发失败，而且报错被吞、表现为超时。仓库这几个星期一直在清偶发失败（技术债「CI / 合并闸门」一行），不该再引入一个来源。4.x 上能做的两种绕法都不稳：维护一份「哪些包交给 Vite 转译」的名单（漏一个就回到偶发失败，依赖升级时名单会悄悄失效），或者给 Vitest 打补丁（升级时要重做）。
- **内存是现在的两倍多**，而且不显式设上限 worker 就会崩。默认值在这台机器上是错的，换一台内存、核数不同的机器要重新看。
- **CI 上不会更快。** 桌面端的三个分片不在最长的那条路上：#235 那次 CI，最长的是「仓库脚本与进程级测试」572 秒，桌面端三片是 130–151 秒。换了之后 CI 总用时不变，得到的是本地跑一遍渲染端测试从约 3 分钟变成约 2 分钟。
- 代价和收益放在一起：换来本地少等 1 分钟，付出的是一个报错不可见的偶发失败来源、两倍的内存、一个要单独留在 forks 池的文件和一项要维护的配置。升级到 Vitest 5 之后第一项没有了，那时再看才划算。

**为什么不顺手升级 Vitest 5**：那是整个仓库的测试框架大版本升级（103 个包的 `package.json` 里有 Vitest），不在这一项的范围里，要用户定。也没有在 Vitest 5 上实跑过，「升级之后 vm 池就能用」只核对到了「修复的代码在发布包里」这一步。

**为什么不写学习文档**：两个原因都是第三方的行为，但其中链接竞态上游已经修了，升级之后不会再踩；内存上限那一条只有真的要用 vm 池时才用得上，写在技术债那一行里，到时候看得到。

### 验证

- 测量方法见「量到的」。三轮共 15 遍全量（forks 池 4 遍、vm 池 11 遍），脚本和原始输出在云端机器的临时目录里，没有进仓库。
- 排除参数对 `--project renderer` 生效：241 个文件变 239 个。
- 逐条比较用的是 Vitest 的 json 报告，按「文件 + 用例全名」对齐。
- `main-bridge-install.test.ts` 单独冷跑三遍（机器空闲时）：加载整个 App 的那条是 2642、2560、2515 毫秒；全量里 forks 池是 794 毫秒。
- `pnpm check:docs`、`pnpm check:current-docs`、`pnpm lint`、`npm run ci` 通过；`pnpm test:changed` 通过（只改了文档，范围是 14 项静态检查）；改到的非 history 文档过了 markdownlint。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：
  - 没有在 Vitest 5 上实跑过。升级之后链接竞态是不是真的不再出现、别的地方有没有新问题，都不知道。
  - 没有在 CI 的机器上量过 vm 池，也没有按三个分片逐条比过耗时；上面的数都是本机一次跑完整个 project 的。
  - 没有在 macOS、Windows 上量过。
  - vm 池拆环境时会关掉 jsdom 的 window、连带停掉它的计时器，这一条是读源码得出的，没有单独验证。
- **遗留**（已登记到 `docs/exec-plans/tech-debt-tracker.md`「测试套件遗留」）：
  - vm 池等升级到 Vitest 5 之后再看，到时要做的事写在「测试 / 渲染端耗时」一行。
  - `main-bridge-install.test.ts` 的冷加载：「测试 / 冷加载」一行。
  - 不依赖升级的一个候选还在：mock bridge 的 0.15 秒改成用例第一次用到时才加载。

### 📁 Files Modified

- `docs/exec-plans/tech-debt-tracker.md`
- `docs/histories/2026-12/20261221-2045-renderer-test-speed.md`
- `docs/learnings/2026-11/runner-image-rollout-mixes-old-and-new.md`
- `docs/histories/2026-12/20261222-0250-renderer-vm-pool-eval.md`
