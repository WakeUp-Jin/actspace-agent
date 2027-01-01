import { useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { RightPanelTabStrip } from "../components/right-panel/RightPanelTabStrip";

function renderStrip() {
  const user = userEvent.setup();
  const select = vi.fn();
  const close = vi.fn();
  function Strip() {
    const [ids, setIds] = useState(["成员", "看板", "上下文"]);
    const [active, setActive] = useState("成员");
    return (
      <RightPanelTabStrip
        label="右侧面板" emptyTitle="面板" activeId={active}
        items={ids.map((id) => ({ id, title: id, label: id }))}
        onSelect={(id) => { select(id); setActive(id); }}
        onClose={(id) => {
          close(id);
          const remaining = ids.filter((item) => item !== id);
          setIds(remaining);
          if (active === id) setActive(remaining[0]);
        }}
      />
    );
  }
  render(<Strip />);
  const tab = (name: string) => screen.getByRole("tab", { name });

  async function overflow(fitCount = 1) {
    const scroller = tab("看板").closest("[data-tab-id]")!.parentElement!;
    Object.defineProperties(scroller, {
      clientWidth: { value: fitCount * 100 },
      scrollWidth: { get: () => scroller.childElementCount * 100 },
    });
    await user.click(tab("看板"));
    select.mockClear();
    const trigger = screen.getByRole("button", { name: "所有标签页" });
    act(() => trigger.focus());
    await user.keyboard("{Enter}");
    return trigger;
  }
  return { user, select, close, tab, overflow };
}

it("标签列表只包含切换项，关闭按钮和所有标签页独立可达", async () => {
  const { user, overflow } = renderStrip();
  const trigger = await overflow();
  const list = screen.getByRole("tablist", { name: "右侧面板" });
  const ownedTabs = () => list.getAttribute("aria-owns")?.split(" ").map((id) => document.getElementById(id));
  expect(ownedTabs()).toEqual(screen.getAllByRole("tab"));
  expect(list).not.toContainElement(trigger);
  expect(within(list).queryByRole("button")).toBeNull();
  await user.click(screen.getByRole("menuitem", { name: "关闭 成员" }));
  expect(ownedTabs()).toEqual(screen.getAllByRole("tab"));
  expect(screen.getByRole("menuitemradio", { name: "看板" })).toHaveFocus();
});

it("用左右方向键循环切换并聚焦标签，Home、End 到首尾", async () => {
  const { user, tab } = renderStrip();
  await user.click(tab("看板"));
  for (const [key, name] of [
    ["ArrowRight", "上下文"], ["ArrowRight", "成员"], ["ArrowLeft", "上下文"], ["Home", "成员"], ["End", "上下文"],
  ]) {
    await user.keyboard(`{${key}}`);
    expect(tab(name)).toHaveFocus();
    expect(tab(name)).toHaveAttribute("aria-selected", "true");
  }
  fireEvent.keyDown(tab("上下文"), { key: "Home", isComposing: true });
  expect(tab("上下文")).toHaveFocus();
  await user.tab();
  expect(screen.getByRole("button", { name: "关闭 上下文" })).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(tab("成员")).toHaveFocus();
});

it("所有标签页打开时聚焦第一项，上下方向键和首尾键只移动焦点，按空格才切换", async () => {
  const { user, overflow, select, tab } = renderStrip();
  const trigger = await overflow();
  const choices = screen.getAllByRole("menuitemradio");
  expect(choices[0]).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  expect(choices[1]).toHaveFocus();
  await user.keyboard("{End}");
  expect(choices[2]).toHaveFocus();
  await user.keyboard("{Home}");
  expect(choices[0]).toHaveFocus();
  await user.keyboard("{ArrowUp}");
  expect(choices[2]).toHaveFocus();
  expect(select).not.toHaveBeenCalled();
  await user.keyboard(" ");
  expect(tab("上下文")).toHaveAttribute("aria-selected", "true");
  expect(screen.queryByRole("menu")).toBeNull();
  await waitFor(() => expect(trigger).toHaveFocus());
});

it.each(["{Enter}", " "])("在所有标签页按 %s 关闭单项，不切到它，焦点移到旁边", async (key) => {
  const { user, overflow, select, close, tab } = renderStrip();
  await overflow();
  const menu = screen.getByRole("menu");
  const button = within(menu).getByRole("menuitem", { name: "关闭 成员" });
  await user.tab();
  expect(button).toHaveFocus();
  await user.keyboard(key);
  expect(select).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledExactlyOnceWith("成员");
  expect(tab("看板")).toHaveAttribute("aria-selected", "true");
  expect(within(menu).getAllByRole("menuitemradio")[0]).toHaveFocus();
});

it("用鼠标从菜单关掉一项，溢出消失后焦点回到当前标签", async () => {
  const { user, overflow, select, tab } = renderStrip();
  await overflow(2);
  await user.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "关闭 成员" }));
  expect(screen.queryByRole("button", { name: "所有标签页" })).toBeNull();
  expect(select).not.toHaveBeenCalled();
  expect(tab("看板")).toHaveFocus();
});
