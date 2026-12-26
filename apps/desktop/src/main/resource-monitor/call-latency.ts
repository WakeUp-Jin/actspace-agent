/**
 * 主进程发给本机服务的请求各用了多久。界面上每一次读会话、读列表都走这条路，
 * 服务忙不过来时最先慢的就是它们，「复制快照」把最近 2 分钟的情况带上。
 *
 * 每次请求只往固定大小的环里写一格，不随运行时间增长。
 */
export const CALL_WINDOW_MS = 120_000;
export const SLOW_CALL_MS = 200;
const CAPACITY = 512;
const SLOWEST_SHOWN = 5;

export type SlowCall = { readonly method: string; readonly at: number; readonly durationMs: number; readonly ok: boolean };
export type CallLatencySummary = {
  readonly calls: number;
  readonly slow: number;
  readonly slowest: readonly SlowCall[];
  /** 这段时间的请求比环装得下的多，`calls` 和 `slow` 只是最近的那一部分。 */
  readonly truncated: boolean;
};

export class CallLatencyLog {
  private readonly entries: (SlowCall | undefined)[] = new Array<SlowCall | undefined>(CAPACITY).fill(undefined);
  private next = 0;

  record(method: string, at: number, durationMs: number, ok: boolean): void {
    this.entries[this.next] = { method, at, durationMs, ok };
    this.next = (this.next + 1) % CAPACITY;
  }

  summary(now: number): CallLatencySummary {
    const recent = this.entries.filter((entry): entry is SlowCall => entry !== undefined && now - entry.at <= CALL_WINDOW_MS);
    return {
      calls: recent.length,
      slow: recent.filter(entry => entry.durationMs >= SLOW_CALL_MS).length,
      slowest: [...recent].sort((a, b) => b.durationMs - a.durationMs).slice(0, SLOWEST_SHOWN).filter(entry => entry.durationMs >= SLOW_CALL_MS),
      truncated: recent.length === CAPACITY,
    };
  }
}

/** Reports how long `call` took, whether it resolved or rejected, and passes its outcome through unchanged. */
export async function timedCall<T>(onCall: ((method: string, durationMs: number, ok: boolean) => void) | undefined, method: string, call: Promise<T>): Promise<T> {
  if (!onCall) return call;
  const startedAt = performance.now();
  try {
    const result = await call;
    onCall(method, performance.now() - startedAt, true);
    return result;
  } catch (error) {
    onCall(method, performance.now() - startedAt, false);
    throw error;
  }
}
