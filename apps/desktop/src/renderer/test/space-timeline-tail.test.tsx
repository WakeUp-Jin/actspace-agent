import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ConversationTurn } from "../components/conversation/turns";
import type { SpaceEvent } from "../components/space/model/space-selectors";
import { REVEAL_ITEMS, REVEAL_TURNS, TAIL_TURNS, buildTimeline, type TimelineItem } from "../components/space/session/space-timeline";
import { useTimelineTail } from "../components/space/session/use-timeline-tail";

const T0 = Date.parse("2026-12-04T10:00:00.000Z");
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
const turn = (index: number): ConversationTurn => ({ id: `t${index}`, user: { createdAt: at(index) }, messages: [] }) as unknown as ConversationTurn;
const event = (key: string, minutes: number): SpaceEvent => ({ key, at: at(minutes), involves: [], type: "join", member: {} }) as unknown as SpaceEvent;
/** 一个成员标签：`count` 轮，每轮后面跟一块（结果通知）。 */
const timelineOf = (count: number, firstTurn = 0) => buildTimeline(
  Array.from({ length: count }, (_, index) => turn(firstTurn + index)),
  Array.from({ length: count }, (_, index) => event(`e${firstTurn + index}`, firstTurn + index + 0.5)),
);
const mounted = (timeline: readonly TimelineItem[], from: number) => timeline.slice(from).map((item) => item.key);

function open(timeline: readonly TimelineItem[]) {
  return renderHook(({ items }) => ({ items, tail: useTimelineTail(items) }), { initialProps: { items: timeline } });
}

describe("useTimelineTail", () => {
  it("mounts the same number of items whether the tab holds 10 turns or 2000", () => {
    const counts = [10, 2000].map((turns) => {
      const timeline = timelineOf(turns);
      const { result } = open(timeline);
      return timeline.length - result.current.tail.from;
    });
    expect(counts[0]).toBe(counts[1]);
    expect(counts[0]).toBeLessThanOrEqual(TAIL_TURNS * 2 + 1);
  });

  it("does not search the timeline again while new content is appended", () => {
    const first = timelineOf(500);
    const hook = open(first);
    const from = hook.result.current.tail.from;
    for (let extra = 1; extra <= 20; extra++) {
      const next = timelineOf(500 + extra);
      const search = vi.spyOn(next, "findIndex");
      hook.rerender({ items: next });
      expect(search).not.toHaveBeenCalled();
      expect(hook.result.current.tail.from).toBe(from);
      expect(next.length - hook.result.current.tail.from).toBe(first.length - from + extra * 2);
    }
  });

  it("starts from the tail again each time the tab is opened", () => {
    const hook = open(timelineOf(30));
    act(() => { hook.result.current.tail.showEarlier(); });
    expect(mounted(hook.result.current.items, hook.result.current.tail.from)[0]).not.toBe(`turn:t${30 - TAIL_TURNS}`);
    hook.unmount();
    const again = open(timelineOf(30));
    expect(mounted(again.result.current.items, again.result.current.tail.from)[0]).toBe(`turn:t${30 - TAIL_TURNS}`);
  });

  it("shows earlier items a step at a time until nothing is hidden", () => {
    const timeline = timelineOf(30);
    const hook = open(timeline);
    const start = hook.result.current.tail.from;
    let shown = true;
    act(() => { shown = hook.result.current.tail.showEarlier(); });
    expect(shown).toBe(true);
    const added = timeline.slice(hook.result.current.tail.from, start);
    expect(added.filter((item) => item.kind === "turn")).toHaveLength(REVEAL_TURNS);
    expect(added.length).toBeLessThanOrEqual(REVEAL_ITEMS);
    for (let round = 0; round < 10; round++) act(() => { hook.result.current.tail.showEarlier(); });
    expect(hook.result.current.tail.from).toBe(0);
    act(() => { shown = hook.result.current.tail.showEarlier(); });
    expect(shown).toBe(false);
  });

  it("keeps the same first item when an earlier page is put in front", () => {
    const hook = open(timelineOf(10, 100));
    const first = mounted(hook.result.current.items, hook.result.current.tail.from)[0];
    hook.rerender({ items: timelineOf(110, 0) });
    expect(mounted(hook.result.current.items, hook.result.current.tail.from)[0]).toBe(first);
    // 读回的那一页要点了才挂。
    act(() => { hook.result.current.tail.showEarlier(); });
    expect(hook.result.current.tail.from).toBeLessThan(hook.result.current.items.findIndex((item) => item.key === first));
  });

  it("mounts from a hidden item when asked to reveal it, and reports items already mounted or unknown", () => {
    const hook = open(timelineOf(40));
    let revealed = false;
    act(() => { revealed = hook.result.current.tail.reveal("event:e5"); });
    expect(revealed).toBe(true);
    expect(mounted(hook.result.current.items, hook.result.current.tail.from)[0]).toBe("event:e5");
    act(() => { revealed = hook.result.current.tail.reveal("event:e39"); });
    expect(revealed).toBe(false);
    act(() => { revealed = hook.result.current.tail.reveal("event:missing"); });
    expect(revealed).toBe(false);
  });

  it("falls back to the tail when the first mounted item is gone", () => {
    const hook = open(timelineOf(20));
    hook.rerender({ items: timelineOf(5) });
    expect(hook.result.current.tail.from).toBe(mountedStart(timelineOf(5)));
    hook.rerender({ items: [] });
    expect(hook.result.current.tail.from).toBe(0);
  });
});

function mountedStart(timeline: readonly TimelineItem[]): number {
  const { result } = open(timeline);
  return result.current.tail.from;
}
