// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStickToBottom } from "../components/conversation/use-stick-to-bottom";

/** jsdom 没有布局：手动给滚动容器一组尺寸。 */
function scroller(scrollHeight: number, clientHeight: number, scrollTop: number): HTMLDivElement {
  const el = document.createElement("div");
  let height = scrollHeight;
  Object.defineProperty(el, "scrollHeight", { get: () => height, configurable: true });
  Object.defineProperty(el, "clientHeight", { value: clientHeight, configurable: true });
  el.scrollTop = scrollTop;
  (el as HTMLDivElement & { grow: (by: number) => void }).grow = (by: number) => { height += by; };
  return el;
}

describe("useStickToBottom 的 release()", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  type Grow = HTMLDivElement & { grow: (by: number) => void };
  function setup() {
    const hook = renderHook(({ key }) => useStickToBottom(key), { initialProps: { key: 0 } });
    const el = scroller(2000, 500, 1500) as Grow;
    hook.result.current.scrollRef.current = el;
    act(() => hook.result.current.onScroll());
    return { hook, el };
  }

  it("不暂停时：内容变高会贴回底部（对照）", () => {
    const { hook, el } = setup();
    el.grow(70);
    hook.rerender({ key: 1 });
    expect(el.scrollTop).toBe(2070);
  });

  it("暂停后：平滑滚动刚起步还在底部附近，内容变高也不贴回底部", () => {
    const { hook, el } = setup();
    act(() => hook.result.current.release());
    el.scrollTop = 1460; // 仍在 80px 内
    act(() => hook.result.current.onScroll());
    el.grow(70); // 目标行展开
    hook.rerender({ key: 1 });
    expect(el.scrollTop).toBe(1460);
  });

  it("离开底部后暂停结束；用户滚回底部又恢复贴底", () => {
    const { hook, el } = setup();
    act(() => hook.result.current.release());
    el.scrollTop = 600;
    act(() => hook.result.current.onScroll());
    expect(hook.result.current.awayFromBottom).toBe(true);
    el.scrollTop = 1500;
    act(() => hook.result.current.onScroll());
    el.grow(70);
    hook.rerender({ key: 1 });
    expect(el.scrollTop).toBe(2070);
  });

  it("不用滚（目标就在底部）时，1 秒后恢复贴底", () => {
    const { hook, el } = setup();
    act(() => hook.result.current.release());
    act(() => { vi.advanceTimersByTime(1000); });
    el.grow(70);
    hook.rerender({ key: 1 });
    expect(el.scrollTop).toBe(2070);
  });

  it("scrollToBottom 取消暂停", () => {
    const { hook, el } = setup();
    act(() => hook.result.current.release());
    act(() => hook.result.current.scrollToBottom());
    expect(el.scrollTop).toBe(2000);
    el.grow(70);
    hook.rerender({ key: 1 });
    expect(el.scrollTop).toBe(2070);
  });
});
