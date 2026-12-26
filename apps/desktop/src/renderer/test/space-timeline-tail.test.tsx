import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { REVEAL_ITEMS, REVEAL_TURNS, TAIL_TURNS, type ViewItem } from "../components/space/session/space-timeline";
import { useTimelineTail } from "../components/space/session/use-timeline-tail";

const T0 = Date.parse("2026-12-04T10:00:00.000Z");
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
/** 一个标签的流：`count` 轮，每轮一句话，后面跟一块 Space 事件。只用到 `key`、`kind`、`turnId`。 */
const timelineOf = (count: number, firstTurn = 0): ViewItem[] => Array.from({ length: count }, (_, index) => {
  const n = firstTurn + index;
  return [
    { kind: "prompt", key: `prompt:t${n}`, turnId: `t${n}`, at: at(n) },
    { kind: "traffic", key: `event:e${n}`, at: at(n + 0.5) },
  ] as unknown as ViewItem[];
}).flat();
const mounted = (timeline: readonly ViewItem[], from: number) => timeline.slice(from).map((item) => item.key);

function open(timeline: readonly ViewItem[]) {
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
    expect(mounted(hook.result.current.items, hook.result.current.tail.from)).not.toHaveLength(TAIL_TURNS * 2 + 1);
    hook.unmount();
    const again = open(timelineOf(30));
    // 末尾 3 轮，连同它们前面紧挨着的那一块。
    expect(mounted(again.result.current.items, again.result.current.tail.from).slice(0, 2)).toEqual([`event:e${29 - TAIL_TURNS}`, `prompt:t${30 - TAIL_TURNS}`]);
  });

  it("shows earlier items a step at a time until nothing is hidden", () => {
    const timeline = timelineOf(30);
    const hook = open(timeline);
    const start = hook.result.current.tail.from;
    let shown = true;
    act(() => { shown = hook.result.current.tail.showEarlier(); });
    expect(shown).toBe(true);
    const added = timeline.slice(hook.result.current.tail.from, start);
    expect(added.filter((item) => item.kind === "prompt")).toHaveLength(REVEAL_TURNS);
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

  it("keeps the same number of items mounted when the first one is replaced under another key", () => {
    // 最上面那一轮补到了开头、或一轮结束后步骤收成一行：第一块换了 key，已经挂上的不收回去。
    const timeline = timelineOf(30);
    const hook = open(timeline);
    act(() => { hook.result.current.tail.showEarlier(); });
    const from = hook.result.current.tail.from;
    const renamed = timeline.map((item, index) => (index === from ? { ...item, key: `${item.key}:again` } : item));
    hook.rerender({ items: renamed });
    expect(hook.result.current.tail.from).toBe(from);
    // 之后照新的 key 记着，前面补进一页也不动。
    hook.rerender({ items: [...timelineOf(4, -4), ...renamed] });
    expect(mounted(hook.result.current.items, hook.result.current.tail.from)[0]).toBe(renamed[from]?.key);
  });

  it("mounts what is left when the conversation is cut back, and nothing when it is empty", () => {
    const hook = open(timelineOf(20));
    const count = 40 - hook.result.current.tail.from;
    hook.rerender({ items: timelineOf(5) });
    expect(10 - hook.result.current.tail.from).toBeLessThanOrEqual(count);
    hook.rerender({ items: [] });
    expect(hook.result.current.tail.from).toBe(0);
    hook.rerender({ items: timelineOf(30) });
    expect(hook.result.current.tail.from).toBe(mountedStart(timelineOf(30)));
  });
});

function mountedStart(timeline: readonly ViewItem[]): number {
  const { result } = open(timeline);
  return result.current.tail.from;
}
