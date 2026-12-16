import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RightPanelTabStrip } from "../components/right-panel/RightPanelTabStrip";
import { TooltipProvider } from "../components/ui/Tooltip";

afterEach(() => { vi.unstubAllGlobals(); });

it("reveals the whole active tab after an async title or the overflow control resizes the strip", () => {
  const measures = new Map<Element, () => void>();
  vi.stubGlobal("ResizeObserver", class {
    constructor(readonly measure: () => void) {}
    observe(node: Element) { measures.set(node, this.measure); }
    unobserve(node: Element) { measures.delete(node); }
    disconnect() { for (const [node, fn] of measures) if (fn === this.measure) measures.delete(node); }
  });
  const items = [
    { id: "context", label: "上下文", title: "上下文" },
    { id: "side", label: "侧边样例", title: "侧边样例", closeVerb: "收起" },
  ];
  const view = render(
    <TooltipProvider>
      <RightPanelTabStrip items={items} label="右侧面板" activeId="side" emptyTitle="" onClose={vi.fn()} onSelect={vi.fn()} />
    </TooltipProvider>,
  );
  const active = screen.getByRole("tab", { name: "侧边样例" }).closest<HTMLElement>("[data-tab-id]")!;
  expect(active).toContainElement(screen.getByRole("button", { name: "收起 侧边样例" }));
  const scroller = active.parentElement!;
  let width = 300;
  Object.defineProperties(scroller, { clientWidth: { get: () => width }, scrollWidth: { value: 350 } });
  const reveal = vi.fn();
  active.scrollIntoView = reveal;
  act(() => measures.get(active)!());
  const overflow = screen.getByRole("button", { name: "所有标签页" });
  Object.defineProperty(overflow.parentElement!, "offsetWidth", { value: 26 });
  expect(reveal).toHaveBeenCalledWith({ inline: "nearest", block: "nearest" });
  reveal.mockClear();
  width = 274;
  act(() => measures.get(scroller)!());
  expect(reveal).toHaveBeenCalledOnce();
  width = 325;
  act(() => measures.get(scroller)!());
  expect(screen.queryByRole("button", { name: "所有标签页" })).toBeNull();
  const replaced = [{ id: "files", label: "文件", title: "文件" }, items[1]!];
  view.rerender(
    <TooltipProvider>
      <RightPanelTabStrip items={replaced} label="右侧面板" activeId="side" emptyTitle="" onClose={vi.fn()} onSelect={vi.fn()} />
    </TooltipProvider>,
  );
  const newTab = screen.getByRole("tab", { name: "文件" }).closest("[data-tab-id]")!;
  expect(measures.has(newTab)).toBe(true);
  view.unmount();
  expect(measures.has(active)).toBe(false);
});
