/**
 * 把一阵「该刷新了」的通知合并成少数几次读取。
 *
 * 第一条通知立刻读。读的过程中、或距上一轮开始还不到 `minIntervalMs` 时再来的通知只记一笔，
 * 等上一轮读完并且间隔满了再读一轮。同一时刻最多一轮在读，旧结果不会盖掉新结果。
 *
 * 读取的轮数和通知条数无关：成员干活时每条会话事件都会来一条通知，读的是整张会话列表。
 */
export function createCoalescedRefresh(
  run: () => Promise<void>,
  minIntervalMs: number,
  onError: (error: unknown) => void,
): { readonly request: () => void; readonly dispose: () => void } {
  let disposed = false;
  let running = false;
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastStart = Number.NEGATIVE_INFINITY;
  const start = () => {
    timer = undefined;
    if (disposed) return;
    pending = false;
    running = true;
    lastStart = Date.now();
    void run().catch(onError).finally(() => {
      running = false;
      if (pending) schedule();
    });
  };
  const schedule = () => {
    if (disposed || running || timer !== undefined) return;
    // 系统时间被往回调时不多等。
    const wait = Math.min(minIntervalMs, lastStart + minIntervalMs - Date.now());
    if (wait <= 0) start();
    else timer = setTimeout(start, wait);
  };
  return {
    request: () => { pending = true; schedule(); },
    dispose: () => { disposed = true; clearTimeout(timer); },
  };
}
