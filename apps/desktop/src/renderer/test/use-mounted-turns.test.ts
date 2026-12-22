// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MOUNT_STEP, MOUNTED_TURNS } from "../components/conversation/mounted-turns";
import { useMountedTurns } from "../components/conversation/use-mounted-turns";

type Turn = { readonly id: string };
const turnsOf = (count: number, prefix = "t"): Turn[] => Array.from({ length: count }, (_, index) => ({ id: `${prefix}${index}` }));

type Props = { sessionId: string | null; turns: readonly Turn[]; openingCount?: number };

function setup(sessionId: string | null, turns: readonly Turn[], openingCount?: number) {
  // 每次渲染交出去的范围都记下来：换会话时不能先交出上一个会话的范围。
  const rendered: number[] = [];
  const initialProps: Props = { sessionId, turns, openingCount };
  const hook = renderHook(
    (props: Props) => {
      const mounted = useMountedTurns(props.sessionId, props.turns, props.openingCount);
      rendered.push(mounted.from);
      return mounted;
    },
    { initialProps },
  );
  return { ...hook, rendered };
}

describe("useMountedTurns", () => {
  it("mounts the tail, then a step more each time, then everything", () => {
    const turns = turnsOf(MOUNTED_TURNS + MOUNT_STEP + 2);
    const { result } = setup("s", turns);
    expect(result.current.from).toBe(MOUNT_STEP + 2);
    expect(result.current.revealedBefore).toBe(MOUNT_STEP + 2);
    expect(result.current.hasHidden()).toBe(true);

    let changed = false;
    act(() => { changed = result.current.expand(); });
    expect(changed).toBe(true);
    expect(result.current.from).toBe(2);
    // 打开时挂载的第一轮没变：它前面的是挂回来的历史。
    expect(result.current.revealedBefore).toBe(MOUNT_STEP + 2);

    act(() => { changed = result.current.expand(); });
    expect(result.current.from).toBe(0);
    expect(result.current.hasHidden()).toBe(false);
    act(() => { changed = result.current.expand(); });
    expect(changed).toBe(false);
  });

  it("collapses to the tail and forgets which turns were brought back", () => {
    const { result } = setup("s", turnsOf(60));
    act(() => { result.current.reveal((turn) => turn.id === "t7"); });
    expect(result.current.from).toBe(7);
    expect(result.current.revealedBefore).toBe(40);

    let changed = false;
    act(() => { changed = result.current.collapse(); });
    expect(changed).toBe(true);
    expect(result.current.from).toBe(40);
    expect(result.current.revealedBefore).toBe(40);
    act(() => { changed = result.current.collapse(); });
    expect(changed).toBe(false);
  });

  it("says whether a turn is loaded but not mounted, and mounts from it on request", () => {
    const { result } = setup("s", turnsOf(60));
    expect(result.current.isHidden((turn) => turn.id === "t7")).toBe(true);
    expect(result.current.isHidden((turn) => turn.id === "t40")).toBe(false);
    expect(result.current.isHidden((turn) => turn.id === "missing")).toBe(false);

    let changed = false;
    act(() => { changed = result.current.reveal((turn) => turn.id === "t40"); });
    expect(changed).toBe(false);
    act(() => { changed = result.current.reveal((turn) => turn.id === "missing"); });
    expect(changed).toBe(false);
    act(() => { changed = result.current.reveal((turn) => turn.id === "t7"); });
    expect(changed).toBe(true);
    expect(result.current.from).toBe(7);
    expect(result.current.isHidden((turn) => turn.id === "t7")).toBe(false);
  });

  it("keeps the mounted range on the same turns when an earlier page is prepended", () => {
    const turns = turnsOf(30);
    const { result, rerender } = setup("s", turns);
    expect(result.current.from).toBe(10);
    rerender({ sessionId: "s", turns: [...turnsOf(20, "earlier"), ...turns] });
    expect(result.current.from).toBe(30);
    expect(result.current.revealedBefore).toBe(30);
  });

  it("mounts an earlier page as it arrives once every loaded turn is mounted", () => {
    const turns = turnsOf(MOUNTED_TURNS + 1);
    const { result, rerender } = setup("s", turns);
    act(() => { result.current.expand(); });
    expect(result.current.from).toBe(0);
    rerender({ sessionId: "s", turns: [...turnsOf(20, "earlier"), ...turns] });
    expect(result.current.from).toBe(0);
    // 补回来的一页排在打开时挂载的第一轮前面，算历史。
    expect(result.current.revealedBefore).toBe(21);
  });

  it("starts from the tail of the new session in the same render, without handing out the old range first", () => {
    const { result, rerender, rendered } = setup("s1", turnsOf(60));
    act(() => { result.current.expand(); });
    expect(result.current.from).toBe(40 - MOUNT_STEP);

    rendered.length = 0;
    rerender({ sessionId: "s2", turns: turnsOf(100, "other") });
    expect(result.current.from).toBe(80);
    expect(result.current.revealedBefore).toBe(80);
    // 在渲染里就按新会话重算：哪一遍渲染交出去的都是新会话的范围。
    expect(new Set(rendered)).toEqual(new Set([80]));
  });

  it("starts over when the session's turns arrive after it is opened, or the first mounted turn is removed", () => {
    const { result, rerender } = setup("s", []);
    expect(result.current.from).toBe(0);
    rerender({ sessionId: "s", turns: turnsOf(50) });
    expect(result.current.from).toBe(30);

    // 回退到第 10 轮：记着的第一轮不在了。
    rerender({ sessionId: "s", turns: turnsOf(10) });
    expect(result.current.from).toBe(0);
    expect(result.current.revealedBefore).toBe(0);
  });

  it("opens with the few turns it is asked for, then fills the tail a step at a time", () => {
    const { result } = setup("s", turnsOf(60), 6);
    expect(result.current.from).toBe(54);
    expect(result.current.revealedBefore).toBe(54);
    expect(result.current.isPartial()).toBe(true);
    expect(result.current.surplus()).toBeNull();

    let changed = false;
    act(() => { changed = result.current.fill(); });
    expect(changed).toBe(true);
    expect(result.current.from).toBe(54 - MOUNT_STEP);
    // 补上的轮排在打开时挂载的第一轮前面，算历史。
    expect(result.current.revealedBefore).toBe(54);
    act(() => { result.current.fill(); });
    act(() => { result.current.fill(); });
    expect(result.current.from).toBe(40);
    expect(result.current.isPartial()).toBe(false);
    act(() => { changed = result.current.fill(); });
    expect(changed).toBe(false);
    // 收回不把补上的轮卸掉：末尾一段已经挂齐，没有多的。
    act(() => { changed = result.current.collapse(); });
    expect(changed).toBe(false);
  });

  it("uses the opening count again for the next session, and when the first mounted turn is removed", () => {
    const { result, rerender, rendered } = setup("s1", turnsOf(60), 6);
    act(() => { result.current.fill(); });
    rendered.length = 0;
    rerender({ sessionId: "s2", turns: turnsOf(100, "other"), openingCount: 4 });
    expect(result.current.from).toBe(96);
    expect(new Set(rendered)).toEqual(new Set([96]));

    // 回退到第 10 轮：记着的第一轮不在了。
    rerender({ sessionId: "s2", turns: turnsOf(10, "other"), openingCount: 4 });
    expect(result.current.from).toBe(6);
    expect(result.current.isPartial()).toBe(true);
  });

  it("names the turns a collapse would take away, and nothing while no more than the tail is mounted", () => {
    const { result, rerender } = setup("s", turnsOf(60));
    expect(result.current.surplus()).toBeNull();
    act(() => { result.current.expand(); });
    expect(result.current.surplus()).toEqual({ first: "t35", kept: "t40" });
    // 末尾一段跟着新的一轮往后挪。
    rerender({ sessionId: "s", turns: turnsOf(61) });
    expect(result.current.surplus()).toEqual({ first: "t35", kept: "t41" });
    act(() => { result.current.collapse(); });
    expect(result.current.surplus()).toBeNull();
  });

  it("keeps its callbacks across renders", () => {
    const { result, rerender } = setup("s", turnsOf(60));
    const first = result.current;
    rerender({ sessionId: "s", turns: turnsOf(61) });
    act(() => { result.current.expand(); });
    for (const name of ["hasHidden", "isPartial", "surplus", "isHidden", "expand", "fill", "collapse", "reveal"] as const) expect(result.current[name]).toBe(first[name]);
  });
});

// 性能守卫（scripts/perf-guards.json 的 mounted-turns-bounded）。
describe("useMountedTurns stays bounded", () => {
  it.each([200, 2000])("reads the same few turn ids per render while a %i-turn session streams", (count) => {
    const turns = turnsOf(count);
    const { result, rerender } = setup("s", turns);
    expect(result.current.from).toBe(count - MOUNTED_TURNS);

    let reads = 0;
    const counted = turns.map((turn) => ({ get id() { reads += 1; return turn.id; } }));
    // 流式时每批文字都是一个新数组，轮的位置不变：每次渲染只看记着的那两轮还在不在原处。
    for (let batch = 0; batch < 10; batch++) rerender({ sessionId: "s", turns: [...counted] });
    expect(reads).toBe(20);
    expect(result.current.from).toBe(count - MOUNTED_TURNS);
  });
});
