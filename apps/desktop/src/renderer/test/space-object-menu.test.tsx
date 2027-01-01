import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it } from "vitest";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { selectSpaceUi, viewActions, viewStore } from "../components/space/model/view-store";
import { SpaceObjectMenu } from "../components/space/panel/SpaceObjectMenu";
import { TooltipProvider } from "../components/ui/Tooltip";

function reset() {
  window.localStorage.clear();
  viewStore.reset();
}
beforeEach(reset);
afterEach(() => {
  cleanup();
  reset();
});

it("只列未打开的常用面板，上下文跟随当前成员", async () => {
  const user = userEvent.setup();
  render(<TooltipProvider delayDuration={0}><SpaceObjectMenu spaceId="spc_a" /></TooltipProvider>);
  const trigger = screen.getByRole("button", { name: "添加面板" });
  expect(trigger).not.toHaveAttribute("title");
  await user.hover(trigger);
  expect(await screen.findByRole("tooltip")).toHaveTextContent("添加面板");
  await user.click(trigger);
  expect(screen.queryByRole("tooltip")).toBeNull();
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["上下文"]);
  await user.click(screen.getByRole("menuitem", { name: "上下文" }));
  expect(trigger).toHaveAttribute("aria-disabled", "true");
  await waitFor(() => expect(trigger).toHaveFocus());
  await user.hover(trigger);
  expect(await screen.findByRole("tooltip")).toHaveTextContent("没有可添加的面板");
  await user.click(trigger);
  await user.keyboard("{Enter}{ }{ArrowDown}");
  expect(screen.queryByRole("menu")).toBeNull();

  act(() => viewActions.openTab("spc_a", "fe"));
  act(() => viewActions.closeSpacePanel("spc_a", "stats"));
  expect(screen.queryByRole("menu")).toBeNull();
  await user.click(trigger);
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["统计", "上下文"]);
  await user.click(screen.getByRole("menuitem", { name: "统计" }));
  expect(selectSpaceUi(viewStore.getState(), "spc_a").layout.visible.slice(-2)).toEqual(["stats", "instructions"]);
  act(() => viewActions.activateTab("spc_a", COORD_TAB));
  expect(trigger).toHaveAttribute("aria-disabled", "true");
  act(() => viewActions.closeSessionPanel("spc_a", COORD_TAB, "context"));
  await user.click(trigger);
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["上下文"]);
  act(() => viewActions.openSessionPanel("spc_a", COORD_TAB, "context"));
  expect(screen.queryByRole("menu")).toBeNull();
  act(() => viewActions.activateTab("spc_a", "fe"));
  expect(screen.queryByRole("menu")).toBeNull();
});
