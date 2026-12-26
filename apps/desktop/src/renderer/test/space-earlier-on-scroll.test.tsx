import { act, renderHook } from "@testing-library/react";
import type { WheelEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useEarlierOnScroll } from "../components/space/session/use-earlier-on-scroll";

// 往上滚接上更早的内容之后，视图留在原处。jsdom 不排版，位置用替身给。

/** 一个滚动容器（视口高 600）和它里面的几块内容；`tops` 是每一块顶边离视口顶的距离，`height` 是内容总高。 */
function page(tops: number[], height = 2000) {
  const scroller = document.createElement("div");
  const stream = document.createElement("div");
  scroller.append(stream);
  document.body.append(scroller);
  scroller.getBoundingClientRect = () => ({ top: 0, bottom: 600 }) as DOMRect;
  const size = { height };
  stream.getBoundingClientRect = () => ({ top: -scroller.scrollTop, bottom: size.height - scroller.scrollTop }) as DOMRect;
  const place = (node: Element, top: number) => { node.getBoundingClientRect = () => ({ top, bottom: top + 100 }) as DOMRect; };
  const blocks = tops.map((top) => { const node = document.createElement("p"); place(node, top); stream.append(node); return node; });
  /** 前面多出 `by` 高的内容：原来的几块都往下移。 */
  const grow = (by: number) => {
    size.height += by;
    blocks.forEach((node) => { place(node, node.getBoundingClientRect().top + by); });
  };
  return { scroller, stream, blocks, place, grow, size };
}

function open(dom: ReturnType<typeof page>, showEarlier: () => boolean, readPage: () => Promise<boolean> = async () => true) {
  return renderHook(({ shown, from }) => useEarlierOnScroll({
    scrollRef: { current: dom.scroller }, streamRef: { current: dom.stream }, shown, from, showEarlier, hasEarlier: true, readPage, onScroll: () => undefined,
  }), { initialProps: { shown: 40, from: 30 } });
}
const wheelUp = { deltaY: -120 } as WheelEvent<HTMLElement>;

afterEach(() => { document.body.replaceChildren(); });

describe("useEarlierOnScroll", () => {
  it("keeps what is on screen where it was after earlier content is mounted above it", () => {
    const dom = page([-40, 60, 160]);
    dom.scroller.scrollTop = 0;
    const hook = open(dom, () => true);
    act(() => { hook.result.current.onWheel(wheelUp); });
    dom.grow(700);
    hook.rerender({ shown: 40, from: 22 });
    expect(dom.scroller.scrollTop).toBe(700);
  });

  it("writes nothing when the browser has already kept the position", () => {
    const dom = page([20, 120]);
    dom.scroller.scrollTop = 0;
    const hook = open(dom, () => true);
    act(() => { hook.result.current.onWheel(wheelUp); });
    const write = vi.spyOn(dom.scroller, "scrollTop", "set");
    hook.rerender({ shown: 40, from: 22 });
    expect(write).not.toHaveBeenCalled();
  });

  it("follows the position the user scrolled to while the content was on its way", () => {
    const dom = page([20, 120]);
    dom.scroller.scrollTop = 300;
    const hook = open(dom, () => true);
    act(() => { hook.result.current.onScroll(); });
    dom.scroller.scrollTop = 100;
    act(() => { hook.result.current.onScroll(); });
    // 还没挂上，用户又往上滚了 50：两块都往下移了 50。
    dom.blocks.forEach((node) => { dom.place(node, node.getBoundingClientRect().top + 50); });
    dom.scroller.scrollTop = 50;
    act(() => { hook.result.current.onScroll(); });
    dom.grow(400);
    hook.rerender({ shown: 40, from: 22 });
    expect(dom.scroller.scrollTop).toBe(450);
  });

  it("keeps the position while pages are being read, even when a page only makes the first mounted block taller", async () => {
    const dom = page([20, 120]);
    let finish: (ok: boolean) => void = () => undefined;
    const read = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    const hook = open(dom, () => false, read);
    act(() => { hook.result.current.onWheel(wheelUp); });
    expect(hook.result.current.loading).toBe(true);
    // 读回的一页并进了第一块：它高了 80，下面一块被推下去；流的块数和挂载起点都没变。
    dom.size.height += 80;
    dom.place(dom.blocks[1] as Element, 200);
    hook.rerender({ shown: 40, from: 30 });
    expect(dom.scroller.scrollTop).toBe(80);
    await act(async () => { finish(false); });
  });

  it("keeps the position when the page rebuilt the block it was tracking", () => {
    const dom = page([20, 120], 2000);
    dom.scroller.scrollTop = 0;
    const hook = open(dom, () => false, () => new Promise<boolean>(() => undefined));
    act(() => { hook.result.current.onWheel(wheelUp); });
    // 最前面那一轮补齐后整轮重建：原来的两块都换成了新节点，前面还少了一行 28 高的。
    dom.stream.replaceChildren();
    const rebuilt = document.createElement("p");
    dom.place(rebuilt, 92);
    dom.stream.append(rebuilt);
    dom.size.height = 2300;
    hook.rerender({ shown: 41, from: 30 });
    // 消息流的底边留在原处：原来在 2000，内容高了 300，滚动位置也加 300。
    expect(dom.scroller.scrollTop).toBe(300);
  });

  it("makes up, once there is content above, for what it could not scroll at the very top", async () => {
    const dom = page([20, 120]);
    dom.scroller.scrollTop = 0;
    let finish: (ok: boolean) => void = () => undefined;
    let mounted = false;
    // 挂上的那一下前面多出 500 高的内容。
    const showEarlier = () => { if (mounted) dom.grow(500); return mounted; };
    const hook = open(dom, showEarlier, () => new Promise<boolean>((resolve) => { finish = resolve; }));
    act(() => { hook.result.current.onWheel(wheelUp); });
    // 读回的一页让最前面少了一行：下面的内容上移 28。已经在最顶上，这一下补不了。
    dom.grow(-28);
    hook.rerender({ shown: 39, from: 29 });
    expect(dom.scroller.scrollTop).toBe(0);
    // 读完挂上：连同欠着的 28 一起补上，屏幕上的内容回到最初的位置。
    mounted = true;
    await act(async () => { finish(true); });
    expect(dom.scroller.scrollTop).toBe(472);
    expect(hook.result.current.loading).toBe(false);
  });

  it("leaves the position alone when there was nothing to mount", async () => {
    const dom = page([20, 120]);
    const read = vi.fn(async () => false);
    const hook = open(dom, () => false, read);
    await act(async () => { hook.result.current.onWheel(wheelUp); });
    expect(read).toHaveBeenCalledTimes(1);
    dom.grow(500);
    hook.rerender({ shown: 41, from: 30 });
    expect(dom.scroller.scrollTop).toBe(0);
    expect(hook.result.current.failed).toBe(true);
  });
});
