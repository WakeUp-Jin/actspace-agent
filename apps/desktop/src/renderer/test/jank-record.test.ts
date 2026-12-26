import { describe, expect, it } from "vitest";
import { formatJank, JANK_WINDOW_MS, JankRecord } from "../jank-record";

const NOW = new Date(2026, 11, 25, 12, 3, 41).getTime();

describe("jank record", () => {
  it("returns only what happened in the last two minutes", () => {
    const record = new JankRecord();
    record.add({ kind: "long-task", at: NOW - JANK_WINDOW_MS - 1, durationMs: 900 });
    record.add({ kind: "long-task", at: NOW - 5_000, durationMs: 120 });

    expect(record.recent(NOW)).toEqual([{ kind: "long-task", at: NOW - 5_000, durationMs: 120 }]);
  });

  it("counts the several events the browser reports for one click as one interaction, keeping the longest", () => {
    const record = new JankRecord();
    record.add({ kind: "slow-event", at: NOW, durationMs: 300, name: "点击", interaction: 7 });
    record.add({ kind: "slow-event", at: NOW, durationMs: 408, name: "点击", interaction: 7 });
    record.add({ kind: "slow-event", at: NOW, durationMs: 350, name: "点击", interaction: 7 });
    record.add({ kind: "slow-event", at: NOW + 1_000, durationMs: 120, name: "按键", interaction: 8 });

    expect(record.recent(NOW + 1_000).map(entry => [entry.name, entry.durationMs])).toEqual([["点击", 408], ["按键", 120]]);
  });

  it("keeps a fixed number of entries however long the app runs", () => {
    const record = new JankRecord();
    for (let index = 0; index < 50_000; index += 1) record.add({ kind: "long-task", at: NOW, durationMs: 60 });

    expect(record.recent(NOW)).toHaveLength(256);
  });
});

describe("jank snapshot text", () => {
  it("counts long tasks and slow interactions and lists the slowest with their local time", () => {
    const text = formatJank([
      { kind: "long-task", at: NOW - 4_000, durationMs: 412 },
      { kind: "long-task", at: NOW - 3_000, durationMs: 88.4 },
      { kind: "slow-event", at: NOW, durationMs: 880, name: "按键", waitedMs: 700 },
      { kind: "slow-event", at: NOW - 1_000, durationMs: 130, name: "点击", waitedMs: 0.2 },
    ], true);

    expect(text).toBe([
      "",
      "界面卡顿（最近 2 分钟）",
      "  长任务（占住界面线程 50 ms 以上）  2 次 · 最长 412 ms · 合计 500 ms",
      "  慢交互（点击、按键到界面更新超过 100 ms）  2 次 · 最慢 880 ms",
      "  12:03:41  按键  880 ms（其中等待 700 ms）",
      "  12:03:37  长任务  412 ms",
      "  12:03:40  点击  130 ms",
      "  12:03:38  长任务  88 ms",
      "",
    ].join("\n"));
  });

  it("writes zero when nothing was slow", () => {
    const text = formatJank([], true);
    expect(text).toContain("长任务（占住界面线程 50 ms 以上）  0 次");
    expect(text).toContain("慢交互（点击、按键到界面更新超过 100 ms）  0 次");
  });

  it("lists at most eight entries and marks a full record as a lower bound", () => {
    const entries = Array.from({ length: 256 }, (_, index) => ({ kind: "long-task" as const, at: NOW, durationMs: 60 + index }));
    const text = formatJank(entries, true);

    expect(text).toContain("至少 256 次");
    expect(text.split("\n").filter(line => line.includes("12:03:41"))).toHaveLength(8);
  });

  it("says so when the environment cannot report jank, instead of claiming there was none", () => {
    expect(formatJank([], false)).toBe("\n界面卡顿（最近 2 分钟）  当前环境读不到\n");
  });
});
