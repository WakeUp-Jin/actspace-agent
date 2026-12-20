import { afterAll } from "vitest";

type TimeoutHost = Pick<typeof globalThis, "setTimeout" | "clearTimeout">;

/**
 * 当前这一组用例（写在文件顶层就是整个测试文件）跑完时，取消经 `setTimeout` 排下、还没触发的计时器。
 *
 * 浏览器关掉页面，页面里的计时器跟着没了。Vitest 的 jsdom 环境做不到这一点：`window.setTimeout` 就是 Node 的那个，
 * 拆环境时没人清。组件卸载时漏清的计时器于是在文件跑完之后触发，这时 `window` 已经没有了，
 * React 一更新状态就抛 `ReferenceError: window is not defined`。别的测试文件还在跑的话，
 * Vitest 把它算成整次运行的未处理错误：用例全过，运行失败。
 * 它只在 worker 拆完环境之后又活过了计时器剩下的时间才出现，所以表现为 CI 上偶尔红一次。
 *
 * 已知会漏的：Radix HoverCard 的触发器先悬停再获得焦点（鼠标点一下就是这样），排了两个打开计时器，卸载时只清后一个。
 *
 * 只管 `setTimeout`。`vi.useFakeTimers()` 打开期间排的计时器不是真的，不经过这里，也不需要取消。
 */
export function cancelPendingTimeoutsWhenDone(host: TimeoutHost = globalThis): void {
  const pending = new Set<unknown>();
  // 收尾用这里存下的原函数，不经过用例可能换上的假计时器。
  const { setTimeout: nativeSetTimeout, clearTimeout: nativeClearTimeout } = host;
  const trackedSetTimeout = (handler: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
    const id = nativeSetTimeout(function (this: unknown) {
      pending.delete(id);
      Reflect.apply(handler, this, args);
    }, delay);
    pending.add(id);
    return id;
  };
  // 带上原函数自己的属性（Node 在上面挂了 promisify 用的那个）。
  host.setTimeout = Object.assign(trackedSetTimeout, nativeSetTimeout) as typeof setTimeout;
  // 取消过的不再留着，否则它的回调连同闭包里的组件要到文件结束才能回收。
  host.clearTimeout = ((id?: Parameters<typeof clearTimeout>[0]) => {
    pending.delete(id);
    nativeClearTimeout(id);
  }) as typeof clearTimeout;
  afterAll(() => {
    for (const id of pending) nativeClearTimeout(id as Parameters<typeof clearTimeout>[0]);
    pending.clear();
  });
}
