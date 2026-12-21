import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ANNOUNCEMENT_LIFETIME_MS, LiveAnnouncerProvider, useAnnounce, type Announce } from "../components/ui/LiveAnnouncer";

/** 全应用共用的读屏播报区：一直在页面上、看不见，内容一换读屏软件就念一遍。 */

let announce: Announce = () => {};
function Grab() {
  announce = useAnnounce();
  return null;
}

function region(): HTMLElement {
  return screen.getByRole("status");
}

afterEach(() => {
  vi.useRealTimers();
});

it("speaks through one polite region that is mounted before anything is said", () => {
  render(<LiveAnnouncerProvider><Grab /></LiveAnnouncerProvider>);
  // 读屏软件只念「已经在页面上的播报区」里后来换掉的内容：区域要先在，而且是空的。
  expect(region()).toBeEmptyDOMElement();
  expect(region()).toHaveAttribute("aria-live", "polite");
  expect(region()).toHaveAttribute("aria-atomic", "true");
  expect(region()).toHaveClass("sr-only");

  act(() => announce("  已停止  "));
  expect(region().textContent).toBe("已停止");
  act(() => announce("回复完成：改好了。"));
  expect(region().textContent).toBe("回复完成：改好了。");
});

it("swaps the node when the same sentence is announced twice in a row", () => {
  render(<LiveAnnouncerProvider><Grab /></LiveAnnouncerProvider>);
  act(() => announce("已停止"));
  const first = region().firstElementChild;
  act(() => announce("已停止"));
  // 文字没变，节点换了：读屏软件按节点变化决定念不念。
  expect(region().firstElementChild).not.toBe(first);
  expect(region().textContent).toBe("已停止");
});

it("keeps what was said when asked to announce nothing", () => {
  render(<LiveAnnouncerProvider><Grab /></LiveAnnouncerProvider>);
  act(() => announce("已停止"));
  const said = region().firstElementChild;
  act(() => announce("   "));
  expect(region().firstElementChild).toBe(said);
});

it("clears what was said after a while, counting from the latest sentence", () => {
  vi.useFakeTimers();
  render(<LiveAnnouncerProvider><Grab /></LiveAnnouncerProvider>);
  act(() => announce("回复完成：改好了。"));
  act(() => { vi.advanceTimersByTime(ANNOUNCEMENT_LIFETIME_MS - 1_000); });
  expect(region().textContent).toBe("回复完成：改好了。");

  // 新的一句重新计时：上一句的计时器到点时不能把它清掉。
  act(() => announce("等待确认：删除 src/old.ts"));
  act(() => { vi.advanceTimersByTime(1_000); });
  expect(region().textContent).toBe("等待确认：删除 src/old.ts");

  // 留着的话，读屏软件一路读到页面末尾会把它再念一遍。
  act(() => { vi.advanceTimersByTime(ANNOUNCEMENT_LIFETIME_MS - 1_000); });
  expect(region()).toBeEmptyDOMElement();

  // 清掉之后照常能念，同一句也行。
  act(() => announce("等待确认：删除 src/old.ts"));
  expect(region().textContent).toBe("等待确认：删除 src/old.ts");
});

it("does nothing outside a provider", () => {
  render(<Grab />);
  expect(() => announce("已停止")).not.toThrow();
  expect(screen.queryByRole("status")).toBeNull();
});
