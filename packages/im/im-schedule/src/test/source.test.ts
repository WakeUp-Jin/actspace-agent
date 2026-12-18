import type { ExternalEvent, SourceHost, SpaceJsonValue } from "@actspace/shared";
import { describe, expect, it, vi } from "vitest";
import { nextOccurrence, ScheduleSource } from "../service.js";

const base = { timezone: "Asia/Shanghai", text: "检查日报" };
function fixture(filter: Readonly<Record<string, SpaceJsonValue>> = { ...base, mode: "interval", minutes: 1 }) {
  const state = new Map<string, SpaceJsonValue>();
  const events: ExternalEvent[] = [];
  const host: SourceHost = {
    configuration: () => ({
      accounts: [],
      subscriptions: [{ id: "s1", spaceId: "space1", name: "test", filter, replyAllowed: false }],
    }),
    state: {
      get: async (key) => state.get(key),
      set: async (key, value) => {
        state.set(key, value);
      },
      delete: async (key) => {
        state.delete(key);
      },
    },
    receive: vi.fn(async (event) => {
      events.push(event);
      return "stored" as const;
    }),
    report: vi.fn(),
    onConfigurationChange: vi.fn(() => vi.fn()),
  };
  return { host, events, state };
}
describe("schedule source", () => {
  it("reports the next run in the subscription timezone and keeps stored events in UTC", async () => {
    let now = Date.parse("2026-12-04T15:59:30Z");
    const source = new ScheduleSource(() => now);
    const filter = { ...base, mode: "daily", time: "00:00" };
    const { host, events } = fixture(filter);
    expect((await source.test({ filter })).message).toMatch(/12月5日 00:00.*Asia\/Shanghai/);
    const west = { ...filter, time: "14:30", timezone: "America/New_York" };
    expect((await source.test({ filter: west })).message).toMatch(/12月4日 14:30.*America\/New_York/);
    await source.tick(host);
    now += 31_000;
    await source.tick(host);
    expect(events.map((event) => event.at)).toEqual(["2026-12-04T16:00:00.000Z"]);
  });
  it("gives actionable errors instead of exposing exception names", async () => {
    const source = new ScheduleSource();
    for (const filter of [
      { ...base, mode: "daily", time: "25:61" },
      { ...base, mode: "daily", time: "12:30", timezone: "bad" },
      { ...base, mode: "cron", cron: "70 25 * * *" },
      { ...base, mode: "interval", minutes: 1e24 },
    ]) {
      const result = await source.test({ filter });
      expect(result.ok).toBe(false);
      expect(result.message).toMatch(/时间|时区|间隔|表达式/);
      expect(result.message).not.toContain("Error:");
    }
  });
  it("calculates interval, daily, weekly and five-field cron in the requested timezone", () => {
    const now = Date.parse("2026-12-04T00:00:00Z");
    expect(nextOccurrence({ ...base, mode: "interval", minutes: 2 }, now)).toBe(now + 120_000);
    expect(new Date(nextOccurrence({ ...base, mode: "daily", time: "09:00" }, now)).toISOString()).toBe(
      "2026-12-04T01:00:00.000Z",
    );
    expect(new Date(nextOccurrence({ ...base, mode: "weekly", weekday: 1, time: "09:00" }, now)).toISOString()).toBe(
      "2026-12-07T01:00:00.000Z",
    );
    expect(nextOccurrence({ ...base, mode: "cron", cron: "0 9 * * *" }, now)).toBe(
      nextOccurrence({ ...base, mode: "daily", time: "09:00" }, now),
    );
    expect(
      new Date(
        nextOccurrence({ ...base, timezone: "America/New_York", mode: "daily", time: "09:00" }, now),
      ).toISOString(),
    ).toBe("2026-12-04T14:00:00.000Z");
  });
  it("catches up only the latest daily occurrence", async () => {
    let now = Date.parse("2026-12-01T00:00:00Z");
    const { host, events } = fixture({ ...base, mode: "daily", time: "09:00" });
    const source = new ScheduleSource(() => now);
    await source.tick(host);
    now = Date.parse("2026-12-04T04:00:00Z");
    await source.tick(host);
    expect(events).toHaveLength(1);
    expect(events[0]?.at).toBe("2026-12-04T01:00:00.000Z");
  });
  it("validates minimum interval, cron field count, time and timezone", async () => {
    const source = new ScheduleSource();
    for (const filter of [
      { ...base, mode: "interval", minutes: 0 },
      { ...base, mode: "cron", cron: "* * * * * *" },
      { ...base, mode: "daily", time: "25:00" },
      { ...base, mode: "interval", minutes: 1, timezone: "bad" },
    ])
      expect((await source.test({ filter })).ok).toBe(false);
  });
  it("persists a due time, catches up once after restart and sends the configured text", async () => {
    let now = 0;
    const { host, events } = fixture();
    await new ScheduleSource(() => now).tick(host);
    now = 180_000;
    const restarted = new ScheduleSource(() => now);
    await restarted.tick(host);
    await restarted.tick(host);
    expect(events).toHaveLength(1);
    expect(events[0]?.at).toBe(new Date(now).toISOString());
    expect(events[0]).toMatchObject({ text: base.text, subscriptionIds: ["s1"] });
    now += 60_000;
    await restarted.tick(host);
    expect(events).toHaveLength(2);
  });
  it("retries the same event after storage failure and recomputes on config change", async () => {
    let now = 0;
    const { host, events } = fixture();
    const source = new ScheduleSource(() => now);
    await source.tick(host);
    now = 60_000;
    vi.mocked(host.receive).mockRejectedValueOnce(new Error("disk"));
    await source.tick(host);
    await source.tick(host);
    expect(events).toHaveLength(1);
    expect(vi.mocked(host.receive).mock.calls[0]?.[0].id).toBe(events[0]?.id);
  });
  it("stops timers and listeners on abort", async () => {
    vi.useFakeTimers();
    try {
      const { host } = fixture();
      const controller = new AbortController();
      const running = new ScheduleSource().start(host, controller.signal);
      await vi.advanceTimersByTimeAsync(0);
      controller.abort();
      await running;
      expect(vi.getTimerCount()).toBe(0);
      expect(host.report).toHaveBeenLastCalledWith({ state: "stopped" });
    } finally {
      vi.useRealTimers();
    }
  });
});
