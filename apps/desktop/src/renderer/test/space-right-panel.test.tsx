import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpaceModel } from "../components/space/model/space-store";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { selectSpaceUi, viewActions, viewStore } from "../components/space/model/view-store";
import { SpaceRightPanel } from "../components/space/SpaceRightPanel";
import { SPACE_ID, makeDetail, makeMember, makeModel } from "./space-panel-fixtures";

const h = vi.hoisted(() => ({ model: null as unknown as SpaceModel, actions: { retry: vi.fn() } }));
vi.mock("../components/space/model/space-store-registry", () => ({
  useSpaceModel: () => h.model,
  useSpaceStoreActions: () => h.actions,
}));

const fe = makeMember("fe", { name: "前端" });

beforeEach(() => {
  viewStore.reset();
  h.model = makeModel({ detail: makeDetail([fe]) });
});
afterEach(() => cleanup());

describe("SpaceRightPanel", () => {
  it("第一次进 Space（没有任何记过的右栏状态）能正常渲染，不陷入重渲染循环", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(<SpaceRightPanel spaceId={SPACE_ID} />);
    const tabs = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(tabs.slice(0, 4)).toEqual(["成员", "看板", "库", "动态"]);
    expect(screen.getByRole("tab", { name: /成员/ }).getAttribute("aria-selected")).toBe("true");
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("四个固定标签没有关闭按钮；点「看板」切过去", async () => {
    const user = userEvent.setup();
    render(<SpaceRightPanel spaceId={SPACE_ID} />);
    expect(screen.queryByRole("button", { name: /关闭 动态|关闭动态/ })).toBeNull();
    await user.click(screen.getByRole("tab", { name: /看板/ }));
    expect(selectSpaceUi(viewStore.getState(), SPACE_ID).panels[COORD_TAB]?.active).toBe("board");
  });

  it("每个标签各记一套右栏状态：成员标签默认只看自己，切回协调 Agent 不受影响", () => {
    render(<SpaceRightPanel spaceId={SPACE_ID} />);
    act(() => { viewActions.openTab(SPACE_ID, "fe"); viewActions.selectPanelTab(SPACE_ID, "fe", "activity"); });
    const ui = selectSpaceUi(viewStore.getState(), SPACE_ID);
    expect(ui.panels.fe?.active).toBe("activity");
    act(() => viewActions.activateTab(SPACE_ID, COORD_TAB));
    expect(within(screen.getByRole("tablist")).getByRole("tab", { name: /成员/ }).getAttribute("aria-selected")).toBe("true");
  });

  it("看板有新变化且不在看板上：「看板」标签带蓝点；点开清掉", async () => {
    const user = userEvent.setup();
    render(<SpaceRightPanel spaceId={SPACE_ID} />);
    act(() => viewActions.markBoardChanged(SPACE_ID));
    expect(selectSpaceUi(viewStore.getState(), SPACE_ID).boardDot).toBe(true);
    await user.click(screen.getByRole("tab", { name: /看板/ }));
    expect(selectSpaceUi(viewStore.getState(), SPACE_ID).boardDot).toBe(false);
  });
});
