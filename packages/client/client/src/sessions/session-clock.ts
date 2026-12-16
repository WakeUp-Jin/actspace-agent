interface PageVisibility {
  readonly hidden: boolean;
  addEventListener(type: "visibilitychange", notify: () => void): void;
  removeEventListener(type: "visibilitychange", notify: () => void): void;
}

/** One minute timer per visible list, independent of session traffic.
 * Consumers read just the displayed time or local day as their snapshot. */
export function createSessionClock(getPage: () => PageVisibility) {
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setInterval> | undefined;
  const tick = () => { for (const listener of listeners) listener(); };
  const stop = () => { clearInterval(timer); timer = undefined; };
  const start = () => {
    if (!getPage().hidden && timer === undefined) timer = setInterval(tick, 60_000);
  };
  const onVisibility = () => {
    if (getPage().hidden) { stop(); return; }
    start();
    tick();
  };
  return (listener: () => void) => {
    listeners.add(listener);
    if (listeners.size === 1) {
      getPage().addEventListener("visibilitychange", onVisibility);
      start();
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        stop();
        getPage().removeEventListener("visibilitychange", onVisibility);
      }
    };
  };
}
