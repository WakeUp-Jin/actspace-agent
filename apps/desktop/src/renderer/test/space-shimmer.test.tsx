import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SpaceShimmerPaused, ToolLogShimmer, ToolShimmerMode } from "../components/messages/ToolLogShimmer";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function step(mode: "continuous" | "default" | "off" = "continuous", text = "正在运行 pnpm test") {
  return (
    <ToolShimmerMode.Provider value={mode}>
      <span className="tool-log-text-running">{text}<ToolLogShimmer text={text} /></span>
    </ToolShimmerMode.Provider>
  );
}

it("Space 扫光两层每两秒同步走 48 步", () => {
  const css = readFileSync(join(__dirname, "..", "styles", "base.css"), "utf8");
  expect(css).toMatch(/\.tool-log-shimmer-continuous\s*\{[^}]*animation:\s*continuous-shimmer-window 2s steps\(48\) infinite/);
  expect(css).toMatch(/\.tool-log-shimmer-continuous::after\s*\{[^}]*animation:\s*continuous-shimmer-text 2s steps\(48\) infinite/);
});

it("工作台面板遮住 Space 时只留底字，关闭面板后恢复扫光", () => {
  const view = (covered: boolean) => <SpaceShimmerPaused.Provider value={covered}>{step()}</SpaceShimmerPaused.Provider>;
  const { container, rerender } = render(view(false));
  const label = container.firstElementChild;
  expect(container.querySelector(".tool-log-shimmer-continuous")).toBeVisible();
  rerender(view(true));
  expect(container.querySelector(".tool-log-shimmer-continuous")).toBeNull();
  expect(label).toHaveTextContent("正在运行 pnpm test");
  rerender(view(false));
  expect(container.firstElementChild).toBe(label);
  expect(container.querySelector(".tool-log-shimmer-continuous")).toBeVisible();
});

it("只观察 Space 当前步骤的静态文字框，离屏或窗口隐藏时撤掉扫光，恢复时同步两层", () => {
  const observe = vi.fn();
  const disconnect = vi.fn();
  type Entry = Pick<IntersectionObserverEntry, "isIntersecting" | "intersectionRatio">;
  let notify: (entries: Entry[]) => void;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: typeof notify) { notify = callback; }
    observe = observe;
    disconnect = disconnect;
  });
  const intersect = (ratio: number) => ({ isIntersecting: true, intersectionRatio: ratio });
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const setHidden = (value: boolean) => {
    hidden.mockReturnValue(value);
    fireEvent(document, new Event("visibilitychange"));
  };
  const { container, rerender } = render(step());
  const layer = container.querySelector<HTMLSpanElement>(".tool-log-shimmer-continuous")!;
  const animations = [{ startTime: 123 }, { startTime: 123 }];
  const getAnimations = vi.fn(() => animations);
  Object.defineProperty(layer, "getAnimations", { value: getAnimations });
  expect(observe).toHaveBeenCalledWith(layer.parentElement);
  expect(layer.hidden).toBe(true);
  notify!([intersect(0.5)]);
  expect(layer.hidden).toBe(false);
  expect(getAnimations).toHaveBeenCalledWith({ subtree: true });
  expect(animations.map((animation) => animation.startTime)).toEqual([0, 0]);
  rerender(step("continuous", "正在运行 pnpm build"));
  expect(observe).toHaveBeenCalledTimes(1);
  expect(layer.dataset.shimmerText).toBe("正在运行 pnpm build");
  notify!([intersect(1), intersect(0)]);
  expect(layer.hidden).toBe(true);
  expect(container.textContent).toBe("正在运行 pnpm build");
  setHidden(true);
  setHidden(false);
  expect(layer.hidden).toBe(true);
  setHidden(true);
  notify!([intersect(1)]);
  expect(layer.hidden).toBe(true);
  expect(getAnimations).toHaveBeenCalledTimes(1);
  setHidden(false);
  expect(layer.hidden).toBe(false);
  expect(getAnimations).toHaveBeenCalledTimes(2);
  setHidden(true);
  expect(layer.hidden).toBe(true);
  rerender(step("off"));
  expect(disconnect).toHaveBeenCalledTimes(1);
  expect(container.querySelector(".tool-log-shimmer")).toBeNull();
  setHidden(false);
  expect(getAnimations).toHaveBeenCalledTimes(2);
  rerender(step("default"));
  expect(container.querySelector(".tool-log-shimmer")).not.toHaveAttribute("hidden");
  expect(observe).toHaveBeenCalledTimes(1);
});
