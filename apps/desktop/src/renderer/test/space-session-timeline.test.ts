import { describe, expect, it } from "vitest";
import type { ConversationTurn } from "../components/conversation/turns";
import type { SpaceEvent } from "../components/space/model/space-selectors";
import { DIVIDER_GAP_MS, buildTimeline, dividerText, joinsPreviousRow, mergeTimeline, turnTime, withDividers, type TimelineItem } from "../components/space/session/space-timeline";

const T0 = Date.parse("2026-12-04T10:00:00.000Z");
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
const turn = (id: string, minutes: number | null): ConversationTurn =>
  ({ id, user: minutes === null ? null : { createdAt: at(minutes) }, messages: [] }) as unknown as ConversationTurn;
const event = (key: string, minutes: number): SpaceEvent => ({ key, at: at(minutes), involves: [], type: "join", member: {} }) as unknown as SpaceEvent;
const kinds = (items: readonly TimelineItem[]) => items.map((item) => `${item.kind}:${item.key}`);

describe("turnTime", () => {
  it("用户消息、通知行、第一条消息，依次取", () => {
    expect(turnTime(turn("a", 5))).toBe(at(5));
    expect(turnTime({ id: "b", user: null, notice: { createdAt: "N" }, messages: [{ createdAt: "M" }] } as unknown as ConversationTurn)).toBe("N");
    expect(turnTime({ id: "c", user: null, messages: [{ createdAt: "M" }] } as unknown as ConversationTurn)).toBe("M");
    expect(turnTime({ id: "d", user: null, messages: [] } as unknown as ConversationTurn)).toBeUndefined();
  });
});

describe("mergeTimeline", () => {
  it("按时间合并轮次和块；同一时刻轮次在块前面", () => {
    const items = mergeTimeline([turn("t1", 0), turn("t2", 10), turn("t3", 20)], [event("e1", 5), event("e2", 10), event("e3", 30)]);
    expect(kinds(items)).toEqual(["turn:turn:t1", "event:event:e1", "turn:turn:t2", "event:event:e2", "turn:turn:t3", "event:event:e3"]);
  });

  it("只有一边时原样输出；都没有是空", () => {
    expect(kinds(mergeTimeline([turn("t", 0)], []))).toEqual(["turn:turn:t"]);
    expect(kinds(mergeTimeline([], [event("e", 0)]))).toEqual(["event:event:e"]);
    expect(mergeTimeline([], [])).toEqual([]);
  });

  it("轮次没有时间时沿用上一轮的时间（正在流式的最后一轮）", () => {
    const items = mergeTimeline([turn("t1", 0), turn("t2", null)], [event("e1", 5)]);
    expect(items.find((item) => item.key === "turn:t2")?.at).toBe(at(0));
    expect(kinds(items)).toEqual(["turn:turn:t1", "turn:turn:t2", "event:event:e1"]);
  });
});

describe("待处理卡的哨兵时间", () => {
  // 待处理卡的哨兵时间用四位年份的 ISO 串（见 space-selectors.ts）；用 Date 的极限值会以 "+" 开头，字符串比较时排到最前。
  it("mergeTimeline：待处理卡（远未来时间）排在所有轮次后面", () => {
    const pending = { ...event("keep:x", 0), at: "9999-12-31T23:59:59.999Z" };
    expect(kinds(mergeTimeline([turn("t1", 0), turn("t2", 10)], [pending]))).toEqual(["turn:turn:t1", "turn:turn:t2", "event:event:keep:x"]);
  });
});

describe("withDividers", () => {
  it("第一块前面一定有分隔；间隔不到 30 分钟不加，满 30 分钟加", () => {
    expect(DIVIDER_GAP_MS).toBe(30 * 60_000);
    const merged = mergeTimeline([], [event("a", 0), event("b", 29), event("c", 58), event("d", 88)]);
    expect(kinds(withDividers(merged))).toEqual([
      "divider:divider:event:a", "event:event:a", "event:event:b", "event:event:c", "divider:divider:event:d", "event:event:d",
    ]);
  });

  it("间隔刚好 30 分钟加分隔", () => {
    const items = withDividers(mergeTimeline([], [event("a", 0), event("b", 30)]));
    expect(kinds(items)).toEqual(["divider:divider:event:a", "event:event:a", "divider:divider:event:b", "event:event:b"]);
  });

  it("跨天即使间隔不到 30 分钟也加分隔", () => {
    const late = (day: number, minute: number) => new Date(2026, 11, day, 23, minute).toISOString();
    const a = { ...event("a", 0), at: late(4, 50) };
    const b = { ...event("b", 0), at: new Date(2026, 11, 5, 0, 5).toISOString() };
    expect(kinds(withDividers(mergeTimeline([], [a, b])))).toEqual(["divider:divider:event:a", "event:event:a", "divider:divider:event:b", "event:event:b"]);
  });

  it("跳过远未来哨兵时间：不加分隔，也不影响后面的间隔判断", () => {
    const far = { ...event("keep", 0), at: new Date(Date.UTC(5000, 0, 1)).toISOString() };
    const items = withDividers([
      ...mergeTimeline([], [event("a", 0), event("b", 5)]),
      { kind: "event", key: "event:keep", at: far.at, event: far },
    ]);
    expect(kinds(items)).toEqual(["divider:divider:event:a", "event:event:a", "event:event:b", "event:event:keep"]);
  });

  it("无法解析的时间不加分隔", () => {
    const bad = { ...event("x", 0), at: "not-a-date" };
    expect(kinds(withDividers(mergeTimeline([], [bad])))).toEqual(["event:event:x"]);
  });

  it("buildTimeline = 合并后加分隔", () => {
    expect(kinds(buildTimeline([turn("t", 0)], [event("e", 45)]))).toEqual([
      "divider:divider:turn:t", "turn:turn:t", "divider:divider:event:e", "event:event:e",
    ]);
  });
});

describe("dividerText", () => {
  const now = new Date(2026, 11, 4, 15, 30).getTime();
  const local = (y: number, m: number, d: number, h: number, min: number) => new Date(y, m - 1, d, h, min).toISOString();

  it("今天 / 昨天 / 更早的日期，时间补零", () => {
    expect(dividerText(local(2026, 12, 4, 9, 5), now)).toBe("今天 09:05");
    expect(dividerText(local(2026, 12, 3, 23, 59), now)).toBe("昨天 23:59");
    expect(dividerText(local(2026, 12, 1, 14, 0), now)).toBe("12月1日 14:00");
    expect(dividerText(local(2025, 1, 2, 8, 7), now)).toBe("1月2日 08:07");
  });

  it("无法解析的时间给空串", () => {
    expect(dividerText("oops", now)).toBe("");
  });
});

describe("joinsPreviousRow（连续派活行挨在一起）", () => {
  const dispatch = (key: string, minutes: number): SpaceEvent => ({ key, at: at(minutes), involves: [], type: "dispatch", task: {} }) as unknown as SpaceEvent;
  const [d1, d2, j, t] = [
    ...mergeTimeline([], [dispatch("task:T1", 0), dispatch("task:T2", 1), event("join:a", 2)]),
    ...mergeTimeline([turn("t1", 5)], []),
  ] as [TimelineItem, TimelineItem, TimelineItem, TimelineItem];

  it("前一项和这一项都是派活才挨在一起", () => {
    expect(joinsPreviousRow(d1, d2)).toBe(true);
    expect(joinsPreviousRow(undefined, d1)).toBe(false);
    expect(joinsPreviousRow(d2, j)).toBe(false);
    expect(joinsPreviousRow(j, d1)).toBe(false);
    expect(joinsPreviousRow(d1, t)).toBe(false);
  });
});
