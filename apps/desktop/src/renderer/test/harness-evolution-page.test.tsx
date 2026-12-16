import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EvolutionEditSummary, EvolutionOverview } from "@actspace/shared";
import { HarnessEvolutionPage } from "../components/harness-evolution/HarnessEvolutionPage";
import { mockHarnessEvolution, mockHarnessEvolutionV3 } from "../mock/harness-evolution-fixture";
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

async function renderPage(onOpenSession?: (id: string) => void) {
  const view = render(<HarnessEvolutionPage onOpenSession={onOpenSession} />);
  await screen.findByRole("list", { name: "待审核的修改" });
  return view;
}

describe("待审核列表", () => {
  it("D1：标题加一句原因，点标题展开三个标签页", async () => {
    install();
    const u = user();
    await renderPage();
    expect(screen.getByRole("heading", { name: "Harness 自进化" })).toBeInTheDocument();
    expect(within(pendingList()).getAllByRole("listitem")).toHaveLength(4);
    expect(within(pendingList()).getByText("bash 输出占了 34% 的上下文，9 个会话因此被迫压缩。")).toBeInTheDocument();
    expect(screen.queryByRole("tablist", { name: "修改详情" })).toBeNull();

    await u.click(titleButton(QUIET));
    const tabs = await screen.findByRole("tablist", { name: "修改详情" });
    expect(within(tabs).getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["依据", "评估", "改了什么"]);
    expect(screen.getByText("近 7 天，bash 输出占上下文的 34%，是所有工具里最多的。")).toBeInTheDocument();

    await u.click(within(tabs).getByRole("tab", { name: "评估" }));
    expect(screen.getByText("评估通过，多做对 2 次")).toBeInTheDocument();
    expect(screen.getByText("12 / 20")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "每道题" }));
    expect(screen.getByText("sqlite-with-gcov")).toBeInTheDocument();

    await u.click(within(tabs).getByRole("tab", { name: "改了什么" }));
    expect(screen.getByText("替换内置插件 core.shell")).toBeInTheDocument();
    expect(screen.getByText("空闲后生效")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: /bundles\/quiet-bash\/plugins\/shell\/output\.ts/ }));
    expect(screen.getByText(/lines\.length <= 200/)).toBeInTheDocument();

    await u.click(titleButton(QUIET));
    expect(screen.queryByRole("tablist", { name: "修改详情" })).toBeNull();
  });

  it("评估不到和未评估各有自己的话；依据里的会话链接用已有的打开会话", async () => {
    install();
    const onOpenSession = vi.fn();
    const u = user();
    await renderPage(onOpenSession);
    await u.click(titleButton("会话空闲 10 分钟后，提前压缩上下文"));
    await u.click(await screen.findByRole("tab", { name: "评估" }));
    expect(screen.getByText("评估在容器里跑命令行版本，Host 插件的改动跑不到，所以没有评估结果。你可以照常批准。")).toBeInTheDocument();
    await u.click(titleButton("停用旧的网页搜索插件"));
    await u.click(await screen.findByRole("tab", { name: "评估" }));
    expect(screen.getByText("未评估")).toBeInTheDocument();
    expect(screen.getByText("没有装好 Docker，所以没有评估。")).toBeInTheDocument();

    await u.click(titleButton(QUIET));
    await u.click(await screen.findByRole("button", { name: /修复登录回调/ }));
    expect(onOpenSession).toHaveBeenCalledWith("mock-session-login");
  });

  it("拒绝：理由框，Enter 提交，5 秒后带理由发给 Host", async () => {
    const { decide } = install();
    const u = user();
    await renderPage();
    await u.click(screen.getByRole("button", { name: `拒绝 ${QUIET}` }));
    const reason = screen.getByRole("textbox", { name: `拒绝 ${QUIET} 的理由` });
    expect(reason).toHaveFocus();
    await u.type(reason, "不要替我改");
    await u.keyboard("{Enter}");
    expect(screen.getByText("已拒绝")).toBeInTheDocument();
    expect(decide).not.toHaveBeenCalled();
    await advance(5000);
    expect(decide).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledWith({ id: "quiet-bash", decision: "reject", reason: "不要替我改" });
  });

  it("拒绝的理由框：Escape 取消，什么都不发", async () => {
    const { decide } = install();
    const u = user();
    await renderPage();
    await u.click(screen.getByRole("button", { name: `拒绝 ${QUIET}` }));
    await u.keyboard("{Escape}");
    expect(screen.queryByRole("textbox", { name: /的理由/ })).toBeNull();
    await advance(6000);
    expect(decide).not.toHaveBeenCalled();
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
    act(() => { window.dispatchEvent(new Event("beforeunload")); });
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

  it("展开着的详情在这条修改变了时重新取", async () => {
    const { handle, getEdit } = install();
    const u = user();
    await renderPage();
    await u.click(titleButton(QUIET));
    await screen.findByRole("tablist", { name: "修改详情" });
    expect(getEdit).toHaveBeenCalledTimes(1);
    act(() => handle.emit("harnessEvolutionChanged", { kind: "edit", editId: "quiet-bash" }));
    await advance(10);
    expect(getEdit).toHaveBeenCalledTimes(2);
  });
});

describe("历史、菜单和运行设置", () => {
  it("历史：按天分组，主动修改的会话可以点开，返回回到待审核", async () => {
    install();
    const onOpenSession = vi.fn();
    const u = user();
    await renderPage(onOpenSession);
    await u.click(screen.getByRole("button", { name: "历史" }));
    expect(await screen.findByRole("heading", { name: "自进化历史" })).toBeInTheDocument();
    expect(screen.getByText("主动和被动的修改都在这里。")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "今天" })).toBeInTheDocument();
    expect(screen.getByText("Harness 工程师 · 你的理由：不要替我提交代码")).toBeInTheDocument();
    expect(screen.getByText("Harness 工程师 · 放弃原因：评估里 3 道题变差，改法不对")).toBeInTheDocument();
    expect(screen.getByText("已放弃")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "算一下项目周期" }));
    expect(onOpenSession).toHaveBeenCalledWith("mock-session-cycle");
    await u.click(screen.getByRole("button", { name: "返回" }));
    expect(await screen.findByRole("list", { name: "待审核的修改" })).toBeInTheDocument();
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

  it("运行设置：开关、评估位置要先确认云端、环境检查", async () => {
    const setSettings = vi.fn(mockHarnessEvolution()["harnessEvolution.setSettings"]);
    install({}, { "harnessEvolution.setSettings": setSettings });
    const u = user();
    await renderPage();
    await u.click(screen.getByRole("button", { name: "更多" }));
    await u.click(await screen.findByRole("menuitem", { name: "运行设置…" }));
    const dialog = await screen.findByRole("dialog", { name: "运行设置" });
    await u.click(await within(dialog).findByRole("switch", { name: "每天自动运行" }));
    expect(setSettings).toHaveBeenCalledWith({ schedule: { enabled: false } });
    expect(await within(dialog).findByText("Docker")).toBeInTheDocument();
    expect(within(dialog).getAllByText("已就绪")).toHaveLength(3);

    await u.click(within(dialog).getByRole("radio", { name: "云端" }));
    expect(setSettings).toHaveBeenCalledTimes(1);
    await u.click(within(dialog).getByRole("button", { name: "确认并切换到云端" }));
    expect(setSettings).toHaveBeenLastCalledWith({ evaluation: { place: "cloud", cloudConfirmed: true } });
  });

  it("评估位置变了，评估环境马上重新检查，不用点「重新检查」", async () => {
    const base = mockHarnessEvolution();
    const checkEnvironment = vi.fn(base["harnessEvolution.checkEnvironment"]);
    // 环境检查和设置要共用同一份示例状态，检查结果才会跟着评估位置变。
    install({}, { "harnessEvolution.checkEnvironment": checkEnvironment, "harnessEvolution.getSettings": base["harnessEvolution.getSettings"], "harnessEvolution.setSettings": base["harnessEvolution.setSettings"] });
    const u = user();
    await renderPage();
    await u.click(screen.getByRole("button", { name: "更多" }));
    await u.click(await screen.findByRole("menuitem", { name: "运行设置…" }));
    const dialog = await screen.findByRole("dialog", { name: "运行设置" });
    expect(await within(dialog).findByText("只有云端评估需要")).toBeInTheDocument();
    const before = checkEnvironment.mock.calls.length;
    await u.click(within(dialog).getByRole("radio", { name: "云端" }));
    await u.click(within(dialog).getByRole("button", { name: "确认并切换到云端" }));
    expect(await within(dialog).findByText("没有 Modal 登录信息")).toBeInTheDocument();
    expect(within(dialog).getByText("缺少")).toBeInTheDocument();
    expect(checkEnvironment.mock.calls.length).toBeGreaterThan(before);
  });
});


describe("V3：上下文自进化", () => {
  const READ_HINTS = "读大文件时先用 offset / limit 分段读";
  const SLIM = "精简系统提示里的身份说明";
  const TUNE = "补分段读的说明，删掉一句身份提示，并带上评审 Skill";
  const installV3 = (options: Parameters<typeof mockHarnessEvolutionV3>[0] = {}) => setupBridge(mockHarnessEvolutionV3(options));
  const item = (title: string) => within(pendingList()).getByText(title).closest("[role=listitem]") as HTMLElement;
  const openTab = async (u: ReturnType<typeof user>, title: string, tab: string) => {
    await u.click(titleButton(title));
    await u.click(within(await screen.findByRole("tablist", { name: "修改详情" })).getByRole("tab", { name: tab }));
  };

  it("待审核里的每一条在原因下面带改动种类标签，历史里在来源后面", async () => {
    installV3();
    const u = user();
    await renderPage();
    expect(within(within(item(READ_HINTS)).getByTestId("kind-pills")).getByText("上下文")).toBeInTheDocument();
    expect(within(item("bash 输出太长时，只留开头和结尾")).getByTestId("kind-pills")).toHaveTextContent("工具插件");
    expect(within(item("新写 date_diff 工具，并给它补一句使用说明")).getByTestId("kind-pills")).toHaveTextContent("工具插件上下文");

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

  it("旧数据没有 kinds 时不显示标签", async () => {
    install();
    await renderPage();
    expect(screen.queryByTestId("kind-pills")).toBeNull();
  });

  it("回放标签只在有回放时出现：回放了的、没回放的各一条；没有回放的修改没有这个标签", async () => {
    installV3();
    const u = user();
    await renderPage();
    await u.click(titleButton(READ_HINTS));
    const tabs = await screen.findByRole("tablist", { name: "修改详情" });
    expect(within(tabs).getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["依据", "评估", "回放", "改了什么"]);
    await u.click(within(tabs).getByRole("tab", { name: "回放" }));
    expect(screen.getByText("3 个会话：2 个有改善，1 个没看出区别", { exact: false })).toBeInTheDocument();
    const sessions = screen.getAllByTestId("replay-session");
    expect(sessions).toHaveLength(3);
    expect(within(sessions[0]!).getByText("有改善")).toBeInTheDocument();
    expect(within(sessions[1]!).getByText(/原会话用 claude-opus-5-5/)).toBeInTheDocument();
    expect(within(sessions[0]!).getByRole("button", { name: "复制现在的轨迹路径" })).toBeInTheDocument();
    expect(screen.getByText("只回放每个会话的第一条消息，用的是现在的工作区；结果只作参考，不影响批准。")).toBeInTheDocument();

    await u.click(titleButton(READ_HINTS));
    await u.click(titleButton("bash 输出太长时，只留开头和结尾"));
    expect(within(await screen.findByRole("tablist", { name: "修改详情" })).queryByRole("tab", { name: "回放" })).toBeNull();
  });

  it("没回放的修改：回放标签写明原因，并说修改照常等你决定", async () => {
    installV3();
    const u = user();
    await renderPage();
    await openTab(u, SLIM, "回放");
    expect(screen.getByText("修改照常等你决定。", { exact: false })).toBeInTheDocument();
    expect(screen.queryByTestId("replay-session")).toBeNull();
  });

  it("有变差的会话时，汇总里写出来；带附件跳过的写未回放", async () => {
    installV3();
    const u = user();
    await renderPage();
    await openTab(u, TUNE, "回放");
    expect(screen.getByText("3 个会话：0 个有改善，1 个没看出区别，1 个变差，1 个没有结论", { exact: false })).toBeInTheDocument();
    const sessions = screen.getAllByTestId("replay-session");
    expect(within(sessions[0]!).getByText("变差")).toBeInTheDocument();
    expect(within(sessions[2]!).getByText("未回放")).toBeInTheDocument();
  });

  it("改了什么：上下文改动成组，点开是按行的差异，常驻写出变化和批准后的用量", async () => {
    installV3();
    const u = user();
    await renderPage();
    await openTab(u, TUNE, "改了什么");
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
