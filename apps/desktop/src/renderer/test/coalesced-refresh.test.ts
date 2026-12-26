import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCoalescedRefresh } from "../session/coalesced-refresh";

describe("coalesced refresh", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("reads the list twice for a burst of notifications, however many arrive", async () => {
    for (const notifications of [10, 1000]) {
      let finish!: () => void;
      const run = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
      const refresh = createCoalescedRefresh(run, 1000, () => {});
      for (let index = 0; index < notifications; index += 1) refresh.request();
      expect(run).toHaveBeenCalledTimes(1);
      finish();
      await vi.advanceTimersByTimeAsync(999);
      expect(run).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(run).toHaveBeenCalledTimes(2);
      finish();
      await vi.advanceTimersByTimeAsync(5000);
      expect(run).toHaveBeenCalledTimes(2);
      refresh.dispose();
    }
  });

  it("reads at once when the previous round started long enough ago", async () => {
    const run = vi.fn(async () => {});
    const refresh = createCoalescedRefresh(run, 1000, () => {});
    refresh.request();
    await vi.advanceTimersByTimeAsync(1000);
    refresh.request();
    expect(run).toHaveBeenCalledTimes(2);
    refresh.dispose();
  });

  it("waits for a slow round instead of starting a second one beside it", async () => {
    let finish!: () => void;
    const run = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const refresh = createCoalescedRefresh(run, 1000, () => {});
    refresh.request();
    await vi.advanceTimersByTimeAsync(3000);
    refresh.request();
    expect(run).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
    refresh.dispose();
  });

  it("reports a failed round and still reads again for what arrived meanwhile", async () => {
    const errors: unknown[] = [];
    const run = vi.fn().mockRejectedValueOnce(new Error("Too many pending requests")).mockResolvedValue(undefined);
    const refresh = createCoalescedRefresh(run, 1000, error => errors.push(error));
    refresh.request();
    refresh.request();
    await vi.advanceTimersByTimeAsync(1000);
    expect(errors).toHaveLength(1);
    expect(run).toHaveBeenCalledTimes(2);
    refresh.dispose();
  });

  it("stops after dispose", async () => {
    const run = vi.fn(async () => {});
    const refresh = createCoalescedRefresh(run, 1000, () => {});
    refresh.request();
    refresh.request();
    refresh.dispose();
    await vi.advanceTimersByTimeAsync(5000);
    refresh.request();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
