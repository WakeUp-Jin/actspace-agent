import { describe, expect, it, vi } from "vitest";
import type { ResourceSample } from "@actspace/shared";
import { CALL_WINDOW_MS, CallLatencyLog, SLOW_CALL_MS, timedCall } from "../resource-monitor/call-latency";
import { formatResourceSnapshot } from "../resource-monitor/snapshot-text";

const NOW = new Date(2026, 11, 25, 12, 3, 41).getTime();

describe("service call latency", () => {
  it("counts the calls of the last two minutes and lists the slowest ones first", () => {
    const log = new CallLatencyLog();
    log.record("sessions.list", NOW - CALL_WINDOW_MS - 1, 9_000, true);
    log.record("sessions.list", NOW - 60_000, 12, true);
    log.record("sessions.inspect", NOW - 30_000, 1_840, true);
    log.record("spaces.get", NOW - 20_000, SLOW_CALL_MS, false);
    log.record("sessions.list", NOW - 1_000, SLOW_CALL_MS - 1, true);

    expect(log.summary(NOW)).toEqual({
      calls: 4,
      slow: 2,
      slowest: [
        { method: "sessions.inspect", at: NOW - 30_000, durationMs: 1_840, ok: true },
        { method: "spaces.get", at: NOW - 20_000, durationMs: SLOW_CALL_MS, ok: false },
      ],
      truncated: false,
    });
  });

  it("keeps a fixed number of calls however many are made, and says when the count is only the latest part", () => {
    const log = new CallLatencyLog();
    for (let index = 0; index < 100_000; index += 1) log.record("sessions.list", NOW, 1, true);

    const summary = log.summary(NOW);
    expect(summary.calls).toBe(512);
    expect(summary.truncated).toBe(true);
    expect(summary.slowest).toEqual([]);
  });

  it("times a call that resolves and one that rejects, and passes the outcome through", async () => {
    const onCall = vi.fn();
    expect(await timedCall(onCall, "sessions.list", Promise.resolve("value"))).toBe("value");
    await expect(timedCall(onCall, "sessions.inspect", Promise.reject(new Error("gone")))).rejects.toThrow("gone");

    expect(onCall.mock.calls.map(([method, , ok]) => [method, ok])).toEqual([["sessions.list", true], ["sessions.inspect", false]]);
    expect(onCall.mock.calls.every(([, durationMs]) => typeof durationMs === "number" && durationMs >= 0)).toBe(true);
    expect(await timedCall(undefined, "sessions.list", Promise.resolve(1))).toBe(1);
  });
});

describe("snapshot text with service calls", () => {
  const sample: ResourceSample = {
    sampledAt: NOW, cpuPercent: 1, rssKiB: 1024, mainCpuPercent: 1, mainThreadDelayMs: 1, agentProcessesAvailable: true, groups: [],
  };
  const base = { sample, platform: "darwin arm64", cores: 10, appVersion: "0.1.0", footprint: null };

  it("adds the call count and the slowest calls with their local time", () => {
    const text = formatResourceSnapshot({
      ...base,
      hostCalls: {
        calls: 312, slow: 2, truncated: false,
        slowest: [
          { method: "sessions.inspect", at: NOW, durationMs: 1_840.4, ok: true },
          { method: "spaces.get（远程）", at: NOW - 3_000, durationMs: 250, ok: false },
        ],
      },
    });
    expect(text).toContain("服务请求（最近 2 分钟）  312 次 · 超过 200 ms 的 2 次\n  12:03:41  sessions.inspect  1840 ms\n  12:03:38  spaces.get（远程）  250 ms（失败）\n");
  });

  it("marks a count that is only the latest part", () => {
    const text = formatResourceSnapshot({ ...base, hostCalls: { calls: 512, slow: 0, truncated: true, slowest: [] } });
    expect(text).toContain("服务请求（最近 2 分钟）  至少 512 次 · 超过 200 ms 的 0 次");
  });

  it("leaves the section out when no call record is given", () => {
    expect(formatResourceSnapshot(base)).not.toContain("服务请求");
  });
});
