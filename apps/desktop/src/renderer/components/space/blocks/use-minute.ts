import { useSyncExternalStore } from "react";

/**
 * 每分钟刷新一次的「现在」。整个窗口共用一个 setInterval：有卡片在用才开，最后一张卸载就停。
 * 「已等了 3 分钟」这类文字用它，不要每张卡各开定时器。
 */
const MINUTE_MS = 60_000;
let now = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      for (const item of listeners) item();
    }, MINUTE_MS);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

export function useMinute(): number {
  return useSyncExternalStore(subscribe, () => now, () => now);
}

/** 测试用：当前有多少个订阅者。 */
export const minuteListenerCount = (): number => listeners.size;
