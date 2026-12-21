// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpaceMessageIndexEntry } from "@actspace/shared";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { flightEnds, joinFlightEnds, playStarFlight, prefersReducedMotion, startedFlights } from "../components/space/tabs/star-flight";
import { COORD, USER, agent, makeEntry } from "./space-panel-fixtures";

const rect = (left: number, width = 80): DOMRect => ({ left, top: 10, width, height: 30, right: left + width, bottom: 40, x: left, y: 10, toJSON: () => ({}) }) as DOMRect;

function addTab(id: string, left = 0, width = 80): HTMLElement {
  const el = document.createElement("div");
  el.dataset.tabId = id;
  el.getBoundingClientRect = () => rect(left, width);
  document.body.appendChild(el);
  return el;
}

function stubMotion(reduced: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({ matches: reduced && query.includes("reduce"), media: query })) as unknown as typeof window.matchMedia;
}

type FakeAnimation = { onfinish: (() => void) | null; oncancel: (() => void) | null };
let animations: FakeAnimation[];
let animate: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = "";
  stubMotion(false);
  animations = [];
  animate = vi.fn(() => { const a: FakeAnimation = { onfinish: null, oncancel: null }; animations.push(a); return a; });
  (HTMLElement.prototype as unknown as { animate: unknown }).animate = animate;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 1; });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate;
});

describe("flightEnds：哪些流水能飞", () => {
  const entry = (over: Partial<SpaceMessageIndexEntry>) => makeEntry({ kind: "agent", from: COORD, to: [agent("fe")], ...over });

  it("协调 Agent 与成员、成员与成员之间的信和结果能飞，取第一个接收者", () => {
    expect(flightEnds(entry({}))).toEqual({ from: COORD_TAB, to: "fe" });
    expect(flightEnds(entry({ kind: "result", from: agent("fe"), to: [COORD] }))).toEqual({ from: "fe", to: COORD_TAB });
    expect(flightEnds(entry({ from: agent("be"), to: [agent("fe"), COORD] }))).toEqual({ from: "be", to: "fe" });
  });

  it("用户、外部来源参与的不飞；自己发给自己不飞；没有接收者不飞", () => {
    expect(flightEnds(entry({ from: USER }))).toBeNull();
    expect(flightEnds(entry({ to: [USER] }))).toBeNull();
    expect(flightEnds(entry({ from: { kind: "external", source: "feishu" } }))).toBeNull();
    expect(flightEnds(entry({ from: agent("fe"), to: [agent("fe")] }))).toBeNull();
    expect(flightEnds(entry({ to: [] }))).toBeNull();
  });

  it("外部事件、回复这类流水不飞", () => {
    expect(flightEnds(entry({ kind: "external", from: COORD, to: [agent("fe")] }))).toBeNull();
    expect(flightEnds(entry({ kind: "reply", from: COORD, to: [agent("fe")] }))).toBeNull();
  });

  it("新成员被拉进来：协调 Agent → 成员", () => {
    expect(joinFlightEnds("fe")).toEqual({ from: COORD_TAB, to: "fe" });
  });
});

describe("prefersReducedMotion", () => {
  it("读 prefers-reduced-motion；没有 matchMedia 当作不减少", () => {
    stubMotion(true);
    expect(prefersReducedMotion()).toBe(true);
    stubMotion(false);
    expect(prefersReducedMotion()).toBe(false);
    (window as unknown as { matchMedia?: unknown }).matchMedia = undefined;
    expect(prefersReducedMotion()).toBe(false);
  });
});

describe("playStarFlight", () => {
  it("两个标签都在：放一颗星点、用 WAAPI 飞，飞完后移除星点并让目标标签 bump，600ms 后去掉 bump", () => {
    addTab(COORD_TAB, 0);
    const target = addTab("fe", 200);
    const before = startedFlights();
    playStarFlight(COORD_TAB, "fe");
    expect(startedFlights()).toBe(before + 1);
    const star = document.querySelector<HTMLElement>(".space-star");
    expect(star).not.toBeNull();
    expect(star?.getAttribute("aria-hidden")).toBe("true");
    // 起点 = 协调标签中心，位移 = 两个中心之差
    expect(star?.style.left).toBe("40px");
    const keyframes = animate.mock.calls[0]?.[0] as Keyframe[];
    expect(keyframes.at(-1)?.transform).toBe("translate(200px,0px) scale(0.7)");
    animations[0]?.onfinish?.();
    expect(document.querySelector(".space-star")).toBeNull();
    expect(target.classList.contains("space-tab-bump")).toBe(true);
    vi.advanceTimersByTime(599);
    expect(target.classList.contains("space-tab-bump")).toBe(true);
    vi.advanceTimersByTime(1);
    expect(target.classList.contains("space-tab-bump")).toBe(false);
  });

  it("动画被取消：只移除星点，不 bump", () => {
    addTab(COORD_TAB, 0);
    const target = addTab("fe", 200);
    playStarFlight(COORD_TAB, "fe");
    animations[0]?.oncancel?.();
    expect(document.querySelector(".space-star")).toBeNull();
    expect(target.classList.contains("space-tab-bump")).toBe(false);
  });

  it("没有 WAAPI（animate 不是函数）：直接 bump", () => {
    delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate;
    addTab(COORD_TAB, 0);
    const target = addTab("fe", 200);
    playStarFlight(COORD_TAB, "fe");
    expect(document.querySelector(".space-star")).toBeNull();
    expect(target.classList.contains("space-tab-bump")).toBe(true);
  });

  it("prefers-reduced-motion：不飞、不 bump", () => {
    stubMotion(true);
    addTab(COORD_TAB, 0);
    const target = addTab("fe", 200);
    const before = startedFlights();
    playStarFlight(COORD_TAB, "fe");
    expect(startedFlights()).toBe(before);
    expect(animate).not.toHaveBeenCalled();
    expect(document.querySelector(".space-star")).toBeNull();
    expect(target.classList.contains("space-tab-bump")).toBe(false);
  });

  it("目标或起点标签不存在（已被关、不在顶部）：不飞", () => {
    addTab(COORD_TAB, 0);
    const before = startedFlights();
    playStarFlight(COORD_TAB, "gone");
    playStarFlight("gone", COORD_TAB);
    expect(startedFlights()).toBe(before);
    expect(document.querySelector(".space-star")).toBeNull();
  });

  it("标签宽度为 0（被隐藏）不飞；同一个标签不飞", () => {
    addTab(COORD_TAB, 0);
    addTab("fe", 200, 0);
    const before = startedFlights();
    playStarFlight(COORD_TAB, "fe");
    playStarFlight(COORD_TAB, COORD_TAB);
    expect(startedFlights()).toBe(before);
  });

  it("标签 id 里有引号或反斜杠也能查到", () => {
    addTab(COORD_TAB, 0);
    const odd = addTab('a"b\\c', 100);
    const before = startedFlights();
    playStarFlight(COORD_TAB, 'a"b\\c');
    expect(startedFlights()).toBe(before + 1);
    animations[0]?.onfinish?.();
    expect(odd.classList.contains("space-tab-bump")).toBe(true);
  });
});
