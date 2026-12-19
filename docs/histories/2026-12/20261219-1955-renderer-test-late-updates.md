## [2026-12-19 19:55] | Task: 改掉结束时还有界面更新没等完的 19 个 renderer 用例，并让同类用例以后直接失败

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Linux 虚拟机（4 核）`

### 📥 User Query

> 改掉 19 个结束时还有界面更新没等完的测试用例

前端第一批修复之后列了几项后续，这是用户选中的其中一项。那 19 个用例登记在技术债里：它们结束时还有更新在路上，当时不报是因为界面先卸载。

### 🛠 Changes Overview

**Scope:** `apps/desktop` 的 renderer 测试和测试 setup，bridge 与 mock 规范。没有改产品代码。

**Key Actions:**

- **19 个用例等完自己触发的更新**：
  - 17 个是 Radix 弹层打开后异步算出的位置：`context-popup` 4 个、`session-ime` 6 个、`right-panel-review` 3 个、`sidebar` 2 个、`composer` 1 个、`conversation-view-navigation` 1 个。打开（或聚焦出提示）之后加 `await act(async () => {})`。
  - 1 个是 `composer` 里浮层关掉之后的事：焦点在下一个 0 毫秒计时器里回到触发按钮，按钮的提示跟着弹出。末尾等这个计时器。
  - 1 个是 `conversation-view-tooltip` 里流式文字的逐帧输出。断言前用 `findByText` 等文字放完。
- **用例结束时还在 Promise 链上的更新算失败**：`test/setup.ts` 在 RTL 卸载界面之前先让出一千次微任务。这类更新于是落在还挂着的界面上，由已有的报错守卫按「not wrapped in act」判失败。
- **守卫的测试**：`console-error-guard.test.tsx` 加一条标了 `fails` 的用例，组件在 200 环的 Promise 链之后更新状态，用例同步结束；去掉 setup 里的等待它就变红。
- **规范**：`front-preload-bridge与mock规范.md` §8 写明这项检查查什么、不查什么，对照表加「打开 Radix 弹层后直接断言或结束」一行。

### 🧠 Design Intent (Why)

- **为什么不只改 19 个用例**：这些用例之所以一直是绿的，靠的是「卸载比更新先到」这个时序。只改用例的话，下一个打开弹层就结束的用例照样静默通过，还得有人记得隔一阵手动复查。把检查常开，这类用例写出来的那一刻就失败，失败信息指向规范里的写法。
- **为什么只让出微任务**：先试过在卸载前等计时器。等 0 毫秒时，逐帧和计时器类的更新赶不赶得上那一拍每次不同，同一批文件两遍报出的用例不一样；等 50 毫秒时全量报 48 个，其中 29 个每次不完全一样，全量还慢了四分之一。只让出微任务时没有时间因素：在改之前的用例上跑全量，报出的正好是 19 个里由 Promise 串起来的那 17 个，另外两个（计时器、逐帧）不在内。
- **为什么这不是「在 setup 里替用例等」**：上一批修复里否掉的做法是在 setup 里把等待包进 act，那会让警告消失而用例照旧。这里的等待不在 act 里，作用相反：让没等的更新暴露出来。
- **另外 29 个用例没有改**：它们结束时还有计时器、动画帧或懒加载的结果没到。组件卸载时会取消自己的计时器和动画帧，其余的到的时候界面已经不在了；为了一项有噪音的检查给每个用例加「等一帧」，只会让用例变长。清单和查法登记在技术债里。

### 验证

- **检查报的是该报的**：只接上等待、用例不改，renderer 全量 17 个失败，全部是 `PopperContent` / `Popper` 的更新，和上面的 17 个一一对应。
- **让出次数**：在 4 个文件上量过，让出 0、5、10、20、40、80、160、1000 次时分别报 4、6、6、6、9、11、15、15 个，取 1000。一千次让出在 Node 里约 0.06 毫秒。
- **改完之后**：renderer 全量连跑 4 轮，每轮 294 个文件、3295 个用例通过，3 个标了 `fails` 的按预期失败，用时 190–196 秒。
- **变异**：去掉 setup 里的等待，新加的用例报「Expect test to fail」。
- **工程检查**：`pnpm lint`、`pnpm typecheck`、desktop 全量测试、`pnpm check:docs`。

### Unverified & Leftovers（未验证与遗留）

- **未验证**：只在本机 Linux 上跑过；其余包的测试交给 CI。
- **遗留**（登记在 `docs/exec-plans/tech-debt-tracker.md`）：
  - 计时器、`requestAnimationFrame`、懒加载的结果不在检查里，上面说的 29 个用例没有改。
  - 守卫仍然不管 `console.warn`。
  - 以后新写的用例，打开 Radix 弹层后直接断言或结束会失败，要按规范 §8 加一句等待。
  - 守卫自己的测试每轮在日志里多留一条故意触发的 act 警告，组件名是 `LateUpdateOnPurpose`。

### 📁 Files Modified

- `apps/desktop/src/renderer/test/setup.ts`、`console-error-guard.test.tsx`
- `apps/desktop/src/renderer/test/composer.test.tsx`、`context-popup.test.tsx`、`conversation-view-navigation.test.tsx`、`conversation-view-tooltip.test.tsx`、`right-panel-review.test.tsx`、`session-ime.test.tsx`、`sidebar.test.tsx`
- `docs/design-docs/frontend/front-preload-bridge与mock规范.md`
- `docs/exec-plans/tech-debt-tracker.md`
