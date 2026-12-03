import { describe, expect, it, vi } from "vitest";
import { SourceRuntime } from "../runtime.js";
import { fakeSource } from "./helpers.js";

const state = { get: async () => undefined, set: async () => {}, delete: async () => {} };
const config = { accounts: [], subscriptions: [{ id: "sub", spaceId: "spc_one", name: "One", filter: {}, replyAllowed: false }] };

describe("source runtime lifecycle", () => {
  it("backs off failed starts without flooding status changes and cancels retries on dispose", async () => {
    vi.useFakeTimers();
    const source = fakeSource(); source.start.mockRejectedValue(new Error("raw error"));
    const report = vi.fn();
    const runtime = new SourceRuntime(source.registration, state, async () => "stored", report, () => "Connection failed");
    try {
      runtime.update(config); await vi.advanceTimersByTimeAsync(0);
      expect(source.start).toHaveBeenCalledTimes(1);
      expect(report).toHaveBeenLastCalledWith({ state: "error", reason: "Connection failed" });
      await vi.advanceTimersByTimeAsync(4_999); expect(source.start).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1); expect(source.start).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(299_999); expect(source.start).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1); expect(source.start).toHaveBeenCalledTimes(3);
      await runtime.dispose(); await vi.advanceTimersByTimeAsync(600_000);
      expect(source.start).toHaveBeenCalledTimes(3);
    } finally { await runtime.dispose(); vi.useRealTimers(); }
  });

  it("keeps other accounts running when an account reports an error", async () => {
    const source = fakeSource();
    const report = vi.fn();
    const runtime = new SourceRuntime(source.registration, state, async () => "stored", report, () => "Connection failed");
    try {
      runtime.update(config);
      await Promise.resolve(); await Promise.resolve();
      source.host.report({ state: "error", accountId: "account-one", reason: "reconnecting" });
      expect(source.signals[0].aborted).toBe(false);
      expect(report).toHaveBeenLastCalledWith({ state: "error", accountId: "account-one", reason: "reconnecting" });
    } finally { await runtime.dispose(); }
  });

  it("waits for old runtime cleanup before restarting the same source", async () => {
    const source = fakeSource();
    let finish: (() => void) | undefined;
    source.start.mockImplementationOnce(async () => new Promise<void>(resolve => { finish = resolve; }));
    const runtime = new SourceRuntime(source.registration, state, async () => "stored", () => {}, () => "Connection failed");
    try {
      runtime.update(config); await Promise.resolve(); await Promise.resolve();
      runtime.update({ accounts: [], subscriptions: [] }); runtime.update(config);
      await Promise.resolve(); await Promise.resolve();
      expect(source.start).toHaveBeenCalledTimes(1);
      finish!();
      for (let i = 0; i < 6; i++) await Promise.resolve();
      expect(source.start).toHaveBeenCalledTimes(2);
    } finally { finish?.(); await runtime.dispose(); }
  });
});
