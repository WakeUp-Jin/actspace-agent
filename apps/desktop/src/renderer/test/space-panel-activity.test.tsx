import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpaceModel } from "../components/space/model/space-store";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { panelOf, selectSpaceUi, viewActions, viewStore } from "../components/space/model/view-store";
import { ActivityPanel } from "../components/space/panel/ActivityPanel";
import { COORD, SPACE_ID, agent, iso, makeDetail, makeEntry, makeMember, makeModel, makeNotice, makeTask, ready } from "./space-panel-fixtures";

const h = vi.hoisted(() => ({
  model: null as unknown as SpaceModel,
  actions: { loadEarlier: vi.fn(async () => true), retry: vi.fn(), reloadLibrary: vi.fn() },
}));
vi.mock("../components/space/model/space-store-registry", () => ({
  useSpaceModel: () => h.model,
  useSpaceStoreActions: () => h.actions,
}));

const fe = makeMember("fe", { name: "前端", status: "working" });
const be = makeMember("be", { name: "后端", status: "awaiting-decision" });
const detail = makeDetail([fe, be]);

function withData(over: Partial<SpaceModel> = {}): SpaceModel {
  return makeModel({
    detail,
    messages: ready([
      makeEntry({ kind: "agent", from: COORD, to: [agent("fe")], preview: "去做登录页" }),
      makeEntry({ kind: "result", from: agent("fe"), to: [COORD], outcome: "done", preview: "登录页做完了" }),
      makeEntry({ kind: "external", from: { kind: "external", source: "feishu", name: "小王" }, to: [COORD], preview: "有人发来一句话" }),
    ]),
    board: { spaceId: SPACE_ID, version: 2, tasks: [makeTask("T1", "fe", { title: "登录页" })], notices: [makeNotice("N1")] },
    ...over,
  });
}

const rows = () => document.querySelectorAll("[data-feed-row]");

beforeEach(() => {
  viewStore.reset();
  h.actions.loadEarlier.mockClear();
  h.actions.retry.mockClear();
  h.model = withData();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ActivityPanel", () => {
  it("外部事件显示原文预览，空事件显示（空内容）", () => {
    h.model = withData({ messages: ready([
      makeEntry({ kind: "external", from: { kind: "external", source: "webhook" }, to: [COORD], preview: "部署 <main> 已完成" }),
      makeEntry({ kind: "external", from: { kind: "external", source: "webhook" }, to: [COORD], preview: " \n" }),
      makeEntry({ kind: "external", from: { kind: "external", source: "webhook" }, to: [COORD], preview: "（早期记录，没有保存内容预览）" }),
    ]) });
    render(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("部署 <main> 已完成")).toBeInTheDocument();
    expect(screen.getByText("（空内容）")).toHaveClass("text-text-faint");
    expect(screen.getByText("（早期记录，没有保存内容预览）")).toHaveClass("text-text-faint");
  });

  it("协调 Agent 计划了一批任务：一行，只有它自己没有箭头，点它去看板上这一批的第一条", async () => {
    const planned = (id: string, parent?: string) => {
      const { assignee: _assignee, ...task } = makeTask(id, "", { status: "planned", planSeq: 2, ...(parent ? { parent } : {}) });
      return task;
    };
    h.model = withData({ messages: ready([]), board: ready({ spaceId: SPACE_ID, version: 2, tasks: [planned("T1"), planned("T2", "T1"), planned("T3", "T1")], notices: [] }) });
    render(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    const row = document.querySelector("[data-feed-row='plan:2']") as HTMLElement;
    expect(row).toHaveTextContent("计划了 3 条任务");
    expect(row).not.toHaveTextContent("→");
    expect(rows()).toHaveLength(3); // 这一行，加两个成员加入
    await userEvent.setup().click(row);
    expect(selectSpaceUi(viewStore.getState(), SPACE_ID).highlight).toMatchObject({ kind: "task", id: "T1" });
  });

  it("消息或看板在加载中：一行灰字，不显示空状态", () => {
    h.model = withData({ messages: { status: "loading" } });
    render(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("加载中…")).toBeInTheDocument();
    expect(screen.queryByText(/这里会按时间排下/)).not.toBeInTheDocument();
  });

  it("读取失败：写原因，点重试重读", async () => {
    h.model = withData({ board: { status: "error", message: "看板坏了" } });
    render(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText(/读取失败：看板坏了/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "重试" }));
    expect(h.actions.retry).toHaveBeenCalledTimes(1);
  });

  it("空：规范原文", () => {
    h.model = makeModel({ detail: makeDetail([]) });
    render(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("这里会按时间排下 Space 里发生的事：消息、结果、看板、外面来的话、新成员。")).toBeInTheDocument();
  });

  it("有数据：信、结果、外部事件、看板、加入都出行，带标签和路线", () => {
    render(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("去做登录页")).toBeInTheDocument();
    expect(screen.getByText("做完一轮")).toBeInTheDocument();
    expect(screen.queryByText("外部")).not.toBeInTheDocument();
    expect(screen.getByText("登录页")).toBeInTheDocument();
    expect(screen.getAllByText("T1").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("发了通知：通知 N1")).toBeInTheDocument();
    expect(document.querySelector('[data-feed-row][title="协调 Agent → 前端"]')).not.toBeNull();
    expect(document.querySelector('[data-feed-row][title="小王 → 协调 Agent"]')).not.toBeNull();
    expect(rows().length).toBeGreaterThanOrEqual(7);
    expect(document.querySelector("[data-source-icon='feishu']")).not.toBeNull();
  });

  it("筛选行：协调 Agent 和成员的头像按钮，等你决定的那个有黄点", async () => {
    render(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    const chips = document.querySelectorAll("[data-filter-chip]");
    expect(Array.from(chips).map((el) => el.getAttribute("data-filter-chip"))).toEqual([COORD_TAB, "fe", "be"]);
    const waiting = screen.getByRole("button", { name: "后端" });
    expect(waiting.querySelector(".indicator-blink")).not.toBeNull();
    await userEvent.setup().hover(waiting);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("后端 · 等你决定");
  });

  it("单行头像切换筛选，选中状态和条数同步，「看全部」清掉", async () => {
    const user = userEvent.setup();
    render(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    await user.click(screen.getByRole("button", { name: "后端" }));
    expect(panelOf(selectSpaceUi(viewStore.getState(), SPACE_ID), COORD_TAB).feedFilter).toEqual(["be"]);
    expect(screen.getByRole("group", { name: "与 后端 有关" })).toHaveTextContent("2 条");
    expect(screen.getByRole("button", { name: "后端" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "前端" }));
    expect(screen.getByRole("group", { name: "后端、前端 的直接往来" })).toHaveTextContent("0 条");
    expect(screen.getByText("这两位成员之间还没有直接往来。")).toBeInTheDocument();
    expect(rows()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "看全部" }));
    expect(panelOf(selectSpaceUi(viewStore.getState(), SPACE_ID), COORD_TAB).feedFilter).toEqual([]);
  });

  it("成员标签默认只看自己", () => {
    h.model = makeModel({ detail: makeDetail([fe, be, makeMember("qa", { name: "测试" })]), messages: ready([makeEntry({ kind: "agent", from: COORD, to: [agent("fe")], preview: "只给前端" })]) });
    render(<ActivityPanel spaceId={SPACE_ID} tabKey="qa" />);
    expect(screen.getByRole("button", { name: "测试" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText("只给前端")).not.toBeInTheDocument();
  });

  it("筛选后一行都没有：写「没有和它有关的。」", () => {
    viewActions.setFeedFilter(SPACE_ID, COORD_TAB, ["ghost"]);
    render(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("没有和它有关的。")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "与 已删除的 Agent 有关" })).toHaveTextContent("0 条");
  });

  it("点看板类的行：切到看板并高亮任务和通知", async () => {
    const user = userEvent.setup();
    render(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} compact />);
    const changes: boolean[] = [];
    const unsubscribe = viewStore.subscribe(() => changes.push(viewStore.getState().panelOpen));
    await user.click(screen.getByText("登录页"));
    unsubscribe();
    expect(changes).not.toContain(false);
    let ui = selectSpaceUi(viewStore.getState(), SPACE_ID);
    expect(panelOf(ui, COORD_TAB).active).toBe("board");
    expect(ui.highlight).toMatchObject({ kind: "task", id: "T1" });
    await user.click(screen.getByText("发了通知：通知 N1"));
    ui = selectSpaceUi(viewStore.getState(), SPACE_ID);
    expect(ui.highlight).toMatchObject({ kind: "notice", id: "N1" });
  });

  it("浮层下点信打开对应标签并高亮那封信，收起右栏", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("innerWidth", 1100);
    viewActions.setPanelOpen(true);
    render(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} compact />);
    await user.click(screen.getByText("去做登录页"));
    const ui = selectSpaceUi(viewStore.getState(), SPACE_ID);
    expect(ui.activeTab).toBe(COORD_TAB);
    expect(ui.highlight?.kind).toBe("message");
    expect(ui.highlight?.id).toMatch(/^msg:/);
    expect(viewStore.getState().panelOpen).toBe(false);
  });

  it("并排布局点信保留右栏，即便窗口宽度在 880 到 900 之间", async () => {
    vi.stubGlobal("innerWidth", 890);
    render(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    await userEvent.setup().click(screen.getByText("去做登录页"));
    expect(viewStore.getState().panelOpen).toBe(true);
  });

  it("只有本次实时到的行播入场动画", () => {
    const live = makeEntry({ kind: "agent", from: COORD, to: [agent("be")], preview: "刚到的" });
    h.model = withData({ messages: ready([makeEntry({ kind: "agent", from: COORD, to: [agent("fe")], preview: "旧的" }), live]), liveIds: new Set([live.id]) });
    render(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("刚到的").closest("[data-feed-row]")).toHaveClass("space-row-fresh");
    expect(screen.getByText("旧的").closest("[data-feed-row]")).not.toHaveClass("space-row-fresh");
  });

  it("接收者最多三个头像，多了写 +N", () => {
    const many = ["a", "b", "c", "d", "e"].map((id) => makeMember(id));
    h.model = makeModel({
      detail: makeDetail(many),
      messages: ready([makeEntry({ kind: "agent", from: COORD, to: many.map((m) => agent(m.agentId)), preview: "群发" })]),
    });
    render(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    const row = screen.getByText("群发").closest("[data-feed-row]") as HTMLElement;
    expect(within(row).getByText("+2")).toBeInTheDocument();
    expect(row.querySelectorAll("[data-agent-avatar]")).toHaveLength(3);
  });

  it("对外回复显示发送状态", () => {
    h.model = makeModel({
      detail,
      messages: ready([makeEntry({ kind: "reply", from: COORD, to: [{ kind: "external", source: "feishu", name: "小王" }], eventId: "e9", preview: "回你了" })]),
      replyStages: new Map([["e9", { stage: "reply-failed" as const, error: "网断了" }]]),
    });
    render(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("失败")).toHaveAttribute("title", "网断了");
  });

  it("下滑到底部哨兵：有更早的才加载", () => {
    const callbacks: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
    const observed: Element[] = [];
    vi.stubGlobal("IntersectionObserver", class {
      constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) { callbacks.push(cb); }
      observe(el: Element) { observed.push(el); }
      disconnect() {}
    });
    h.model = withData({ nextBefore: 12 });
    render(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(observed.at(-1)).toBe(document.querySelector("[data-feed-scroll]")?.lastElementChild);
    expect(observed.at(-1)?.previousElementSibling).toBe(rows()[rows().length - 1]);
    act(() => callbacks.at(-1)?.([{ isIntersecting: true }]));
    expect(h.actions.loadEarlier).toHaveBeenCalledTimes(1);
    cleanup();
    callbacks.length = 0;
    h.model = withData({ nextBefore: undefined });
    render(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(callbacks).toHaveLength(0);
  });

  it("筛选后连续多页没有匹配，先暂停，再手动继续查找", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("IntersectionObserver", class {
      constructor(private cb: (entries: Array<{ isIntersecting: boolean }>) => void) {}
      observe() { this.cb([{ isIntersecting: true }]); }
      disconnect() {}
    });
    const page = (nextBefore: number) => withData({
      messages: ready([makeEntry({ kind: "agent", from: COORD, to: [agent("fe")], at: iso(20 - nextBefore) })]),
      nextBefore,
    });
    h.model = page(20);
    const panel = () => <ActivityPanel spaceId={SPACE_ID} tabKey="be" />;
    const { rerender } = render(panel());
    for (let cursor = 19; cursor >= 8; cursor--) {
      await act(async () => { h.model = page(cursor); rerender(panel()); });
    }
    expect(h.actions.loadEarlier).toHaveBeenCalledTimes(12);
    expect(rows()).toHaveLength(0);
    expect(screen.queryByText("没有和它有关的。")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "加载更早的动态" }));
    expect(h.actions.loadEarlier).toHaveBeenCalledTimes(13);
  });

  it("40 人用 +N 搜同头像成员，选到的人进头像栏，Esc 关闭并把焦点还到入口", async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 39 }, (_, i) => makeMember(`agent-${i}`, {
      name: i === 38 ? "杭州远程构建与兼容性检查" : i === 37 ? "上海远程构建与兼容性检查" : `开发 ${i}`,
    }));
    h.model = makeModel({ detail: makeDetail(many), messages: ready([
      makeEntry({ kind: "agent", from: agent("agent-38"), to: [COORD], preview: "杭州的结果" }),
    ]) });
    render(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    const more = screen.getByRole("button", { name: /搜索全部成员/ });
    expect(more).toHaveTextContent(`+${40 - document.querySelectorAll("[data-filter-chip]").length}`);
    await user.click(more);
    await user.type(screen.getByRole("textbox", { name: "搜索成员" }), "远程");
    expect(within(screen.getByRole("dialog")).getAllByRole("button", { name: /远程构建/ })).toHaveLength(2);
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await vi.waitFor(() => expect(more).toHaveFocus());
    expect(screen.getByRole("button", { name: /^杭州远程构建与兼容性检查$/ })).toHaveAttribute("aria-pressed", "true");
    expect(rows()).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "协调 Agent" }));
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent("杭州的结果");
    await user.click(more);
    await user.click(screen.getByRole("button", { name: "清除筛选" }));
    await user.click(screen.getByRole("button", { name: "完成" }));
    expect(rows()).toHaveLength(40);
  });

  it("在成员范围内搜索正文和任务号，关闭后保留选中成员", async () => {
    const user = userEvent.setup();
    render(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    await user.click(screen.getByRole("button", { name: "前端" }));
    await user.click(screen.getByRole("button", { name: "搜索动态" }));
    const input = screen.getByRole("textbox", { name: "搜索当前动态" });
    await user.type(input, "T1");
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent("登录页");
    await user.clear(input);
    await user.type(input, "有人发来");
    expect(screen.getByText("没有匹配的动态。")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "前端" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("登录页做完了")).toBeInTheDocument();
  });

  it("只展示已读的时间段，旧页和加入记录接在下方，完整后才显示最终条数", () => {
    const recent = makeEntry({ kind: "agent", from: COORD, to: [agent("fe")], at: iso(2) });
    const old = makeEntry({ kind: "agent", from: COORD, to: [agent("fe")], at: iso(60) });
    h.model = withData({ nextBefore: 12, messages: ready([recent]) });
    const { rerender } = render(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("1+ 条")).toBeInTheDocument();
    expect(rows()).toHaveLength(1);
    h.model = withData({ messages: ready([old, recent]) });
    rerender(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("6 条")).toBeInTheDocument();
    expect(Array.from(rows()).map((e) => e.getAttribute("data-feed-row"))).toEqual([
      `msg:${recent.id}`, `msg:${old.id}`, "notice:N1", "task:T1", "join:fe", "join:be",
    ]);
  });

  it("暂时无匹配不能报空，翻页失败停止自动加载，手动重试", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("IntersectionObserver", undefined);
    h.model = withData({ nextBefore: 12 });
    h.actions.loadEarlier.mockResolvedValueOnce(false);
    render(<ActivityPanel spaceId={SPACE_ID} tabKey="be" />);
    expect(screen.queryByText("没有和它有关的。")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "加载更早的动态" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("更早的动态读取失败");
    expect(h.actions.loadEarlier).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(h.actions.loadEarlier).toHaveBeenCalledTimes(2);
  });

  it("读旧消息时按原首行的位移补偿滚动，点新动态回顶，切换成员也回顶", async () => {
    const user = userEvent.setup();
    const first = makeEntry({ kind: "agent", from: COORD, to: [agent("fe")], at: iso(3) });
    const next = makeEntry({ kind: "agent", from: agent("fe"), to: [COORD], at: iso(1) });
    h.model = withData({ messages: ready([first]) });
    const { rerender } = render(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    const scroller = document.querySelector("[data-feed-scroll]") as HTMLElement;
    scroller.scrollTop = 201;
    Object.defineProperty(rows()[0], "offsetTop", { value: 58 });
    h.model = withData({ messages: ready([first, next]) });
    rerender(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(scroller.scrollTop).toBe(259);
    await user.click(screen.getByRole("button", { name: /1 条新动态/ }));
    expect(scroller.scrollTop).toBe(0);
    scroller.scrollTop = 120;
    await user.click(screen.getByRole("button", { name: "前端" }));
    expect(scroller.scrollTop).toBe(0);
  });

  it("已归档：照常显示动态（右栏可用，只是没有写入口）", () => {
    h.model = withData({ detail: makeDetail([makeMember("fe", { name: "前端", status: "halted" })], "archived") });
    render(<ActivityPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);
    expect(screen.getByText("去做登录页")).toBeInTheDocument();
  });
});
