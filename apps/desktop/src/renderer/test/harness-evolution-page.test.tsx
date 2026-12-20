import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EvolutionEditSummary, EvolutionOverview } from "@actspace/shared";
import { HarnessEvolutionPage } from "../components/harness-evolution/HarnessEvolutionPage";
import { MOCK_EVOLUTION_EDITS, mockHarnessEvolution, mockHarnessEvolutionV3 } from "../mock/harness-evolution-fixture";
import { setupBridge, type BridgeOverrides } from "./helpers/bridge";

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => { vi.useRealTimers(); });

const user = () => userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/** 示例服务，加上对 decide / retry / runNow 等的调用记录；`extra` 再覆盖。 */
function install(options: Parameters<typeof mockHarnessEvolution>[0] = {}, extra: BridgeOverrides = {}) {
  const base = mockHarnessEvolution(options);
  const spies = {
    decide: vi.fn(base["harnessEvolution.decide"]),
    retry: vi.fn(base["harnessEvolution.retry"]),
    runNow: vi.fn(base["harnessEvolution.runNow"] as () => Promise<{ started: true; runId: string } | { started: false; reason: "already-running"; message: string }>),
    stop: vi.fn(base["harnessEvolution.stop"]),
    listEdits: vi.fn(base["harnessEvolution.listEdits"]),
    getEdit: vi.fn(base["harnessEvolution.getEdit"]),
  };
  const handle = setupBridge({
    ...base,
    "harnessEvolution.decide": spies.decide,
    "harnessEvolution.retry": spies.retry,
    "harnessEvolution.runNow": spies.runNow,
    "harnessEvolution.stop": spies.stop,
    "harnessEvolution.listEdits": spies.listEdits,
    "harnessEvolution.getEdit": spies.getEdit,
    ...extra,
  });
  return { handle, ...spies };
}

const QUIET = "bash 输出太长时，只留开头和结尾";
const pendingList = () => screen.getByRole("list", { name: "待审核的修改" });
const titleButton = (title: string) => within(pendingList()).getByText(title).closest("button")!;

async function renderPage(onOpenSession?: (id: string) => void, onOpenSettings?: () => void) {
  const view = render(<HarnessEvolutionPage onOpenSession={onOpenSession} onOpenSettings={onOpenSettings} />);
  await screen.findByRole("list", { name: "待审核的修改" });
  return view;
}

describe("待审核列表", () => {
  it("每条两行：单行截断的标题加「改的是谁」，列表上没有原因，页面没有副标题", async () => {
    install();
    await renderPage();
    expect(screen.getByRole("heading", { name: "Harness 自进化" })).toBeInTheDocument();
    const items = within(pendingList()).getAllByRole("listitem");
    expect(items).toHaveLength(4);
    expect(within(pendingList()).queryByText("bash 输出占了 34% 的上下文，9 个会话因此被迫压缩。")).toBeNull();
    expect(screen.queryByText(/批准了才生效/)).toBeNull();
    const title = within(items[0]!).getByText(QUIET);
    expect(title).toHaveClass("truncate");
    expect(title).toHaveAttribute("title", QUIET);
    expect(within(items[0]!).getByText("底座")).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("main", { name: "修改详情" })).toBeNull();
  });

  it("拒绝：进详情页，理由行在页内，Enter 提交，回列表，5 秒后带理由发给 Host", async () => {
    const { decide } = install();
    const u = user();
    await renderPage();
    await u.click(screen.getByRole("button", { name: `拒绝 ${QUIET}` }));
    const detail = await screen.findByRole("main", { name: "修改详情" });
    expect(screen.queryByRole("dialog")).toBeNull();
    const reason = within(detail).getByRole("textbox", { name: `拒绝 ${QUIET} 的理由` });
    expect(reason).toHaveFocus();
    await u.type(reason, "不要替我改");
    await u.keyboard("{Enter}");
    expect(screen.queryByRole("main", { name: "修改详情" })).toBeNull();
    expect(screen.getByText("已拒绝")).toBeInTheDocument();
    expect(decide).not.toHaveBeenCalled();
    await advance(5000);
    expect(decide).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledWith({ id: "quiet-bash", decision: "reject", reason: "不要替我改" });
  });

  it("理由行：Escape 只取消理由行，留在详情页，焦点回到「拒绝」；什么都不发", async () => {
    const { decide } = install();
    const u = user();
    await renderPage();
    await u.click(screen.getByRole("button", { name: `拒绝 ${QUIET}` }));
    const detail = await screen.findByRole("main", { name: "修改详情" });
    await u.keyboard("{Escape}");
    expect(screen.queryByRole("textbox", { name: /的理由/ })).toBeNull();
    expect(screen.getByRole("main", { name: "修改详情" })).toBeInTheDocument();
    expect(within(detail).getByRole("button", { name: `拒绝 ${QUIET}` })).toHaveFocus();
    await advance(6000);
    expect(decide).not.toHaveBeenCalled();
    await u.keyboard("{Escape}");
    expect(screen.queryByRole("main", { name: "修改详情" })).toBeNull();
    expect(decide).not.toHaveBeenCalled();
  });
});

describe("详情页", () => {
  const detailMain = () => screen.getByRole("main", { name: "修改详情" });
  const sectionLabels = () => within(detailMain()).getAllByRole("region").map((node) => node.getAttribute("aria-label"));

  it("点标题进详情页：顶栏「‹ Harness 自进化」加决定按钮，大标题，一行小字，依次是原因、依据、评估、改了什么", async () => {
    install();
    const u = user();
    await renderPage();
    await u.click(titleButton(QUIET));
    const detail = await screen.findByRole("main", { name: "修改详情" });
    expect(screen.queryByRole("list", { name: "待审核的修改" })).toBeNull();
    expect(within(detail).getByRole("button", { name: "返回 Harness 自进化" })).toBeInTheDocument();
    expect(within(detail).getByRole("heading", { level: 1, name: QUIET })).toBeInTheDocument();
    expect(within(detail).getAllByText(QUIET)).toHaveLength(1);
    expect(within(detail).getByText("Harness 工程师提出")).toBeInTheDocument();
    expect(within(detail).getByRole("button", { name: `拒绝 ${QUIET}` })).toBeInTheDocument();
    expect(within(detail).getByRole("button", { name: `批准 ${QUIET}` })).toBeInTheDocument();
    await within(detail).findByRole("region", { name: "改了什么" });
    expect(sectionLabels()).toEqual(["原因", "依据", "评估", "改了什么"]);
    expect(within(detail).getByText("bash 输出占了 34% 的上下文，9 个会话因此被迫压缩。")).toBeInTheDocument();
    expect(within(detail).getByText("近 7 天，bash 输出占上下文的 34%，是所有工具里最多的。")).toBeInTheDocument();
    expect(within(detail).getByText("评估通过，多做对 2 次")).toBeInTheDocument();
    expect(within(detail).getByText("12 / 20")).toBeInTheDocument();
    await u.click(within(detail).getByRole("button", { name: "每道题" }));
    expect(within(detail).getByText("sqlite-with-gcov")).toBeInTheDocument();
    expect(within(detail).getByText("替换内置插件 core.shell")).toBeInTheDocument();
    expect(within(detail).getByText("空闲后生效")).toBeInTheDocument();
    await u.click(within(detail).getByRole("button", { name: /bundles\/quiet-bash\/plugins\/shell\/output\.ts/ }));
    expect(within(detail).getByText(/lines\.length <= 200/)).toBeInTheDocument();
  });

  it("返回箭头和 Esc 都回列表，焦点回到那一行的标题", async () => {
    install();
    const u = user();
    await renderPage();
    await u.click(titleButton(QUIET));
    await screen.findByRole("main", { name: "修改详情" });
    await u.click(screen.getByRole("button", { name: "返回 Harness 自进化" }));
    expect(await screen.findByRole("list", { name: "待审核的修改" })).toBeInTheDocument();
    expect(titleButton(QUIET)).toHaveFocus();

    await u.click(titleButton(QUIET));
    await screen.findByRole("main", { name: "修改详情" });
    await u.keyboard("{Escape}");
    expect(await screen.findByRole("list", { name: "待审核的修改" })).toBeInTheDocument();
    expect(titleButton(QUIET)).toHaveFocus();
  });

  it("评估不到和未评估各有自己的话；依据里的会话链接用已有的打开会话", async () => {
    install();
    const onOpenSession = vi.fn();
    const u = user();
    await renderPage(onOpenSession);
    await u.click(titleButton("会话空闲 10 分钟后，提前压缩上下文"));
    expect(await screen.findByText("评估在容器里跑命令行版本，Host 插件的改动跑不到，所以没有评估结果。你可以照常批准。")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "返回 Harness 自进化" }));
    await u.click(titleButton("停用旧的网页搜索插件"));
    expect(await screen.findByText("未评估")).toBeInTheDocument();
    expect(screen.getByText("没有装好 Docker，所以没有评估。")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "返回 Harness 自进化" }));

    await u.click(titleButton(QUIET));
    await u.click(await screen.findByRole("button", { name: /修复登录回调/ }));
    expect(onOpenSession).toHaveBeenCalledWith("mock-session-login");
  });

  it("顶栏的「批准」：回列表，那一行写结果，5 秒内可以撤销，过了 5 秒才发给 Host", async () => {
    const { decide } = install();
    const u = user();
    await renderPage();
    await u.click(titleButton(QUIET));
    await screen.findByRole("main", { name: "修改详情" });
    await u.click(screen.getByRole("button", { name: `批准 ${QUIET}` }));
    expect(screen.queryByRole("main", { name: "修改详情" })).toBeNull();
    expect(screen.getByText("· 空闲后生效")).toBeInTheDocument();
    expect(decide).not.toHaveBeenCalled();
    await u.click(screen.getByRole("button", { name: `撤销 ${QUIET}` }));
    await advance(6000);
    expect(decide).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: `批准 ${QUIET}` })).toBeInTheDocument();
  });

  it("会长出新 Agent 的修改：列表和顶栏都是「批准并起名」，名字行在页内，Enter 提交", async () => {
    const edits = MOCK_EVOLUTION_EDITS.map((edit) => edit.id === "quiet-bash" ? { ...edit, createsAgent: true, agentName: "日志助手" } : edit);
    const { decide } = install({ edits });
    const u = user();
    await renderPage();
    expect(screen.queryByRole("button", { name: `批准 ${QUIET}` })).toBeNull();
    await u.click(screen.getByRole("button", { name: `批准并起名 ${QUIET}` }));
    const detail = await screen.findByRole("main", { name: "修改详情" });
    expect(screen.queryByRole("dialog")).toBeNull();
    const name = within(detail).getByRole("textbox", { name: "新 Agent 的名字" });
    expect(name).toHaveFocus();
    expect(name).toHaveValue("日志助手");
    expect(within(detail).queryByRole("button", { name: `批准并起名 ${QUIET}` })).toBeNull();
    await u.keyboard("{Escape}");
    expect(within(screen.getByRole("main", { name: "修改详情" })).getByRole("button", { name: `批准并起名 ${QUIET}` })).toHaveFocus();
    await u.click(screen.getByRole("button", { name: `批准并起名 ${QUIET}` }));
    await u.keyboard("{Enter}");
    expect(screen.queryByRole("main", { name: "修改详情" })).toBeNull();
    await advance(5000);
    expect(decide).toHaveBeenCalledWith({ id: "quiet-bash", decision: "approve", agentName: "日志助手" });
  });

  it("这条修改在别处已经决定：详情页回到列表", async () => {
    let edits: EvolutionEditSummary[] = [
      { id: "a", title: "第一条修改", status: "pending-review" },
      { id: "b", title: "第二条修改", status: "pending-review" },
    ];
    const { handle } = install({}, {
      "harnessEvolution.listEdits": async () => edits,
      "harnessEvolution.overview": async () => ({ state: "idle", pendingReviewCount: edits.length, processingCount: 0 }),
    });
    const u = user();
    await renderPage();
    await u.click(titleButton("第一条修改"));
    await screen.findByRole("main", { name: "修改详情" });
    edits = edits.filter((edit) => edit.id !== "a");
    act(() => handle.emit("harnessEvolutionChanged", { kind: "edit", editId: "a" }));
    expect(await screen.findByRole("list", { name: "待审核的修改" })).toBeInTheDocument();
    expect(screen.queryByRole("main", { name: "修改详情" })).toBeNull();
    expect(screen.queryByText("第一条修改")).toBeNull();
  });

  it("打开着的详情在这条修改变了时重新取", async () => {
    const { handle, getEdit } = install();
    const u = user();
    await renderPage();
    await u.click(titleButton(QUIET));
    await screen.findByRole("region", { name: "改了什么" });
    expect(getEdit).toHaveBeenCalledTimes(1);
    act(() => handle.emit("harnessEvolutionChanged", { kind: "edit", editId: "quiet-bash" }));
    await advance(10);
    expect(getEdit).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("main", { name: "修改详情" })).toBeInTheDocument();
  });
});

describe("5 秒撤销", () => {
  it("5 秒内撤销：什么都没发，那一行回到待审核", async () => {
    const { decide } = install();
    const u = user();
    await renderPage();
    await u.click(screen.getByRole("button", { name: `批准 ${QUIET}` }));
    expect(screen.getByText("· 空闲后生效")).toBeInTheDocument();
    await advance(3000);
    await u.click(screen.getByRole("button", { name: `撤销 ${QUIET}` }));
    await advance(10_000);
    expect(decide).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: `批准 ${QUIET}` })).toBeInTheDocument();
  });

  it("过了 5 秒只发一次，那一行留在原处写结果，撤销没有了", async () => {
    const { decide } = install();
    const u = user();
    await renderPage();
    await u.click(screen.getByRole("button", { name: "批准 读文件找不到路径时，提示相近的文件名" }));
    await advance(4900);
    expect(decide).not.toHaveBeenCalled();
    await advance(200);
    await advance(10_000);
    expect(decide).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledWith({ id: "read-path-hint", decision: "approve" });
    const items = within(pendingList()).getAllByRole("listitem");
    expect(items).toHaveLength(4);
    expect(within(items[1]!).getByText("读文件找不到路径时，提示相近的文件名")).toBeInTheDocument();
    expect(within(items[1]!).getByText("· 已生效")).toBeInTheDocument();
    expect(within(items[1]!).queryByRole("button", { name: /撤销/ })).toBeNull();
  });

  it("结果文字永远一行：不收缩、不换行，标题先截断", async () => {
    install();
    const u = user();
    await renderPage();
    await u.click(screen.getByRole("button", { name: "批准 读文件找不到路径时，提示相近的文件名" }));
    await advance(5100);
    const item = within(pendingList()).getAllByRole("listitem")[1]!;
    const result = within(item).getByText("· 已生效");
    expect(result).toHaveClass("shrink-0", "whitespace-nowrap");
    expect(within(item).getByText("读文件找不到路径时，提示相近的文件名")).toHaveClass("truncate");
  });

  it("离开页面时还没发的决定立刻发出去", async () => {
    const { decide } = install();
    const u = user();
    const view = await renderPage();
    await u.click(screen.getByRole("button", { name: `批准 ${QUIET}` }));
    expect(decide).not.toHaveBeenCalled();
    view.unmount();
    expect(decide).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledWith({ id: "quiet-bash", decision: "approve" });
    await advance(10_000);
    expect(decide).toHaveBeenCalledTimes(1);
  });

  it("关闭窗口时也立刻发出去", async () => {
    const { decide } = install();
    const u = user();
    await renderPage();
    await u.click(screen.getByRole("button", { name: `批准 ${QUIET}` }));
    await act(async () => { window.dispatchEvent(new Event("beforeunload")); });
    expect(decide).toHaveBeenCalledTimes(1);
  });

  it("发送失败：写原因，可以重试", async () => {
    const decide = vi.fn()
      .mockRejectedValueOnce(new Error("Error invoking remote method 'x': Error: Harness 还没有启动"))
      .mockResolvedValue({ outcome: "approved", effective: "idle", applied: false });
    install({}, { "harnessEvolution.decide": decide });
    const u = user();
    await renderPage();
    await u.click(screen.getByRole("button", { name: `批准 ${QUIET}` }));
    await advance(5000);
    expect(screen.getByText("· 没有发出去：Harness 还没有启动")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: `重试 ${QUIET}` }));
    await advance(10);
    expect(decide).toHaveBeenCalledTimes(2);
    expect(screen.getByText("· 空闲后生效")).toBeInTheDocument();
  });
});

describe("处理中", () => {
  async function openProcessing() {
    const u = user();
    await renderPage();
    await u.click(screen.getByRole("button", { name: "还有 4 个在处理中" }));
    return { u, section: screen.getByRole("region", { name: "处理中的修改" }) };
  }

  it("默认收起；四种状态各自的文字和按钮", async () => {
    install();
    const u = user();
    await renderPage();
    expect(screen.queryByText("评估中")).toBeNull();
    await u.click(screen.getByRole("button", { name: "还有 4 个在处理中" }));
    const section = screen.getByRole("region", { name: "处理中的修改" });
    const row = (title: string) => within(section).getByText(title).closest("div.flex") as HTMLElement;

    const evaluating = row("长任务每 10 步核对一次待办");
    expect(within(evaluating).getByText("评估中", { selector: "span:not([aria-hidden])" })).toBeInTheDocument();
    expect(within(evaluating).queryByRole("button")).toBeNull();
    expect(within(evaluating).getByText("底座")).toBeInTheDocument();
    expect(within(section).queryByText("超过 30 步的会话里，27% 结束时待办没勾完。")).toBeNull();
    expect(within(section).getByText("长任务每 10 步核对一次待办")).toHaveClass("truncate");

    const approved = row("edit 成功后返回改动处前后 3 行");
    expect(within(approved).getByText("已批准，空闲后生效")).toBeInTheDocument();
    expect(within(approved).queryByRole("button")).toBeNull();

    const needsUpdate = row("grep 默认最多返回 200 条");
    expect(within(needsUpdate).getByText("需要更新")).toBeInTheDocument();
    expect(within(needsUpdate).getByText("和现在的 Harness 有冲突，等 Harness 工程师更新后重新申请。")).toBeInTheDocument();
    expect(within(needsUpdate).getByRole("button", { name: /拒绝/ })).toBeInTheDocument();
    expect(within(needsUpdate).queryByRole("button", { name: /批准/ })).toBeNull();
    expect(within(needsUpdate).queryByRole("button", { name: /重试/ })).toBeNull();

    const failed = row("压缩时保留最近 3 次工具调用的原文");
    expect(within(failed).getByText("生效失败")).toBeInTheDocument();
    expect(within(failed).getByText("加载时出错，旧版本在继续运行。")).toBeInTheDocument();
    expect(within(failed).getByRole("button", { name: /重试/ })).toBeInTheDocument();
    expect(within(failed).getByRole("button", { name: /拒绝/ })).toBeInTheDocument();
  });

  it("需要更新的行点拒绝：理由框提交后调 decide(reject)，重试调用 retry", async () => {
    const { decide, retry } = install();
    const { u, section } = await openProcessing();
    await u.click(within(section).getByRole("button", { name: "拒绝 grep 默认最多返回 200 条" }));
    const reason = within(section).getByRole("textbox", { name: "拒绝 grep 默认最多返回 200 条 的理由" });
    await u.type(reason, "不需要{Enter}");
    expect(decide).toHaveBeenCalledWith({ id: "grep-limit", decision: "reject", reason: "不需要" });
    await u.click(within(section).getByRole("button", { name: "重试 压缩时保留最近 3 次工具调用的原文" }));
    expect(retry).toHaveBeenCalledWith("compact-keep-tools");
  });

  it("重试又失败：行里写原因", async () => {
    install({}, { "harnessEvolution.retry": async () => ({ outcome: "failed", message: "还是加载失败" }) });
    const { u, section } = await openProcessing();
    await u.click(within(section).getByRole("button", { name: /重试/ }));
    expect(await within(section).findByRole("alert")).toHaveTextContent("还是加载失败");
  });
});

describe("处理中：重试失败的原因只显示一次", () => {
  it("重试的原因和行里已有的说明相同时，不再重复一遍", async () => {
    install({}, { "harnessEvolution.retry": async () => ({ outcome: "failed", message: "加载时出错，旧版本在继续运行。" }) });
    const u = user();
    await renderPage();
    await u.click(screen.getByRole("button", { name: /还有 4 个在处理中/ }));
    const section = screen.getByRole("region", { name: "处理中的修改" });
    await u.click(within(section).getByRole("button", { name: /重试/ }));
    await advance(0);
    expect(within(section).getAllByText("加载时出错，旧版本在继续运行。")).toHaveLength(1);
    expect(within(section).queryByRole("alert")).toBeNull();
  });
});

describe("运行卡片", () => {
  const withOverview = (patch: Partial<EvolutionOverview>) => install({ overview: patch });

  it("从没运行过", async () => {
    withOverview({ state: "never-run", lastRunAt: undefined });
    await renderPage();
    const card = screen.getByRole("region", { name: "Harness 工程师" });
    expect(within(card).getByText("还没有运行过")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "立即运行" })).toBeInTheDocument();
  });

  it("空闲：上次运行时间；立即运行调用 runNow", async () => {
    const { runNow } = withOverview({ state: "idle", lastRunAt: new Date().toISOString() });
    const u = user();
    await renderPage();
    const card = screen.getByRole("region", { name: "Harness 工程师" });
    expect(within(card).getByText(/今天 \d\d:\d\d 运行过/)).toBeInTheDocument();
    await u.click(within(card).getByRole("button", { name: "立即运行" }));
    expect(runNow).toHaveBeenCalledTimes(1);
  });

  it("运行中：正在运行和停止", async () => {
    const { stop } = withOverview({ state: "running" });
    const u = user();
    await renderPage();
    const card = screen.getByRole("region", { name: "Harness 工程师" });
    expect(within(card).getAllByText("正在运行").length).toBeGreaterThan(0);
    await u.click(within(card).getByRole("button", { name: "停止" }));
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("上次失败", async () => {
    withOverview({ state: "last-failed", lastRunAt: new Date().toISOString() });
    await renderPage();
    expect(within(screen.getByRole("region", { name: "Harness 工程师" })).getByText(/运行失败/)).toBeInTheDocument();
  });

  it("上次失败且有原因：显示「原因：…」", async () => {
    withOverview({ state: "last-failed", lastRunAt: new Date().toISOString(), lastRunError: "模型 401" });
    await renderPage();
    expect(within(screen.getByRole("region", { name: "Harness 工程师" })).getByText("原因：模型 401")).toBeInTheDocument();
  });

  it("立即运行没有开始：显示 Host 给的原因", async () => {
    install({}, { "harnessEvolution.runNow": async () => ({ started: false, reason: "already-running", message: "已经在运行了。" }) });
    const u = user();
    await renderPage();
    await u.click(screen.getByRole("button", { name: "立即运行" }));
    expect(await screen.findByText("已经在运行了。")).toBeInTheDocument();
  });
});

describe("空状态、Host 不可用和推送刷新", () => {
  it("没有待审核的修改：一句话说明", async () => {
    install({ edits: [] });
    render(<HarnessEvolutionPage />);
    expect(await screen.findByText("没有要你决定的修改")).toBeInTheDocument();
    expect(screen.getByText("Harness 工程师提出修改后，会先评估，再放到这里。")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "待审核的修改" })).toBeNull();
  });

  it("Host 没起来：一句话和重试，起来后的通知让它恢复", async () => {
    let up = false;
    const base = mockHarnessEvolution();
    const handle = setupBridge({
      ...base,
      "harnessEvolution.overview": async () => {
        if (!up) throw new Error("Error invoking remote method 'x': Error: Harness 还没有启动");
        return base["harnessEvolution.overview"]();
      },
    });
    const u = user();
    render(<HarnessEvolutionPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Harness 还没有启动");
    expect(screen.queryByRole("region", { name: "Harness 工程师" })).toBeNull();
    up = true;
    await u.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("list", { name: "待审核的修改" })).toBeInTheDocument();
    up = false;
    act(() => handle.emit("harnessEvolutionChanged", { kind: "run" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Harness 还没有启动");
    up = true;
    act(() => handle.emit("harnessEvolutionChanged", { kind: "run" }));
    expect(await screen.findByRole("list", { name: "待审核的修改" })).toBeInTheDocument();
  });

  it("收到推送就重新取列表和概况", async () => {
    let edits: EvolutionEditSummary[] = [{ id: "a", title: "第一条修改", status: "pending-review" }];
    const { handle } = install({}, {
      "harnessEvolution.listEdits": async () => edits,
      "harnessEvolution.overview": async () => ({ state: "idle", pendingReviewCount: edits.length, processingCount: 0 }),
    });
    await renderPage();
    expect(screen.getByText("第一条修改")).toBeInTheDocument();
    edits = [...edits, { id: "b", title: "第二条修改", status: "pending-review" }];
    act(() => handle.emit("harnessEvolutionChanged", { kind: "edit", editId: "b" }));
    expect(await screen.findByText("第二条修改")).toBeInTheDocument();
  });
});

describe("历史和菜单", () => {
  it("历史：按天分组，主动修改的会话可以点开，返回回到待审核", async () => {
    install();
    const onOpenSession = vi.fn();
    const u = user();
    await renderPage(onOpenSession);
    await u.click(screen.getByRole("button", { name: "历史" }));
    expect(await screen.findByRole("heading", { name: "自进化历史" })).toBeInTheDocument();
    expect(screen.queryByText("主动和被动的修改都在这里。")).toBeNull();
    expect(screen.queryByRole("button", { name: "返回" })).toBeNull();
    expect(screen.getByRole("region", { name: "今天" })).toBeInTheDocument();
    expect(screen.getByText("Harness 工程师 · 你的理由：不要替我提交代码")).toBeInTheDocument();
    expect(screen.getByText("Harness 工程师 · 放弃原因：评估里 3 道题变差，改法不对")).toBeInTheDocument();
    expect(screen.getByText("已放弃")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "算一下项目周期" }));
    expect(onOpenSession).toHaveBeenCalledWith("mock-session-cycle");
    expect(screen.getByText("大文件默认只读前 400 行")).toHaveAttribute("title", "大文件默认只读前 400 行");
    expect(screen.getByText("大文件默认只读前 400 行")).toHaveClass("truncate");
    await u.click(screen.getByRole("button", { name: "返回 Harness 自进化" }));
    expect(await screen.findByRole("list", { name: "待审核的修改" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Harness 自进化" })).toBeInTheDocument();
  });

  it("⋯ 菜单：查看上次运行的轨迹、下次自动运行", async () => {
    install();
    const onOpenSession = vi.fn();
    const u = user();
    await renderPage(onOpenSession);
    await u.click(screen.getByRole("button", { name: "更多" }));
    expect(await screen.findByText(/^下次自动运行：/)).toBeInTheDocument();
    await u.click(screen.getByRole("menuitem", { name: "查看上次运行的轨迹" }));
    await advance(10);
    expect(onOpenSession).toHaveBeenCalledWith("mock-run-session");
  });

  it("没有运行记录时，轨迹入口说一句话", async () => {
    install({}, { "harnessEvolution.lastRunSession": async () => null });
    const u = user();
    await renderPage(vi.fn());
    await u.click(screen.getByRole("button", { name: "更多" }));
    await u.click(await screen.findByRole("menuitem", { name: "查看上次运行的轨迹" }));
    expect(await screen.findByText("还没有运行记录。")).toBeInTheDocument();
  });

  it("⋯ 菜单里点「设置」会调用 onOpenSettings，页面上不会弹出设置弹窗", async () => {
    install();
    const onOpenSettings = vi.fn();
    const u = user();
    await renderPage(undefined, onOpenSettings);
    await u.click(screen.getByRole("button", { name: "更多" }));
    expect(screen.queryByRole("menuitem", { name: /^运行/ })).toBeNull();
    await u.click(await screen.findByRole("menuitem", { name: "设置" }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});


describe("V3：上下文自进化", () => {
  const READ_HINTS = "读大文件时先用 offset / limit 分段读";
  const SLIM = "精简系统提示里的身份说明";
  const TUNE = "补分段读的说明，删掉一句身份提示，并带上评审 Skill";
  const installV3 = (options: Parameters<typeof mockHarnessEvolutionV3>[0] = {}) => setupBridge(mockHarnessEvolutionV3(options));
  const item = (title: string) => within(pendingList()).getByText(title).closest("[role=listitem]") as HTMLElement;
  const openDetail = async (u: ReturnType<typeof user>, title: string) => {
    await u.click(titleButton(title));
    return within(await screen.findByRole("main", { name: "修改详情" }));
  };
  const sections = (detail: { getAllByRole: (role: string) => HTMLElement[] }) => detail.getAllByRole("region").map((node) => node.getAttribute("aria-label"));

  it("待审核里的每一条在标题下面写改动种类（文字，不是标签），历史里在来源后面", async () => {
    installV3();
    const u = user();
    await renderPage();
    expect(item(READ_HINTS)).toHaveTextContent("底座·上下文");
    expect(item("bash 输出太长时，只留开头和结尾")).toHaveTextContent("底座·工具插件");
    expect(item("新写 date_diff 工具，并给它补一句使用说明")).toHaveTextContent("底座·工具插件、上下文");
    expect(within(pendingList()).queryByTestId("kind-pills")).toBeNull();

    await u.click(screen.getByRole("button", { name: "历史" }));
    await screen.findByRole("heading", { name: "自进化历史" });
    expect(screen.getAllByTestId("kind-pills").length).toBeGreaterThanOrEqual(4);
    expect(screen.getByText("压缩摘要里写明改过的文件路径").parentElement).toHaveTextContent("上下文");
  });

  it("处理中：V3 示例里有评估中和需要更新两条，需要更新的有拒绝、没有批准", async () => {
    installV3();
    const u = user();
    await renderPage();
    await u.click(screen.getByRole("button", { name: "还有 2 个在处理中" }));
    const section = screen.getByRole("region", { name: "处理中的修改" });
    const row = (title: string) => within(section).getByText(title).closest("div.flex") as HTMLElement;
    expect(within(row("长任务每 10 步核对一次待办")).getByText("评估中", { selector: "span:not([aria-hidden])" })).toBeInTheDocument();
    const needsUpdate = row("整理 grep 工具的使用说明，去掉重复的两句");
    expect(within(needsUpdate).getByText("需要更新")).toBeInTheDocument();
    expect(within(needsUpdate).getByText("和现在的 tool/grep/description 有冲突，等 Harness 工程师更新后重新申请。")).toBeInTheDocument();
    expect(within(needsUpdate).getByRole("button", { name: /拒绝/ })).toBeInTheDocument();
    expect(within(needsUpdate).queryByRole("button", { name: /批准/ })).toBeNull();
    expect(within(needsUpdate).queryByRole("button", { name: /重试/ })).toBeNull();
  });

  it("旧数据没有 kinds 时，列表第二行只有「改的是谁」", async () => {
    install();
    await renderPage();
    expect(within(pendingList()).getAllByRole("listitem")[0]).not.toHaveTextContent("·");
  });

  it("回放一节只在有回放时出现：回放了的、没回放的各一条；没有回放的修改没有这一节", async () => {
    installV3();
    const u = user();
    await renderPage();
    let detail = await openDetail(u, READ_HINTS);
    await detail.findByRole("region", { name: "改了什么" });
    expect(sections(detail)).toEqual(["原因", "依据", "评估", "回放", "改了什么"]);
    expect(detail.getByText("3 个会话：2 个有改善，1 个没看出区别", { exact: false })).toBeInTheDocument();
    const sessions = detail.getAllByTestId("replay-session");
    expect(sessions).toHaveLength(3);
    expect(within(sessions[0]!).getByText("有改善")).toBeInTheDocument();
    expect(within(sessions[1]!).getByText(/原会话用 claude-opus-5-5/)).toBeInTheDocument();
    expect(within(sessions[0]!).getByRole("button", { name: "复制现在的轨迹路径" })).toBeInTheDocument();
    expect(detail.getByText("只回放每个会话的第一条消息，用的是现在的工作区；结果只作参考，不影响批准。")).toBeInTheDocument();

    await u.click(screen.getByRole("button", { name: "返回 Harness 自进化" }));
    detail = await openDetail(u, "bash 输出太长时，只留开头和结尾");
    await detail.findByRole("region", { name: "改了什么" });
    expect(sections(detail)).toEqual(["原因", "依据", "评估", "改了什么"]);
  });

  it("没回放的修改：回放一节写明原因，并说修改照常等你决定", async () => {
    installV3();
    const u = user();
    await renderPage();
    const detail = await openDetail(u, SLIM);
    expect(await detail.findByText("修改照常等你决定。", { exact: false })).toBeInTheDocument();
    expect(detail.queryByTestId("replay-session")).toBeNull();
  });

  it("有变差的会话时，汇总里写出来；带附件跳过的写未回放", async () => {
    installV3();
    const u = user();
    await renderPage();
    const detail = await openDetail(u, TUNE);
    expect(await detail.findByText("3 个会话：0 个有改善，1 个没看出区别，1 个变差，1 个没有结论", { exact: false })).toBeInTheDocument();
    const sessions = detail.getAllByTestId("replay-session");
    expect(within(sessions[0]!).getByText("变差")).toBeInTheDocument();
    expect(within(sessions[2]!).getByText("未回放")).toBeInTheDocument();
  });

  it("改了什么：上下文改动成组，点开是按行的差异，常驻写出变化和批准后的用量", async () => {
    installV3();
    const u = user();
    await renderPage();
    await openDetail(u, TUNE);
    const group = await screen.findByTestId("context-changes");
    expect(within(group).getByText(/4 个文本条目/)).toBeInTheDocument();
    expect(group).toHaveTextContent(/常驻 [+\u2212][\d,]+ 字符 · 批准后/);
    expect(within(group).getByText("新增")).toBeInTheDocument();
    expect(document.querySelector(".diff-line")).toBeNull();
    await u.click(within(group).getAllByRole("button")[0]!);
    expect(document.querySelectorAll(".diff-line").length).toBeGreaterThan(0);
  });

  it("运行卡片：一条常驻用量行，三条提醒各占一行，包名跟在后面", async () => {
    installV3({ reminders: "three" });
    await renderPage();
    const card = screen.getByRole("region", { name: "Harness 工程师" });
    expect(within(card).getByText("常驻文本")).toBeInTheDocument();
    expect(within(card).getByText("2,140 / 8,000 字符")).toBeInTheDocument();
    expect(within(card).getByRole("img", { name: "常驻文本已用 27%" })).toBeInTheDocument();
    expect(within(card).getByText("system/core/identity")).toBeInTheDocument();
    expect(within(card).getByText(/的覆盖已停用：你改过自己的 AGENTS\.md/)).toBeInTheDocument();
    expect(within(card).getByText("· team-rules")).toBeInTheDocument();
    expect(within(card).getByText("下次运行时，Harness 工程师会处理这些提醒。")).toBeInTheDocument();
  });

  it("没有提醒时只有常驻用量行；净减少不画进度条", async () => {
    installV3({ reminders: "none", resident: "negative" });
    await renderPage();
    const card = screen.getByRole("region", { name: "Harness 工程师" });
    expect(within(card).getByText("净减少 320 字符")).toBeInTheDocument();
    expect(within(card).queryByRole("img")).toBeNull();
    expect(within(card).queryByText("下次运行时，Harness 工程师会处理这些提醒。")).toBeNull();
  });

  it("旧 Host 没有常驻和提醒字段时，运行卡片不多出这两行", async () => {
    install();
    await renderPage();
    const card = screen.getByRole("region", { name: "Harness 工程师" });
    expect(within(card).queryByText("常驻文本")).toBeNull();
  });
});
