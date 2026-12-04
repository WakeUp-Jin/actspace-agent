import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpaceModel } from "../components/space/model/space-store";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { selectSpaceUi, viewActions, viewStore } from "../components/space/model/view-store";
import { BoardPanel } from "../components/space/panel/BoardPanel";
import { SPACE_ID, iso, makeDetail, makeMember, makeModel, makeNotice, makeTask } from "./space-panel-fixtures";

const h = vi.hoisted(() => ({ model: null as unknown as SpaceModel, actions: { retry: vi.fn() } }));
vi.mock("../components/space/model/space-store-registry", () => ({
  useSpaceModel: () => h.model,
  useSpaceStoreActions: () => h.actions,
}));

const fe = makeMember("fe", { name: "前端" });
const detail = makeDetail([fe]);
const tasks = [
  makeTask("T1", "fe", { title: "登录页", status: "in-progress", detail: "按设计稿做", note: "做了一半" }),
  makeTask("T2", "fe", { title: "接口", status: "blocked" }),
  makeTask("T3", "fe", { title: "旧需求", status: "cancelled" }),
];
const notices = ["N1", "N2", "N3", "N4", "N5"].map((id, index) => makeNotice(id, { createdAt: iso(100 - index) }));

beforeEach(() => {
  viewStore.reset();
  h.actions.retry.mockClear();
  h.model = makeModel({ detail, board: { spaceId: SPACE_ID, version: 9, tasks, notices } });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("BoardPanel", () => {
  it("加载中和读取失败", async () => {
    h.model = makeModel({ detail, board: { status: "loading" } });
    const view = render(<BoardPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("加载中…")).toBeInTheDocument();
    h.model = makeModel({ detail, board: { status: "error", message: "读不到" } });
    view.rerender(<BoardPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "重试" }));
    expect(h.actions.retry).toHaveBeenCalled();
    expect(screen.getByText(/读取失败：读不到/)).toBeInTheDocument();
  });

  it("空：任务和通知各一句", () => {
    h.model = makeModel({ detail });
    render(<BoardPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("还没有任务。")).toBeInTheDocument();
    expect(screen.getByText("还没有通知。")).toBeInTheDocument();
  });

  it("任务：小标题带卡住数，状态图标，取消的划掉，展开看具体要求和进展", async () => {
    const user = userEvent.setup();
    render(<BoardPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("1 件卡住")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "进行中" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "卡住" })).toBeInTheDocument();
    expect(screen.getByText("旧需求")).toHaveClass("line-through");
    expect(screen.queryByText("具体要求")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /T1/ }));
    expect(screen.getByText("按设计稿做")).toBeInTheDocument();
    expect(screen.getByText("做了一半")).toBeInTheDocument();
    expect(screen.getByText(/派给 前端 · 进行中/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /T2/ }));
    expect(screen.getByText("没有写具体要求")).toBeInTheDocument();
    expect(screen.getByText("还没有进展")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /T1/ }));
    expect(screen.queryByText("做了一半")).not.toBeInTheDocument();
  });

  it("通知：默认最近 3 条，更多 / 收起；已撤回的灰掉", async () => {
    const user = userEvent.setup();
    h.model = makeModel({ detail, board: { spaceId: SPACE_ID, version: 9, tasks: [], notices: [...notices.slice(0, 4), makeNotice("N5", { createdAt: iso(1), withdrawnAt: iso(0) })] } });
    render(<BoardPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("通知 N5")).toBeInTheDocument();
    expect(screen.getByText("通知 N3")).toBeInTheDocument();
    expect(screen.queryByText("通知 N2")).not.toBeInTheDocument();
    expect(screen.getByText(/协调 Agent · .*已撤回/)).toBeInTheDocument();
    expect(screen.getByText("通知 N5")).toHaveClass("line-through");
    await user.click(screen.getByRole("button", { name: "更多 2 条" }));
    expect(screen.getByText("通知 N1")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "收起" }));
    expect(screen.queryByText("通知 N1")).not.toBeInTheDocument();
  });

  it("底部「去说」切协调 Agent 并聚焦输入框；已归档不显示", async () => {
    const user = userEvent.setup();
    const view = render(<BoardPanel spaceId={SPACE_ID} tabKey="fe" />);
    expect(screen.getByText("想加活，对协调 Agent 说")).toBeInTheDocument();
    viewActions.openTab(SPACE_ID, "fe");
    const before = viewStore.getState().composerFocus;
    await user.click(screen.getByRole("button", { name: "去说" }));
    expect(viewStore.getState().composerFocus).toBe(before + 1);
    expect(selectSpaceUi(viewStore.getState(), SPACE_ID).activeTab).toBe(COORD_TAB);
    h.model = makeModel({ detail: makeDetail([fe], "archived"), board: { spaceId: SPACE_ID, version: 9, tasks, notices } });
    view.rerender(<BoardPanel spaceId={SPACE_ID} tabKey="fe" />);
    expect(screen.queryByText("想加活，对协调 Agent 说")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "去说" })).not.toBeInTheDocument();
  });

  it("高亮：展开那个任务并点亮 1.8 秒，闪完清掉高亮", () => {
    vi.useFakeTimers();
    act(() => viewActions.showOnBoard(SPACE_ID, { kind: "task", id: "T1" }));
    render(<BoardPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("按设计稿做")).toBeInTheDocument();
    const row = document.querySelector("[data-board-id='task:T1'] button") as HTMLElement;
    expect(row).toHaveClass("bg-info-soft");
    expect(selectSpaceUi(viewStore.getState(), SPACE_ID).highlight).not.toBeNull();
    act(() => { vi.advanceTimersByTime(1900); });
    expect(row).not.toHaveClass("bg-info-soft");
    expect(selectSpaceUi(viewStore.getState(), SPACE_ID).highlight).toBeNull();
  });

  it("高亮折在「更多」里的通知：自动展开", () => {
    vi.useFakeTimers();
    act(() => viewActions.showOnBoard(SPACE_ID, { kind: "notice", id: "N1" }));
    render(<BoardPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("通知 N1")).toBeInTheDocument();
    expect(document.querySelector("[data-board-id='notice:N1']")).toHaveClass("bg-info-soft");
  });
});
