import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { RightPanelTabStrip } from "../components/right-panel/RightPanelTabStrip";

function setup({ width = 320, sortable = true } = {}) {
  const select = vi.fn();
  const reorder = vi.fn();
  const keep = vi.fn();
  function Strip() {
    const [ids, setIds] = useState(["成员", "看板", "库"]);
    const [temporary, setTemporary] = useState(true);
    return <RightPanelTabStrip
      label="右侧面板" emptyTitle="面板" activeId="成员"
      items={[
        ...ids.map((id) => ({ id, title: id, label: id, reorderable: true })),
        { id: "图片", title: "图片", label: "图片", onKeep: temporary ? () => { keep(); setTemporary(false); } : undefined },
        { id: "上下文", title: "上下文", label: "上下文" },
      ]}
      onSelect={select} onClose={vi.fn()}
      onReorder={sortable ? (from, to) => {
        reorder(from, to);
        const next = [...ids];
        next.splice(ids.indexOf(to), 0, ...next.splice(ids.indexOf(from), 1));
        setIds(next);
      } : undefined}
    />;
  }
  const user = userEvent.setup();
  const { unmount } = render(<Strip />);
  const tab = (name: string) => screen.getByRole("tab", { name });
  const group = (name: string) => tab(name).closest<HTMLElement>("[data-tab-id]")!;
  const row = group("成员").parentElement!;
  Object.defineProperties(row, { clientWidth: { value: width }, scrollWidth: { value: 300 } });
  row.getBoundingClientRect = () => new DOMRect(0, 0, width, 30);
  for (const [index, el] of Array.from(row.children).entries()) {
    el.getBoundingClientRect = () => new DOMRect(index * 60 - row.scrollLeft, 0, 56, 30);
  }
  const order = () => screen.getAllByRole("tab").map((el) => el.textContent);
  const pointer = (x: number) => ({ pointerId: 1, button: 0, clientX: x, clientY: 12, isPrimary: true });
  return { user, select, keep, reorder, tab, group, row, order, pointer, unmount };
}

it("拖动时只让位，松开后移到目标位置，不选中拖动项或改变临时标签位置", () => {
  const { select, reorder, tab, group, order, pointer } = setup();
  const first = tab("成员");
  fireEvent.pointerDown(first, pointer(20));
  fireEvent.pointerMove(first, pointer(151));
  expect(group("看板").style.translate).toMatch(/^-/);
  expect(group("库").style.translate).toMatch(/^-/);
  expect(group("图片").style.translate).toBe("");
  expect(reorder).not.toHaveBeenCalled();
  fireEvent.pointerUp(first, pointer(151));
  fireEvent.click(first, { detail: 1 });
  expect(reorder).toHaveBeenCalledExactlyOnceWith("成员", "库");
  expect(order()).toEqual(["看板", "库", "成员", "图片", "上下文"]);
  expect(group("库").style.translate).toBe("");
  expect(select).not.toHaveBeenCalled();
});

it.each(["Escape", "pointercancel", "blur"])("拖动时 %s 恢复位置，下一次单击仍切换标签", (reason) => {
  const { select, reorder, tab, group, pointer } = setup();
  const source = tab("看板");
  fireEvent.pointerDown(source, pointer(80));
  fireEvent.pointerMove(source, pointer(10));
  expect(group("成员").style.translate).toMatch(/^\d/);
  if (reason === "Escape") expect(fireEvent.keyDown(source, { key: "Escape" })).toBe(false);
  if (reason === "pointercancel") fireEvent.pointerCancel(source, pointer(10));
  if (reason === "blur") fireEvent.blur(window);
  fireEvent.pointerUp(source, pointer(10));
  expect(reorder).not.toHaveBeenCalled();
  expect(group("成员").style.translate).toBe("");
  fireEvent.pointerDown(source, pointer(80));
  fireEvent.pointerMove(source, pointer(82));
  fireEvent.pointerUp(source, pointer(82));
  fireEvent.click(source, { detail: 1 });
  expect(select).toHaveBeenCalledExactlyOnceWith("看板");
});

it("在窄标签条边缘停留也能继续向后排，松手后停止滚动", async () => {
  const { reorder, row, tab, pointer } = setup({ width: 90 });
  const source = tab("成员");
  fireEvent.pointerDown(source, pointer(20));
  fireEvent.pointerMove(source, pointer(89));
  await waitFor(() => expect(row.scrollLeft).toBeGreaterThan(60));
  fireEvent.pointerUp(source, pointer(89));
  expect(reorder).toHaveBeenCalledExactlyOnceWith("成员", "库");
  const offset = row.scrollLeft;
  await new Promise((resolve) => requestAnimationFrame(resolve));
  expect(row.scrollLeft).toBe(offset);
});

it("拖动中切换空间或成员会停止滚动并移除窗口监听", () => {
  const { reorder, row, tab, pointer, unmount } = setup({ width: 90 });
  const source = tab("成员");
  fireEvent.pointerDown(source, pointer(20));
  fireEvent.pointerMove(source, pointer(89));
  expect(row.scrollLeft).toBeGreaterThan(0);
  unmount();
  expect(row.scrollLeft).toBe(0);
  fireEvent.pointerUp(window, pointer(89));
  expect(reorder).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(window, { key: "Escape" })).toBe(true);
});

it("Alt 加方向键只移动常用项，焦点留下，不循环，不响应输入法", async () => {
  const { user, select, reorder, tab, order } = setup();
  act(() => tab("成员").focus());
  await user.keyboard("{Alt>}{ArrowLeft}{ArrowRight}{/Alt}");
  expect(reorder).toHaveBeenCalledExactlyOnceWith("成员", "看板");
  expect(tab("成员")).toHaveFocus();
  expect(order()).toEqual(["看板", "成员", "库", "图片", "上下文"]);
  fireEvent.keyDown(tab("库"), { key: "ArrowRight", altKey: true });
  fireEvent.keyDown(tab("图片"), { key: "ArrowLeft", altKey: true });
  fireEvent.keyDown(tab("成员"), { key: "ArrowRight", altKey: true, isComposing: true });
  expect(reorder).toHaveBeenCalledTimes(1);
  expect(select).not.toHaveBeenCalled();
});

it("临时项和关闭按钮不开始拖动，未提供排序回调时也不接管手势", () => {
  const { reorder, tab, pointer, unmount } = setup();
  for (const source of [tab("图片"), screen.getByRole("button", { name: "关闭 看板" })]) {
    fireEvent.pointerDown(source, pointer(120));
    fireEvent.pointerMove(source, pointer(10));
    fireEvent.pointerUp(source, pointer(10));
  }
  expect(reorder).not.toHaveBeenCalled();
  unmount();
  const ordinary = setup({ sortable: false });
  const source = ordinary.tab("成员");
  fireEvent.pointerDown(source, pointer(20));
  fireEvent.pointerMove(source, pointer(90));
  expect(ordinary.group("看板").style.translate).toBe("");
  fireEvent.pointerUp(source, pointer(90));
  expect(ordinary.reorder).not.toHaveBeenCalled();
});

it("临时项可双击保留，随后不再显示临时样式和菜单", async () => {
  const { user, tab, keep } = setup();
  expect(tab("图片")).toHaveClass("italic");
  await user.dblClick(tab("图片"));
  expect(keep).toHaveBeenCalledTimes(1);
  expect(tab("图片")).not.toHaveClass("italic");
  fireEvent.contextMenu(tab("图片"));
  expect(screen.queryByRole("menu")).toBeNull();
});

it("右键临时项可以直接保留，无需切换到该标签", async () => {
  const { user, tab, keep, select } = setup();
  fireEvent.contextMenu(tab("图片"));
  await user.click(screen.getByRole("menuitem", { name: "保留在标签栏" }));
  expect(keep).toHaveBeenCalledTimes(1);
  expect(select).not.toHaveBeenCalled();
});

it("Shift+F10 打开保留菜单，Esc 取消或回车保留后焦点回到标签", async () => {
  const { user, tab, keep } = setup();
  act(() => tab("图片").focus());
  await user.keyboard("{Shift>}{F10}{/Shift}");
  expect(screen.getByRole("menuitem", { name: "保留在标签栏" })).toHaveFocus();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(tab("图片")).toHaveFocus());
  expect(keep).not.toHaveBeenCalled();
  await user.keyboard("{Shift>}{F10}{/Shift}{Enter}");
  expect(keep).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("menu")).toBeNull();
  await waitFor(() => expect(tab("图片")).toHaveFocus());
});
