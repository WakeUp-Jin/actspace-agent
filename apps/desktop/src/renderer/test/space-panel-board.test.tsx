import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpaceModel } from "../components/space/model/space-store";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { selectSpaceUi, viewActions, viewStore } from "../components/space/model/view-store";
import { BoardPanel } from "../components/space/panel/BoardPanel";
import type { BoardTask } from "@actspace/shared";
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
    // 默认只看没做完的：取消的那条关掉开关才出来。
    expect(screen.queryByText("旧需求")).not.toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "只看没做完的" }));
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

  it("看板底部没有「去说」入口", () => {
    render(<BoardPanel spaceId={SPACE_ID} tabKey="fe" />);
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

  it("高亮一条被筛选挡住的任务：关掉筛选再定位", () => {
    vi.useFakeTimers();
    act(() => viewActions.showOnBoard(SPACE_ID, { kind: "task", id: "T3" }));
    render(<BoardPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(document.querySelector("[data-board-id='task:T3'] button")).toHaveClass("bg-info-soft");
    expect(screen.getByRole("switch", { name: "只看没做完的" })).toHaveAttribute("aria-checked", "false");
  });

  it("高亮折在「更多」里的通知：自动展开", () => {
    vi.useFakeTimers();
    act(() => viewActions.showOnBoard(SPACE_ID, { kind: "notice", id: "N1" }));
    render(<BoardPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("通知 N1")).toBeInTheDocument();
    expect(document.querySelector("[data-board-id='notice:N1']")).toHaveClass("bg-info-soft");
  });
});

// T1 登录改造 › T2 后端（T3 做完、T4 进行中、T5 卡住、T6 待派）、T7 前端（T8 做完）；T9 单独一条。
const plannedTask = (id: string, title: string, parent?: string): BoardTask => {
  const { assignee: _assignee, ...task } = makeTask(id, "", { title, status: "planned", ...(parent ? { parent } : {}) });
  return task;
};
const treeTasks: BoardTask[] = [
  { ...plannedTask("T1", "登录改造"), detail: "先后端，再前端。" },
  plannedTask("T2", "后端", "T1"),
  makeTask("T3", "fe", { title: "登录接口", status: "done", parent: "T2" }),
  makeTask("T4", "fe", { title: "刷新令牌", status: "in-progress", parent: "T2", detail: "十五分钟过期" }),
  makeTask("T5", "fe", { title: "限流", status: "blocked", parent: "T2" }),
  plannedTask("T6", "审计日志", "T2"),
  plannedTask("T7", "前端", "T1"),
  makeTask("T8", "fe", { title: "登录页", status: "done", parent: "T7" }),
  makeTask("T9", "fe", { title: "发布说明" }),
];
const rowIds = () => Array.from(document.querySelectorAll("[data-board-id^='task:']")).map((el) => el.getAttribute("data-board-id")!.slice(5));

describe("BoardPanel：任务树", () => {
  beforeEach(() => {
    h.model = makeModel({ detail, board: { spaceId: SPACE_ID, version: 3, tasks: treeTasks, notices: [] } });
  });

  it("小标题数的是叶子；第一层展开，往下收起；整组做完的不显示", () => {
    render(<BoardPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("2/6")).toBeInTheDocument();
    expect(rowIds()).toEqual(["T1", "T2", "T9"]);
    expect(screen.getByRole("button", { name: /T1\s*登录改造/ })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: /T2\s*后端/ })).toHaveAttribute("aria-expanded", "false");
    // 展开的分组，具体要求写在它下面。
    expect(screen.getByText("先后端，再前端。")).toBeInTheDocument();
  });

  it("分组行：状态从下面算，带做完数和卡住数；点它展开下面的任务", async () => {
    const user = userEvent.setup();
    render(<BoardPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    const backend = screen.getByRole("button", { name: /T2\s*后端/ });
    expect(backend).toHaveTextContent("1/4");
    expect(backend).toHaveTextContent("卡住 1");
    expect(backend.querySelector("[role='img']")).toHaveAccessibleName("进行中");
    await user.click(backend);
    expect(rowIds()).toEqual(["T1", "T2", "T4", "T5", "T6", "T9"]);
    // 待派的没有负责人：展开只写状态，不写「派给」。
    await user.click(screen.getByRole("button", { name: /T6\s*审计日志/ }));
    expect(screen.getByText(/^待派 · /)).toBeInTheDocument();
    expect(screen.queryByText(/派给/)).not.toBeInTheDocument();
    await user.click(backend);
    expect(rowIds()).toEqual(["T1", "T2", "T9"]);
  });

  it("关掉「只看没做完的」：做完的任务和整组做完的分组都出来", async () => {
    const user = userEvent.setup();
    render(<BoardPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    await user.click(screen.getByRole("switch", { name: "只看没做完的" }));
    expect(rowIds()).toEqual(["T1", "T2", "T7", "T9"]);
    const frontend = screen.getByRole("button", { name: /T7\s*前端/ });
    expect(frontend).toHaveTextContent("1/1");
    expect(frontend).toHaveAttribute("aria-expanded", "false");
  });

  it("点「N 件卡住」只看卡住的，一路展开到那一条；再点回来", async () => {
    const user = userEvent.setup();
    render(<BoardPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    const stuck = screen.getByRole("button", { name: "1 件卡住" });
    await user.click(stuck);
    expect(stuck).toHaveAttribute("aria-pressed", "true");
    expect(rowIds()).toEqual(["T1", "T2", "T5"]);
    await user.click(stuck);
    expect(stuck).toHaveAttribute("aria-pressed", "false");
    expect(rowIds()).toEqual(["T1", "T2", "T9"]);
  });

  it("高亮树里的一条：各级上级展开，做完的也找得到", () => {
    vi.useFakeTimers();
    act(() => viewActions.showOnBoard(SPACE_ID, { kind: "task", id: "T8" }));
    render(<BoardPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByRole("button", { name: /T7\s*前端/ })).toHaveAttribute("aria-expanded", "true");
    expect(document.querySelector("[data-board-id='task:T8'] button")).toHaveClass("bg-info-soft");
  });

  it("没做完的一条都没有：写一句，不是「还没有任务」", () => {
    h.model = makeModel({ detail, board: { spaceId: SPACE_ID, version: 3, tasks: [makeTask("T1", "fe", { status: "done" })], notices: [] } });
    render(<BoardPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("没有没做完的任务。")).toBeInTheDocument();
    expect(screen.getByText("1/1")).toBeInTheDocument();
  });

  it("一条任务下面超过 50 条：先挂 50 条，滚到底接着挂，没有「更多」按钮", () => {
    const observers: Array<{ fire: () => void }> = [];
    vi.stubGlobal("IntersectionObserver", class {
      constructor(private readonly callback: (entries: Array<{ isIntersecting: boolean }>) => void) { observers.push({ fire: () => this.callback([{ isIntersecting: true }]) }); }
      observe() {}
      disconnect() {}
    });
    const many = [plannedTask("T1", "大任务"), ...Array.from({ length: 70 }, (_, index) => plannedTask(`T${index + 2}`, `子任务 ${index + 1}`, "T1"))];
    h.model = makeModel({ detail, board: { spaceId: SPACE_ID, version: 3, tasks: many, notices: [] } });
    render(<BoardPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(rowIds()).toHaveLength(51);
    expect(document.querySelector("[data-board-more='T1']")).not.toBeNull();
    expect(screen.queryByRole("button", { name: /更多/ })).not.toBeInTheDocument();
    act(() => observers.at(-1)!.fire());
    expect(rowIds()).toHaveLength(71);
    expect(document.querySelector("[data-board-more]")).toBeNull();
    vi.unstubAllGlobals();
  });
});
