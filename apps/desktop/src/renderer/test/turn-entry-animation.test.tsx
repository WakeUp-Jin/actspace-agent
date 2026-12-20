import { render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MessageBlock } from "@actspace/shared";
import { ENTRY_WINDOW_MS } from "../components/conversation/entry-animation";
import { TurnView } from "../components/conversation/TurnView";
import { RightPanelProvider } from "../components/right-panel/RightPanelContext";

// 每一轮是 content-visibility: auto：视口外的轮被跳过渲染，里面各行的入场动画要等第一次被渲染出来才开始。
// 入场动画只在刚挂载时播（entry-animation.ts），否则往上翻历史、跳到某一轮时，旧消息会当面再淡入一遍。
// jsdom 不跑 CSS 动画；浏览器把一行渲染出来、动画开始时会派发 animationstart，用例里用这个事件代表「这一行开始播了」。

type UserBlock = Extract<MessageBlock, { kind: "user" }>;
const user = (id: string): UserBlock => ({ kind: "user", id, content: "看看这段代码", createdAt: "now" });
const reply = (id: string, content = "## 结论\n\n- 一\n- 二\n\n```ts\nconst a = 1;\n```\n"): MessageBlock => ({ kind: "assistant", id, content, createdAt: "now" });

function Turn({ id, messages = [reply(`${id}-reply`)], isActive = false }: { id: string; messages?: MessageBlock[]; isActive?: boolean }) {
  return <TurnView turn={{ id, user: user(`${id}-user`), messages }} isActive={isActive} sessionId="s" setTurnElement={() => {}} />;
}

const rowsOf = (container: HTMLElement) => Array.from(container.querySelectorAll<HTMLElement>(".message-row"));
const entryOff = (row: HTMLElement) => row.style.getPropertyValue("animation") === "none";
/** 浏览器开始播这一行的入场动画。 */
const startEntry = (row: HTMLElement) => row.dispatchEvent(new Event("animationstart", { bubbles: true }));
/** 画出第一帧（开始计时），过完入场的这段时间，再到下一帧（到点后在帧回调里关）。 */
function passEntryWindow() {
  vi.advanceTimersToNextFrame();
  vi.advanceTimersByTime(ENTRY_WINDOW_MS);
  vi.advanceTimersToNextFrame();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("rows that have not started their entry animation by the end of the entry window never play it", () => {
  const { container } = render(<RightPanelProvider><Turn id="t" /></RightPanelProvider>);
  const rows = rowsOf(container);
  expect(rows).toHaveLength(2);

  // 入场的这段时间里不动：看得见的行要能照常播。
  vi.advanceTimersToNextFrame();
  vi.advanceTimersByTime(ENTRY_WINDOW_MS - 1);
  expect(rows.map(entryOff)).toEqual([false, false]);

  // 到点还没开始播的（所在的轮没被渲染出来），以后被渲染出来时直接显示。
  vi.advanceTimersByTime(1);
  vi.advanceTimersToNextFrame();
  expect(rows.map(entryOff)).toEqual([true, true]);
});

it("rows that started their entry animation are left alone", () => {
  const { container } = render(<RightPanelProvider><Turn id="t" /></RightPanelProvider>);
  const [prompt, answer] = rowsOf(container);

  vi.advanceTimersToNextFrame();
  startEntry(answer!);
  vi.advanceTimersByTime(ENTRY_WINDOW_MS);
  vi.advanceTimersToNextFrame();

  expect(entryOff(answer!)).toBe(false);
  expect(entryOff(prompt!)).toBe(true);
});

it("a row that starts in the frame the window closes in is still left alone", () => {
  const { container } = render(<RightPanelProvider><Turn id="t" /></RightPanelProvider>);
  const [prompt, answer] = rowsOf(container);

  // 主线程卡到时间已经过了才出下一帧：浏览器在这一帧里先派发 animationstart，再跑帧回调。
  vi.advanceTimersToNextFrame();
  vi.advanceTimersByTime(ENTRY_WINDOW_MS);
  expect([prompt!, answer!].map(entryOff)).toEqual([false, false]);
  startEntry(answer!);
  vi.advanceTimersToNextFrame();

  expect(entryOff(answer!)).toBe(false);
  expect(entryOff(prompt!)).toBe(true);
});

it("rows mounted after their turn keep their entry animation", () => {
  const { container, rerender } = render(<RightPanelProvider><Turn id="t" messages={[]} isActive /></RightPanelProvider>);
  passEntryWindow();
  expect(rowsOf(container).map(entryOff)).toEqual([true]);

  // 回复是这一轮挂载之后才来的：不在名单里，等多久都照常入场。
  rerender(<RightPanelProvider><Turn id="t" messages={[reply("late")]} isActive /></RightPanelProvider>);
  passEntryWindow();
  const rows = rowsOf(container);
  expect(rows).toHaveLength(2);
  expect(rows.map(entryOff)).toEqual([true, false]);
});

it("a turn mounted later waits for its own entry window", () => {
  const first = render(<RightPanelProvider><Turn id="a" /></RightPanelProvider>);
  vi.advanceTimersToNextFrame();
  vi.advanceTimersByTime(ENTRY_WINDOW_MS - 50);
  const second = render(<RightPanelProvider><Turn id="b" /></RightPanelProvider>);

  // 第一批到点：后挂载的那一轮还在自己的入场时间里，不能被一起关掉。
  vi.advanceTimersByTime(50);
  vi.advanceTimersToNextFrame();
  expect(rowsOf(first.container).map(entryOff)).toEqual([true, true]);
  expect(rowsOf(second.container).map(entryOff)).toEqual([false, false]);

  passEntryWindow();
  expect(rowsOf(second.container).map(entryOff)).toEqual([true, true]);
});

it("turns mounted in the same frame share one listener and one timer, released when the window ends", () => {
  const added = vi.spyOn(document, "addEventListener");
  const removed = vi.spyOn(document, "removeEventListener");
  const frames = vi.spyOn(globalThis, "requestAnimationFrame");
  const startListeners = (spy: typeof added | typeof removed) => spy.mock.calls.filter(([type]) => type === "animationstart").length;
  const framesBefore = frames.mock.calls.length;

  const TURNS = 40;
  const { container } = render(
    <RightPanelProvider>
      {Array.from({ length: TURNS }, (_, index) => <Turn key={index} id={`turn-${index}`} />)}
    </RightPanelProvider>,
  );
  expect(rowsOf(container)).toHaveLength(TURNS * 2);
  // 不随轮数增长：40 轮只登记一个监听、排一次帧回调。
  expect(startListeners(added)).toBe(1);
  expect(frames.mock.calls.length - framesBefore).toBe(1);

  passEntryWindow();
  expect(startListeners(removed)).toBe(1);
  expect(rowsOf(container).every(entryOff)).toBe(true);
});

it("mounting a finished turn reads no layout", () => {
  // 挂载时读布局会把被跳过渲染的那一轮强制排版一遍，还会把里面的入场动画提前建出来。
  const reads: string[] = [];
  const restore: Array<() => void> = [];
  const LAYOUT_GETTERS = ["scrollHeight", "scrollWidth", "scrollTop", "scrollLeft", "clientHeight", "clientWidth", "offsetHeight", "offsetWidth", "offsetTop", "offsetLeft", "offsetParent"];
  for (const prototype of [Element.prototype, HTMLElement.prototype]) {
    for (const name of LAYOUT_GETTERS) {
      const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
      const read = descriptor?.get;
      if (!descriptor || !read) continue;
      Object.defineProperty(prototype, name, { ...descriptor, get() { reads.push(name); return read.call(this); } });
      restore.push(() => Object.defineProperty(prototype, name, descriptor));
    }
  }
  const rect = vi.spyOn(Element.prototype, "getBoundingClientRect");
  const rects = vi.spyOn(Element.prototype, "getClientRects");
  const computed = vi.spyOn(window, "getComputedStyle");

  try {
    render(<RightPanelProvider><Turn id="t" /></RightPanelProvider>);
    passEntryWindow();
  } finally {
    for (const undo of restore) undo();
  }

  // 替身确实装上了：否则下面几条恒成立。
  expect(restore.length).toBeGreaterThanOrEqual(LAYOUT_GETTERS.length);
  expect(reads).toEqual([]);
  expect(rect).not.toHaveBeenCalled();
  expect(rects).not.toHaveBeenCalled();
  expect(computed).not.toHaveBeenCalled();
});
