## [2026-12-19 21:46] | Task: renderer 测试文件跑完后才触发的计时器不再让整次运行失败

### 🤖 Execution Context

- **Agent ID**: `Cursor Cloud Agent`
- **Base Model**: `Claude Fable 5.2`
- **Runtime**: `Cursor 云端 Agent（Linux VM，4 核）`

### 📥 User Query

> 没有单独的指令。维护任务里另一个 PR（#182，只改脚本和文档）的 CI 红在「桌面端测试 (3/3)」：1,514 个用例全过，Vitest 报了一个未处理错误。用户担心的正是这一类：测试说通过了，运行却是红的，而且下次换个 PR 又碰上。

### 🛠 Changes Overview

**Scope:** `apps/desktop/src/renderer/test/`（只动测试基础设施，没有改产品代码）、`docs/design-docs/frontend/front-preload-bridge与mock规范.md`

**Key Actions:**

- **`test/helpers/pending-timeouts.ts`（新）**：`cancelPendingTimeoutsWhenDone()` 记下经 `setTimeout` 排下、还没触发的计时器，在当前这一组用例的 `afterAll` 里取消。触发过的和用例自己取消的随时从名单里拿掉。
- **`test/setup.ts`**：文件末尾调用一次。setup 里注册的 `afterAll` 最后执行，这时 RTL 已经卸载完界面，还没拆 jsdom。
- **`test/pending-timeouts.test.tsx`（新，9 例）**：辅助函数本身 5 例；文件结束时假计时器还开着 2 例；真实情形 2 例（点一下 HoverCard 的触发器再卸载，漏掉的打开计时器不再触发）。
- **规范 §8** 加一句：setup 做了这件事，用例不用为了等组件漏清的计时器多等。

### 🧠 Design Intent (Why)

失败是这样来的：

1. `user-message.test.tsx` 有三条用例用鼠标点「N 条批注」胶囊。胶囊外面包着 Radix 的 HoverCard。
2. 鼠标点一下，触发器先收到 `pointerenter` 再收到 `focus`，Radix 两次都调 `handleOpen`，每次排一个 100 毫秒的打开计时器，第二次把第一次的编号覆盖掉。卸载时只清得到后一个。
3. 漏掉的那个在 100 毫秒后调 `onOpenChange(true)`，也就是胶囊里的 `setOpen`。
4. 点胶囊的三条用例在文件末尾，后面只剩一条同步用例，所以 100 毫秒内文件已经跑完、jsdom 已经拆掉。React 更新状态要读 `window.event`，抛 `ReferenceError: window is not defined`。
5. worker 这时如果还活着，而且别的测试文件还在跑，Vitest 把它记成整次运行的未处理错误，退出码非零。worker 先退出了就什么都不报，所以是偶发的。

浏览器关页面时，页面里的计时器跟着没了。Vitest 的 jsdom 环境里 `window.setTimeout` 就是 Node 的，拆环境时没人清。这次补的就是这一步，和浏览器的行为对齐。

没有选的做法：

- **在用例里等 100 多毫秒**：只治这三条，下一个点 HoverCard 的用例照旧。
- **给 Radix 打补丁**（`handleOpen` 里先清上一个计时器）：要跟着 Radix 的版本维护，而且只治 HoverCard 一个组件。
- **让 Vitest 忽略未处理错误**：是把检查关掉，真的错误也一起放过。
- **文件结束时有没触发的计时器就算失败**：防抖、动画、Radix 内部的计时器在文件结束时没到期是正常的，会逼着大量用例为了等计时器而多等。

只管 `setTimeout`，也就是这次看到的失败。动画帧不用管：`requestAnimationFrame` 是 jsdom 自己的，拆环境时 `window.close()` 会停掉。`setInterval` 和 `setTimeout` 一样是 Node 的，漏了同样会在拆环境后触发；没有见过这样的失败，而且漏清 `setInterval` 多半是组件自己的问题，替它悄悄取消不合适，所以没有接。

### 验证

- **复现**：把 renderer 的环境换成「拆完 jsdom 再等 300 毫秒」的版本，同时跑 `user-message.test.tsx` 和一个睡 3 秒的测试文件。
  - setup 不接这一行：`Unhandled Errors … ReferenceError: window is not defined … Object.changeOpen … react-hover-card`，`Test Files 2 passed`、`Errors 1 error`，退出码 1。和 CI 上是同一个报错、同一条调用栈。
  - 接上之后：退出码 0。
  - 复现用的环境和配置是临时文件，没有进仓库。
- **变异**：`afterAll` 里不取消，新测试 9 例里 3 例失败（三组各一例）。去掉真实情形那一组的调用，「漏掉的计时器不再触发」失败，`onOpenChange` 被调了一次。
- renderer 全量：294 个文件里 293 个通过、1 个按环境变量跳过（`trajectory-streaming-perf`，本来就跳过），3,289 个用例里 3,285 个通过、4 个跳过，用时 192 秒。同一台机器上不接这一行、不带新测试：293 个文件、3,280 个用例，194 秒。每个 `setTimeout` 多包的一层在用时上看不出来。
- `pnpm lint`、`pnpm --filter @actspace/desktop typecheck`、`pnpm check:docs`。

### Unverified & Leftovers（未验证与遗留）

- 这个偶发失败在 CI 上出现的频率没有统计。只确认了 #182 的一次，和它在本机能稳定复现。
- `apps/web` 的测试也用 jsdom，setup 是另一份，没有接这个函数：那边没有用到 HoverCard，也没有见过同样的失败。
- Radix HoverCard 的计时器泄漏在产品里还在：胶囊卸载后 100 毫秒内会多调一次 `setOpen`。React 18 对已卸载组件的状态更新什么也不做，用户看不到，没有处理。
- 用例里如果用 `vi.useFakeTimers()` 打开了假计时器，这期间排的计时器不是真的，不在名单里，也不需要取消。

### 📁 Files Modified

- `apps/desktop/src/renderer/test/helpers/pending-timeouts.ts`（新）
- `apps/desktop/src/renderer/test/pending-timeouts.test.tsx`（新）
- `apps/desktop/src/renderer/test/setup.ts`
- `docs/design-docs/frontend/front-preload-bridge与mock规范.md`
- `docs/histories/2026-12/20261219-2146-renderer-test-leaked-timers.md`
