## [2026-12-23 19:47] | Task: 「资源占用」的测试偶尔失败：元素出现时订阅还没建立

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核、16 GB），Node.js 22.24.0，pnpm 10.33.0`

### 📥 User Query

> 修「资源占用」那条偶尔失败的测试，只改测试；单独一个 PR。

`apps/desktop/src/renderer/test/resource-usage-section.test.tsx` 里的 `shows a dash for agent processes when the platform has no ps` 在 main 的 CI 上失败过一次（#256 合并后的 `efa00dc38`，「桌面端测试 (2/3)」），本地跑全量测试时也失败过一次，报 `Unable to find an element with the text: Agent 子进程`，之后几次又都通过。

### 🛠 Changes Overview

**Scope:** `apps/desktop` 渲染端的一份测试（不改产品代码，不改 mock bridge），测试约定加一条，学习沉淀一篇，技术债登记一行

- **原因**：这条用例等到设置页的标题就推一条采样，再等表格里的「Agent 子进程」。订阅采样事件的那个 effect 这时可能还没跑，mock bridge 的 `emit` 没有订阅者时什么也不做，事件丢了，后面等满 1 秒超时。
  - 「资源占用」这一块是读完设置才挂上的，那次提交在 act 之外，由 React 的调度器安排；这样提交的界面，effect 是调度器里的另一个任务。
  - 调度器在一个宏任务里干满 5 毫秒就让出，effect 排到下一个 `setImmediate`。
  - `findBy*` 在提交之后的微任务里就查到元素，再等一个 `setTimeout(0)` 回到用例。毫秒时钟正好在这中间跳一格时，计时器先到，用例先于 effect 继续。
  - 两个条件缺一个都不会丢，所以很少见。
- **改动**：同文件里推采样的三条用例，推之前都先等 `watch(true)` 被调用。订阅和这次调用在同一个 effect 里，看到它就说明订阅在了。
  - 原来有两条没有等：CI 上失败的那条，和同一种写法的 `copies the snapshot text from main`。这两条各加了一个 `watch` 的 mock（返回值和默认 mock 一样）。
  - 第三条原来就有这一句，是在断言「打开页面就开始采集」，顺带等到了订阅，所以它不失败。
  - 三处收成一个带说明的辅助函数 `sampleSubscribed`。
- **测试约定**：`docs/design-docs/frontend/front-preload-bridge与mock规范.md` 第 8 节加两句：`emit` 没有订阅者时事件直接丢掉；读完数据才挂上的界面，推事件之前先等订阅建立。
- **学习沉淀**：新建 `docs/learnings/2026-12/element-appeared-before-its-effects-ran.md`，索引加一行。

### 🧠 Design Intent (Why)

- **为什么不加长等待、不加重试**：事件已经丢了，等多久都等不到；重试只是让它更少失败。
- **为什么等的是 `watch(true)`**：它和订阅在同一个 effect 里，是测试里本来就看得到的东西，不用为了测试给产品代码加「我准备好了」的标志。`waitFor` 返回之前还会再过一个 `setTimeout(0)`，`watch` 返回的初始值这时已经交给了 `setState`，之后推的采样不会被它盖掉。
- **为什么不改 mock bridge**：这一批定的是只改测试。让 mock 把没人收的事件存起来补发不可取：真实的 bridge 不会替界面存事件，产品代码订阅晚了的问题会被测试盖住。让 `emit` 在没有订阅者时报错，能把这类问题直接报在出事的那一行，这次没有做，见遗留。
- **为什么新建一篇学习文档**：索引里和测试有关的两篇讲的是别的结论（「让验证能失败」讲验证不会失败；「改 vitest 的分片数」讲冷加载落在谁头上）。这一条是「元素出现不等于 effect 已经跑了」，原理在第三方库里，读仓库的代码读不出来，而且同一个文件里就出现了两处。

### 验证

- **先把条件查清**。写了一个探针：同一块界面、同一种写法，每遍重新渲染一次，记下标题出现时和用例继续时 `watch` 被调过没有。一开始以为调度器让出就必丢，只强制让出的那一组一遍没丢，才知道还要第二个条件：

  | 条件 | 遍数 | 提交后让出 | 用例先于 effect 继续 | 事件丢了 |
  |---|---|---|---|---|
  | 空闲，什么都不强制 | 60 | 3 | 1 | 1 |
  | 只强制让出（渲染里忙等 8 毫秒） | 60 | 60 | 0 | 0 |
  | 只强制计时器先到（元素出现后的微任务里忙等 3 毫秒） | 60 | 3 | 3 | 3 |
  | 两样都强制 | 60 | 60 | 60 | 60 |
  | CPU 占满（4 核上 8 个 `yes`），什么都不强制 | 600 | 348 | 5 | 5 |

  每一组里，丢事件的那几遍正好就是用例先于 effect 继续的那几遍。
- **改过的写法，同样的条件**：两样都强制，60 遍里用例先于 effect 继续 60 次，丢 0 次；CPU 占满 600 遍，让出 371 遍，先继续 5 次，丢 0 次。
- **换一份调度器跑真实的测试文件**（只在本机的依赖目录里临时换，跑完换回，核对过哈希）：act 之外的每次提交之后都让出，后面的任务排到已经排下的 `setTimeout(0)` 后面。
  - main 上的测试文件：7 条里 2 条失败。一条是 CI 上失败的那条，报错和行号（第 152 行）都一样；另一条是 `copies the snapshot text from main`。
  - 改过的测试文件：7 条全过。
- **正常条件下**：改过的测试文件在 CPU 占满时连跑 50 次，每次 7 条都通过。
- **其它检查**：`pnpm lint`、`npm run ci`、`pnpm typecheck`、`check:docs`、`check:current-docs`、`check:guard-data`（没有放宽）、改到的四份文档的 markdownlint 通过。全量 `pnpm test` 123 个单元通过；其中桌面端 378 个测试文件里 376 个通过、2 个本来就跳过，4271 条里 4260 条通过、4 条是标了「预期失败」的、7 条本来就跳过。全量测试是在 main 的 `d2817fc53` 上跑的；之后 main 进了 #252（Web 端、文档和一个脚本测试），分支接到它后面，静态检查和 `pnpm test:changed`（桌面端的全部测试、13 个脚本测试文件、全部静态检查，16 个单元）又跑了一遍，都通过。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：CI 那一次是不是正好撞上这两个条件，确认不了，日志里只有超时。能确定的是：把这两个条件造出来，得到的就是 CI 上那一条报错，行号也一样；只造一个不会。
- **遗留一：同样的条件下，渲染端别处也有失败的**。换了调度器把渲染端整套跑了两遍（250 个文件、2754 条）：除了上面两条，另有 11 个文件的 17 条两遍都失败，还有 1 条只在第一遍失败；正常的调度器下 2754 条全部通过（3 条是标了预期失败的，1 条本来就跳过）。没有一条是推事件丢了：用 `emit` 推事件的测试文件一共 27 个、126 处，别处的都通过。这个条件比真实情况苛刻得多，它让每次提交后面都有那道缝，还把后面的每个任务都往后推。2026-12-22 以来 main 的 CI 上，桌面端测试只失败过两次：一次是这次修的这条，一次是遗留二的那条。遗留二的那条也在这 18 条里，但失败的不是同一行；其余 17 条这段时间在 main 的 CI 上没有失败过。没有逐条查原因，也没有改，已登记到 `docs/exec-plans/tech-debt-tracker.md`。清单（都在 `apps/desktop/src/renderer/test/` 下）：
  - 点击时元素还带着 `pointer-events: none`（5 条）：`model-settings.test.tsx` 第 313 行；`open-file-fallback-dialog.test.tsx` 第 82 行（三个平台各一条）；`space-settings.test.tsx` 第 449 行。
  - 点开下拉之后等不到选项（2 条）：`space-engine-agent.test.tsx` 第 82、121 行。
  - 等待或点击之后紧接着的那句断言没过（11 条）：`background-tasks-panel.test.tsx` 第 75、102 行；`computer-use-approval.test.tsx` 第 208 行；`computer-use-permissions.test.tsx` 第 56 行（只在第一遍失败的就是它）；`response-selection-menu.test.tsx` 第 68 行；`settings-page.test.tsx` 第 678、717、745 行；`sidebar.test.tsx` 第 982 行；`turn-output-artifacts.test.tsx` 第 66 行；`workbench-responsive.test.tsx` 第 381 行。
- **遗留二：「操控电脑」审批那条偶尔失败的用例没有查**。`computer-use-approval.test.tsx` 的 `restores the actual approval in App…` 在 main 的 CI 上失败过一次（`7cadb4987`），失败在第 198 行：第一步等「始终允许」按钮等满 1 秒。上面的条件下它失败在第 208 行，不是同一处，所以这次的扫描没有解释 CI 上那一次。
- **遗留三：`emit` 没有订阅者时不报错**。报错的话，这类问题会直接报在推事件的那一行，而不是后面某一次等待超时。没有做：这一批只改测试，而且要先看现有用例里有没有故意在没有订阅者时推事件的，这一点没有查。

### 📁 Files Modified

- `apps/desktop/src/renderer/test/resource-usage-section.test.tsx`
- `docs/design-docs/frontend/front-preload-bridge与mock规范.md`
- `docs/learnings/2026-12/element-appeared-before-its-effects-ran.md`
- `docs/learnings/README.md`
- `docs/exec-plans/tech-debt-tracker.md`
- `docs/histories/2026-12/20261223-1947-resource-usage-test-race.md`
