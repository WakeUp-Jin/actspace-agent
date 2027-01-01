import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpaceModel } from "../components/space/model/space-store";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { selectSpaceUi, viewActions, viewStore } from "../components/space/model/view-store";
import { SpaceObjectMenu } from "../components/space/panel/SpaceObjectMenu";
import { SpaceRightPanel } from "../components/space/SpaceRightPanel";
import { SPACE_ID, makeDetail, makeMember, makeModel } from "./space-panel-fixtures";
import { makeStats } from "./space-stats-fixtures";

const h = vi.hoisted(() => ({ model: null as unknown as SpaceModel, actions: { retry: vi.fn() }, stats: vi.fn() }));
vi.mock("../components/space/model/space-store-registry", () => ({
  useSpaceModel: () => h.model,
  useSpaceStoreActions: () => h.actions,
}));

vi.mock("../api/spaces", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api/spaces")>()), getSpaceStats: h.stats }));
vi.mock("../api/subscriptions", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api/subscriptions")>()), listSubscriptionSources: vi.fn(async () => []) }));

const fe = makeMember("fe", { name: "前端" });

beforeEach(() => {
  window.localStorage.clear();
  viewStore.reset();
  h.model = makeModel({ detail: makeDetail([fe]) });
  h.stats.mockReset();
  h.stats.mockResolvedValue(makeStats());
});
afterEach(() => cleanup());

describe("SpaceRightPanel", () => {
  it("第一次进 Space（没有任何记过的右栏状态）能正常渲染，不陷入重渲染循环", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(<SpaceRightPanel spaceId={SPACE_ID} />);
    const tabs = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(tabs.slice(0, 5)).toEqual(["成员", "看板", "库", "动态", "统计"]);
    expect(screen.getByRole("tab", { name: /成员/ }).getAttribute("aria-selected")).toBe("true");
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("标签和所有标签页的 × 区分隐藏常用面板与关闭临时访问", async () => {
    const user = userEvent.setup();
    viewActions.openSpace(SPACE_ID);
    render(<SpaceRightPanel spaceId={SPACE_ID} />);
    const board = screen.getByRole("button", { name: "隐藏 看板" });
    await user.hover(board);
    expect(await screen.findByRole("tooltip", { name: "隐藏 看板" })).toBeInTheDocument();
    const scroller = board.closest("[data-tab-id]")!.parentElement!;
    Object.defineProperties(scroller, { clientWidth: { value: 120 }, scrollWidth: { value: 480 } });
    await user.click(board);
    act(() => viewActions.showOnBoard(SPACE_ID, { kind: "task", id: "T1" }));
    await user.hover(screen.getByRole("button", { name: "关闭 看板" }));
    expect(await screen.findByRole("tooltip", { name: "关闭 看板" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "所有标签页" }));
    const menu = within(screen.getByRole("menu"));
    await user.hover(menu.getByRole("menuitem", { name: "隐藏 成员" }));
    expect(await screen.findByRole("tooltip", { name: "隐藏 成员" })).toBeInTheDocument();
    const close = menu.getByRole("menuitem", { name: "关闭 看板" });
    await user.hover(close);
    expect(await screen.findByRole("tooltip", { name: "关闭 看板" })).toBeInTheDocument();
    await user.unhover(close);
    await user.keyboard("{End}{Tab}");
    expect(close).toHaveFocus();
    expect(await screen.findByRole("tooltip", { name: "关闭 看板" })).toBeInTheDocument();
    fireEvent.keyDown(close, { key: "Escape", isComposing: true });
    expect(close).toHaveFocus();
    expect(screen.getByRole("tooltip", { name: "关闭 看板" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: "所有标签页" })).toHaveFocus());
  });

  it("隐藏当前常用面板先回到上次查看的面板，隐藏其他项不切换", async () => {
    const user = userEvent.setup();
    render(<SpaceRightPanel spaceId={SPACE_ID} />);
    await user.click(screen.getByRole("tab", { name: "看板" }));
    await user.click(screen.getByRole("tab", { name: "动态" }));
    await user.click(screen.getByRole("button", { name: "隐藏 库" }));
    expect(screen.getByRole("tab", { name: "动态", selected: true })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "隐藏 动态" }));
    expect(screen.getByRole("tab", { name: "看板", selected: true })).toBeInTheDocument();
  });

  it("没有访问记录时隐藏当前面板切到相邻项，全部隐藏后能从启动页加回来", async () => {
    const user = userEvent.setup();
    render(<SpaceRightPanel spaceId={SPACE_ID} />);
    await user.click(screen.getByRole("button", { name: "隐藏 成员" }));
    expect(screen.queryByRole("tab", { name: "成员" })).toBeNull();
    expect(screen.getByRole("tab", { name: "看板" }).getAttribute("aria-selected")).toBe("true");
    // 从后往前隐藏，中途不切到别的面板。
    for (const name of ["指令", "统计", "动态", "库", "看板"]) await user.click(screen.getByRole("button", { name: `隐藏 ${name}` }));
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(within(screen.getByRole("group", { name: "面板操作" })).getByText("面板")).toBeInTheDocument();
    const launcher = screen.getByRole("navigation", { name: "可添加的面板" });
    expect(within(launcher).getAllByRole("button").map((button) => button.textContent)).toEqual(["成员", "看板", "库", "动态", "统计", "指令", "上下文"]);
    await user.click(within(launcher).getByRole("button", { name: "看板" }));
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["看板"]);
    expect(screen.getByRole("tab", { name: "看板" }).getAttribute("aria-selected")).toBe("true");
  });

  it("隐藏看板后从任务跳转，当前成员的加号不重复列出，看完返回，保留时恢复到自定义位置", async () => {
    const user = userEvent.setup();
    viewActions.openSpace(SPACE_ID);
    render(<><SpaceObjectMenu spaceId={SPACE_ID} /><SpaceRightPanel spaceId={SPACE_ID} /></>);
    const tabs = () => screen.getAllByRole("tab").map((tab) => tab.textContent);
    const board = () => screen.getByRole("tab", { name: "看板" });
    const visit = () => act(() => viewActions.showOnBoard(SPACE_ID, { kind: "task", id: "T1" }));
    await user.click(board());
    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    expect(tabs().slice(0, 2)).toEqual(["看板", "成员"]);
    await user.click(screen.getByRole("button", { name: "隐藏 看板" }));
    await user.click(screen.getByRole("tab", { name: "动态" }));
    visit();
    expect(board()).toHaveAttribute("aria-selected", "true");
    expect(tabs().at(-1)).toBe("看板");
    await user.click(screen.getByRole("button", { name: "添加面板" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["上下文"]);
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "关闭 看板" }));
    expect(screen.getByRole("tab", { selected: true })).toHaveTextContent("动态");
    visit();
    act(() => viewActions.openTab(SPACE_ID, "fe"));
    expect(screen.queryByRole("tab", { name: "看板" })).toBeNull();
    act(() => viewActions.activateTab(SPACE_ID, COORD_TAB));
    await user.pointer({ keys: "[MouseRight]", target: board() });
    await user.click(screen.getByRole("menuitem", { name: "保留在标签栏" }));
    expect(tabs().slice(0, 2)).toEqual(["看板", "成员"]);
    expect(board()).not.toHaveClass("italic");
    expect(screen.getByRole("button", { name: "隐藏 看板" })).toBeInTheDocument();
    act(() => viewActions.activateTab(SPACE_ID, "fe"));
    expect(tabs().slice(0, 2)).toEqual(["看板", "成员"]);
  });

  it("点「看板」切过去", async () => {
    const user = userEvent.setup();
    render(<SpaceRightPanel spaceId={SPACE_ID} />);
    await user.click(screen.getByRole("tab", { name: /看板/ }));
    expect(selectSpaceUi(viewStore.getState(), SPACE_ID).panels[COORD_TAB]?.active).toBe("board");
  });

  it("每个标签各记一套右栏状态：成员标签默认只看自己，切回协调 Agent 不受影响", () => {
    render(<SpaceRightPanel spaceId={SPACE_ID} />);
    act(() => { viewActions.openTab(SPACE_ID, "fe"); viewActions.selectPanelTab(SPACE_ID, "fe", "activity"); });
    const ui = selectSpaceUi(viewStore.getState(), SPACE_ID);
    expect(ui.panels.fe?.active).toBe("activity");
    act(() => viewActions.activateTab(SPACE_ID, COORD_TAB));
    expect(within(screen.getByRole("group", { name: "面板操作" })).getByRole("tab", { name: /成员/ }).getAttribute("aria-selected")).toBe("true");
  });

  it("看板有新变化且不在看板上：「看板」标签带蓝点；点开清掉", async () => {
    const user = userEvent.setup();
    viewActions.openSpace(SPACE_ID);
    render(<SpaceRightPanel spaceId={SPACE_ID} />);
    act(() => viewActions.markBoardChanged(SPACE_ID));
    expect(selectSpaceUi(viewStore.getState(), SPACE_ID).boardDot).toBe(true);
    await user.click(screen.getByRole("tab", { name: /看板/ }));
    expect(selectSpaceUi(viewStore.getState(), SPACE_ID).boardDot).toBe(false);
  });

  it("「统计」排第五，不是默认选中的标签；点开显示统计，已归档的 Space 一样能看", async () => {
    const user = userEvent.setup();
    h.model = makeModel({ detail: makeDetail([fe], "archived") });
    render(<SpaceRightPanel spaceId={SPACE_ID} />);
    expect(screen.getAllByRole("tab")[4]!.textContent).toBe("统计");
    expect(screen.getByRole("tab", { name: "统计" }).getAttribute("aria-selected")).toBe("false");
    expect(h.stats).not.toHaveBeenCalled();
    await user.click(screen.getByRole("tab", { name: "统计" }));
    expect(selectSpaceUi(viewStore.getState(), SPACE_ID).panels[COORD_TAB]?.active).toBe("stats");
    expect(await screen.findByText("按 Agent")).toBeInTheDocument();
    expect(h.stats).toHaveBeenCalledWith(SPACE_ID);
  });
});
