import { act, cleanup, render, renderHook, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpaceStats } from "@actspace/shared";
import type { SpaceModel } from "../components/space/model/space-store";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { StatsPanel } from "../components/space/panel/StatsPanel";
import { STATS_REFRESH_MIN_MS, useSpaceStats } from "../components/space/panel/use-space-stats";
import { SPACE_ID, makeDetail, makeMember, makeModel } from "./space-panel-fixtures";
import { makeEmptyStats, makeStats, usage } from "./space-stats-fixtures";

const h = vi.hoisted(() => ({
  model: null as unknown as SpaceModel,
  actions: { retry: vi.fn() },
  stats: vi.fn(async (_spaceId: string): Promise<SpaceStats> => { throw new Error("未设置"); }),
}));
vi.mock("../components/space/model/space-store-registry", () => ({
  useSpaceModel: () => h.model,
  useSpaceStoreActions: () => h.actions,
}));
vi.mock("../api/spaces", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api/spaces")>()), getSpaceStats: h.stats }));
vi.mock("../api/subscriptions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/subscriptions")>()),
  listSubscriptionSources: vi.fn(async () => [{ kind: "feishu", displayName: "飞书" }, { kind: "schedule", displayName: "定时" }]),
}));

const renderPanel = () => render(<StatsPanel spaceId={SPACE_ID} tabKey={COORD_TAB} />);

beforeEach(() => {
  h.model = makeModel({ detail: makeDetail([makeMember("fe", { name: "前端" })]) });
  h.actions.retry.mockClear();
  h.stats.mockReset();
  h.stats.mockResolvedValue(makeStats());
});
afterEach(() => cleanup());

const section = (title: string): HTMLElement => screen.getByRole("heading", { name: title }).closest("section")!;

describe("StatsPanel", () => {
  it("第一次读的时候整块写加载中，读到了画出各块", async () => {
    renderPanel();
    expect(screen.getByText("加载中…")).toBeInTheDocument();
    expect(await screen.findByText("按 Agent")).toBeInTheDocument();
    expect(h.stats).toHaveBeenCalledTimes(1);
    expect(h.stats).toHaveBeenCalledWith(SPACE_ID);
    expect(screen.queryByText("加载中…")).toBeNull();
  });

  it("四个总数、按 Agent（已移出的写「已移出」）、消息往来（来源写显示名）", async () => {
    renderPanel();
    await screen.findByText("按 Agent");
    const tile = (key: string) => document.querySelector(`[data-stats-tile="${key}"]`)!;
    expect(tile("cost").textContent).toContain("$18.42");
    expect(tile("tokens").textContent).toContain("2.3M");
    expect(tile("tokens").textContent).toContain("缓存命中 75%");
    expect(tile("busy").textContent).toContain("3.2 时");
    expect(tile("runs").textContent).toContain("46");
    expect(tile("runs").textContent).toContain("失败 3");

    const gone = document.querySelector('[data-stats-agent="gone"]')!;
    expect(within(gone as HTMLElement).getByText("已走的人").className).toContain("text-text-faint");
    expect(within(gone as HTMLElement).getByText("已移出")).toBeInTheDocument();
    expect(within(document.querySelector('[data-stats-agent="fe"]') as HTMLElement).getByText("$7.85")).toBeInTheDocument();
    expect(document.querySelector('[data-stats-agent="coordinator"]')).not.toBeNull();

    const messages = section("消息往来");
    expect(within(messages).getByText("24 条")).toBeInTheDocument();
    expect(within(messages).getByText("其中交结果 18")).toBeInTheDocument();
    expect(await within(messages).findByText("飞书 4 · 定时 2")).toBeInTheDocument();
  });

  it("看板任务：右边写件数和平均用时，图例不含 0 的状态，没留名字的已移出成员合并一行", async () => {
    renderPanel();
    await screen.findByText("按 Agent");
    const board = section("看板任务");
    expect(within(board).getByText("12 件 · 平均 42.0 分做完")).toBeInTheDocument();
    expect(within(board).getByText("完成 8")).toBeInTheDocument();
    expect(within(board).getByText("在做 2")).toBeInTheDocument();
    expect(within(board).queryByText(/待开始/)).toBeNull();
    expect(within(board).getByText("5 完成 · 1 在做")).toBeInTheDocument();
    expect(within(board).getAllByText("已移出的成员")).toHaveLength(1);
    expect(within(board).getByText("2 完成 · 1 在做")).toBeInTheDocument();
  });

  it("工具、模型：标题右边的汇总，工具最多 4 行，模型按给的顺序", async () => {
    renderPanel();
    await screen.findByText("按 Agent");
    expect(within(section("工具")).getByText("612 次 · 失败 9 · 等审批 14.0 分")).toBeInTheDocument();
    expect(document.querySelectorAll('[data-stats-bar="tool"]')).toHaveLength(4);
    const models = Array.from(document.querySelectorAll('[data-stats-bar="model"]')).map((row) => row.textContent);
    expect(models).toEqual(["Claude Opus 5.5$15.10", "Claude Sonnet 5.5$3.32"]);
  });

  it("有请求缺定价：花费写「-」，不给偏小的数", async () => {
    h.stats.mockResolvedValue(makeStats({
      totals: { usage: usage({ costUsd: 3.2, unknownCostRequestCount: 2 }), busyMs: 60_000, runs: 5, failedRuns: 0 },
      agents: [{ ...makeStats().agents[0]!, usage: usage({ unknownCostRequestCount: 1 }) }],
      models: [{ model: "自定义模型", requestCount: 4, costUsd: 0.2, unknownCostRequestCount: 2 }],
    }));
    renderPanel();
    await screen.findByText("按 Agent");
    expect(document.querySelector('[data-stats-tile="cost"]')!.textContent).toContain("-");
    expect(document.querySelector('[data-stats-agent="coordinator"] td:nth-child(2)')!.textContent).toBe("-");
    expect(screen.queryByText("$3.20")).toBeNull();
    expect(document.querySelector('[data-stats-bar="model"]')!.textContent).toContain("-");
  });

  it("没有任务：这一块只有小标题和「还没有任务。」，没有横条和图例", async () => {
    h.stats.mockResolvedValue(makeEmptyStats());
    renderPanel();
    await screen.findByText("按 Agent");
    const board = section("看板任务");
    expect(within(board).getByText("还没有任务。")).toBeInTheDocument();
    expect(within(board).queryByRole("img")).toBeNull();
    expect(within(board).queryByText(/件/)).toBeNull();
  });

  it("没有模型数据：「模型」整块不显示", async () => {
    h.stats.mockResolvedValue(makeEmptyStats());
    renderPanel();
    await screen.findByText("按 Agent");
    expect(screen.queryByRole("heading", { name: "模型" })).toBeNull();
  });

  it("新建的 Space：真实的零写 0，没有副行", async () => {
    h.stats.mockResolvedValue(makeEmptyStats());
    renderPanel();
    await screen.findByText("按 Agent");
    expect(Array.from(document.querySelectorAll("[data-stats-tile]")).map((node) => node.querySelector("div:nth-child(2)")?.textContent)).toEqual(["$0.00", "0", "0", "0"]);
    expect(screen.queryByText(/缓存命中|失败/)).toBeNull();
    expect(within(section("消息往来")).getAllByText("0 条")).toHaveLength(4);
    expect(screen.getByText("今天建")).toBeInTheDocument();
  });

  it("已归档的 Space：时间行写建立和归档日期，当年省略年份", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2026, 11, 6, 12));
      h.stats.mockResolvedValue(makeStats({ createdAt: new Date(2026, 11, 4, 8).toISOString(), archivedAt: new Date(2026, 11, 5, 8).toISOString() }));
      h.model = makeModel({ detail: makeDetail([], "archived") });
      renderPanel();
      expect(await screen.findByText("12月4日建 · 12月5日归档")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("已归档的 Space：往年的日期带年份", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2027, 0, 1, 12));
      h.stats.mockResolvedValue(makeStats({ createdAt: new Date(2026, 11, 4, 8).toISOString(), archivedAt: new Date(2026, 11, 5, 8).toISOString() }));
      h.model = makeModel({ detail: makeDetail([], "archived") });
      renderPanel();
      expect(await screen.findByText("2026年12月4日建 · 2026年12月5日归档")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("读失败：写「没读到统计」加「重试」，详情可展开；重试读到后画出内容", async () => {
    const user = userEvent.setup();
    h.stats.mockRejectedValueOnce(new Error("统计库打不开"));
    renderPanel();
    expect(await screen.findByText("没读到统计")).toBeInTheDocument();
    expect(screen.getByText("统计库打不开")).toBeInTheDocument();
    expect(screen.getByText("详情")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("按 Agent")).toBeInTheDocument();
    expect(h.stats).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("没读到统计")).toBeNull();
  });

  it("Space 自己没读到时走面板的统一说明", async () => {
    h.model = makeModel({ phase: "loading", detail: null });
    renderPanel();
    await act(async () => {});
    expect(screen.getByText("加载中…")).toBeInTheDocument();
  });

  it("没有说明小字：不写解释性文案", async () => {
    renderPanel();
    await screen.findByText("按 Agent");
    expect(screen.queryByText(/统计范围|从建立到现在|合计|仅供参考/)).toBeNull();
  });
});

describe("useSpaceStats 重读", () => {
  const first = makeStats();
  const second = makeStats({ totals: { ...first.totals, runs: 47 } });
  const third = makeStats({ totals: { ...first.totals, runs: 48 } });

  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }); });
  afterEach(() => { vi.useRealTimers(); });

  const setup = (load: (id: string) => Promise<SpaceStats>) => renderHook(({ key }) => useSpaceStats(SPACE_ID, key, load), { initialProps: { key: "a" } });
  const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };

  it("打开读一次；有变化最多 5 秒一次，两次读之间的变化合并成一次；重读期间保留旧数", async () => {
    const load = vi.fn<(id: string) => Promise<SpaceStats>>();
    load.mockResolvedValueOnce(first).mockResolvedValueOnce(second).mockResolvedValueOnce(third);
    const view = setup(load);
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    expect(view.result.current.state).toMatchObject({ status: "ready", value: first });

    // 刚读完就有变化：等够 5 秒才重读，中间多次变化只读一次。
    view.rerender({ key: "b" });
    view.rerender({ key: "c" });
    expect(load).toHaveBeenCalledTimes(1);
    expect(view.result.current.state).toMatchObject({ status: "ready", value: first });
    await act(async () => { vi.advanceTimersByTime(STATS_REFRESH_MIN_MS - 100); });
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(200); });
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
    expect(view.result.current.state).toMatchObject({ status: "ready", value: second });

    // 隔了足够久之后的变化立刻读。
    await act(async () => { vi.advanceTimersByTime(STATS_REFRESH_MIN_MS + 1); });
    view.rerender({ key: "d" });
    await flush();
    expect(load).toHaveBeenCalledTimes(3);
    expect(view.result.current.state).toMatchObject({ status: "ready", value: third });
  });

  it("重读失败保留旧数，不变成错误；指纹没变不读", async () => {
    const load = vi.fn<(id: string) => Promise<SpaceStats>>();
    load.mockResolvedValueOnce(first).mockRejectedValueOnce(new Error("暂时读不了"));
    const view = setup(load);
    await flush();
    view.rerender({ key: "a" });
    await act(async () => { vi.advanceTimersByTime(STATS_REFRESH_MIN_MS * 2); });
    expect(load).toHaveBeenCalledTimes(1);
    view.rerender({ key: "b" });
    await act(async () => { vi.advanceTimersByTime(STATS_REFRESH_MIN_MS + 1); });
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
    expect(view.result.current.state).toMatchObject({ status: "ready", value: first });
  });

  it("读的时候又有变化：读完再按节流补读一次；卸载后不再读", async () => {
    let resolveFirst: (value: SpaceStats) => void = () => undefined;
    const load = vi.fn<(id: string) => Promise<SpaceStats>>();
    load.mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; })).mockResolvedValue(second);
    const view = setup(load);
    view.rerender({ key: "b" });
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => { resolveFirst(first); });
    await flush();
    await act(async () => { vi.advanceTimersByTime(STATS_REFRESH_MIN_MS + 1); });
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
    view.rerender({ key: "c" });
    view.unmount();
    await act(async () => { vi.advanceTimersByTime(STATS_REFRESH_MIN_MS * 2); });
    expect(load).toHaveBeenCalledTimes(2);
  });
});
