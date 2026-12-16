import { expect, it, vi } from "vitest";
import { createSessionClock } from "../sessions/session-clock.js";

it("shares the session clock, pauses while hidden and tears down after the last subscriber", () => {
  vi.useFakeTimers();
  try {
    const page = Object.assign(new EventTarget(), { hidden: false });
    const subscribe = createSessionClock(() => page);
    const a = vi.fn(), b = vi.fn();
    const disposeA = subscribe(a), disposeB = subscribe(b);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(60_000);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    disposeA();
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(3_600_000);
    expect(b).toHaveBeenCalledTimes(1);
    page.hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);
    disposeB();
    page.dispatchEvent(new Event("visibilitychange"));
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});
