import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PendingApprovalInfo, SpaceDetail } from "@actspace/shared";
import { ApprovalTray } from "../components/space/dock/ApprovalTray";
import { StatusPills } from "../components/space/dock/StatusPills";
import { ApprovalPartialError, awaitingElsewhere, FULL_ACCESS_FAILED_MESSAGE, useApprovalQueue, type ApprovalItem } from "../components/space/dock/use-approval-queue";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { panelOf, selectSpaceUi, viewActions, viewStore } from "../components/space/model/view-store";
import { TooltipProvider } from "../components/ui/Tooltip";
import { setupBridge } from "./helpers/bridge";

let detail: SpaceDetail | null = null;
vi.mock("../components/space/model/space-store-registry", () => ({ useSpaceModel: () => ({ detail }) }));

type Status = SpaceDetail["coordinator"]["status"];
const member = (agentId: string, status: Status) => ({
  agentId, sessionId: `ses_${agentId}`, name: `成员${agentId}`, description: "", avatar: 1, local: false, status,
}) as unknown as SpaceDetail["members"][number];
const makeDetail = (coordinator: Status, members: Array<[string, Status]>): SpaceDetail => ({
  space: { id: "spc_1", avatar: 2, coordinator: { sessionId: "ses_coord", model: null } },
  coordinator: { sessionId: "ses_coord", model: null, status: coordinator },
  members: members.map(([id, status]) => member(id, status)),
}) as unknown as SpaceDetail;

const approval = (requestId: string, createdAt: number, command?: string): PendingApprovalInfo => ({
  requestId, toolName: "bash", summary: `摘要-${requestId}`, reason: "", createdAt, expiresAt: createdAt + 1000, ...(command ? { command } : {}),
});

beforeEach(() => { detail = null; act(() => viewStore.reset()); });
afterEach(() => cleanup());

describe("useApprovalQueue", () => {
  it("只读等你决定的会话，按创建时间排序，返回全部；awaitingElsewhere 去掉当前标签", async () => {
    detail = makeDetail("awaiting-decision", [["a", "awaiting-decision"], ["b", "idle"], ["c", "awaiting-decision"]]);
    const listPending = vi.fn(async ({ sessionId }: { sessionId?: string }) => {
      if (sessionId === "ses_coord") return [approval("r_coord", 30, "ls")];
      if (sessionId === "ses_a") return [approval("r_a", 10, "pnpm test")];
      if (sessionId === "ses_c") return [approval("r_c", 20, "git status")];
      return [];
    });
    setupBridge({ "approvals.listPending": listPending });
    const { result } = renderHook(() => useApprovalQueue("spc_1", "a"));
    await waitFor(() => expect(result.current.items).toHaveLength(3));
    expect(result.current.items.map((item) => item.key)).toEqual(["r_a", "r_c", "r_coord"]);
    expect(listPending).toHaveBeenCalledTimes(3);
    expect(listPending).not.toHaveBeenCalledWith({ sessionId: "ses_b" });
    expect(result.current.items[2]).toMatchObject({ tabKey: COORD_TAB, agentName: "协调 Agent", avatar: 2 });
    expect(awaitingElsewhere(result.current.items, "a").map((item) => item.key)).toEqual(["r_c", "r_coord"]);
    expect(awaitingElsewhere(result.current.items, COORD_TAB).map((item) => item.key)).toEqual(["r_a", "r_c"]);
  });

  it("decide 用「运行」= once、「拒绝」= deny，成功后立刻从列表移除；失败抛错且保留", async () => {
    detail = makeDetail("idle", [["a", "awaiting-decision"]]);
    const submit = vi.fn(async () => ({ ok: true }));
    setupBridge({
      "approvals.listPending": async () => [approval("r1", 1, "ls"), approval("r2", 2, "pwd")],
      "approvals.submit": submit,
    });
    const { result } = renderHook(() => useApprovalQueue("spc_1", COORD_TAB));
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    await act(async () => { await result.current.decide(result.current.items[0], "approve"); });
    expect(submit).toHaveBeenCalledWith({ requestId: "r1", decision: "once" });
    expect(result.current.items.map((item) => item.key)).toEqual(["r2"]);
    submit.mockResolvedValueOnce({ ok: false });
    await act(async () => { await expect(result.current.decide(result.current.items[0], "reject")).rejects.toThrow(); });
    expect(result.current.items.map((item) => item.key)).toEqual(["r2"]);
    await act(async () => { await result.current.decide(result.current.items[0], "reject"); });
    expect(submit).toHaveBeenLastCalledWith({ requestId: "r2", decision: "deny" });
    expect(result.current.items).toEqual([]);
  });

  it("会话不再等你决定时清空，不再读取", async () => {
    detail = makeDetail("idle", [["a", "awaiting-decision"]]);
    const listPending = vi.fn(async () => [approval("r1", 1, "ls")]);
    setupBridge({ "approvals.listPending": listPending });
    const { result, rerender } = renderHook(() => useApprovalQueue("spc_1", COORD_TAB));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    detail = makeDetail("idle", [["a", "working"]]);
    rerender();
    await waitFor(() => expect(result.current.items).toEqual([]));
    expect(listPending).toHaveBeenCalledTimes(1);
  });

  it("detail 换了引用但等的会话没变，不重读", async () => {
    detail = makeDetail("idle", [["a", "awaiting-decision"]]);
    const listPending = vi.fn(async () => [approval("r1", 1, "ls")]);
    setupBridge({ "approvals.listPending": listPending });
    const { result, rerender } = renderHook(() => useApprovalQueue("spc_1", COORD_TAB));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    detail = makeDetail("working", [["a", "awaiting-decision"]]);
    rerender();
    expect(listPending).toHaveBeenCalledTimes(1);
  });
});

const item = (key: string, name: string, command?: string): ApprovalItem => ({
  key, tabKey: key, agentName: name, avatar: 1, local: false, sessionId: `ses_${key}`, approval: approval(key, 1, command),
});

describe("ApprovalTray", () => {
  it("does not offer generic decisions for computer use", () => {
    const entry = item("a", "甲");
    entry.approval.toolName = "computer_use";
    render(<ApprovalTray items={[entry]} onView={vi.fn()} onDecide={vi.fn()} />);
    expect(screen.getByText(/请在本机会话中处理操控请求/)).toBeVisible();
    expect(screen.getAllByRole("button")).toEqual([screen.getByRole("button", { name: "查看" })]);
  });

  it("reads the accepted call preview when command is absent, hides boilerplate and keeps custom notes", () => {
    const entry = item("a", "甲");
    entry.approval.summary = "Allow Bash to run this command once?";
    entry.approval.reason = entry.approval.summary + "\n自定义规则需要确认";
    entry.approval.recovery = { agentRunId: "r", toolCallId: "c", preview: { kind: "bash", command: "touch /tmp/a7", title: "Bash", status: "running" } };
    render(<ApprovalTray items={[entry]} onView={vi.fn()} onDecide={vi.fn()} />);
    expect(screen.getByText("想运行命令")).toBeInTheDocument();
    expect(screen.getByText("touch /tmp/a7")).toBeInTheDocument();
    expect(screen.getByText("自定义规则需要确认")).toBeInTheDocument();
    expect(document.querySelector("[data-tray-reason]")).toHaveTextContent("自定义规则需要确认");
    expect(screen.queryByText(/Allow Bash/)).not.toBeInTheDocument();
  });
  it("shows the model's Bash intent from the recovery preview before answering, ahead of custom notes, without hiding the command", () => {
    const entry = item("a", "甲");
    entry.approval.summary = "Allow Bash to run this command once?";
    entry.approval.reason = entry.approval.summary + "\n自定义规则需要确认";
    entry.approval.recovery = { agentRunId: "r", toolCallId: "c", preview: { kind: "bash", command: "printf PEAR-84 > pear.txt", title: "Bash", status: "running", intent: "把梨的标记写进 pear.txt" } };
    render(<ApprovalTray items={[entry]} onView={vi.fn()} onDecide={vi.fn()} />);
    expect(document.querySelector("[data-tray-reason]")).toHaveTextContent("把梨的标记写进 pear.txt 自定义规则需要确认");
    expect(screen.getByText("printf PEAR-84 > pear.txt")).toBeInTheDocument();
    expect(screen.queryByText(/Allow Bash/)).not.toBeInTheDocument();
  });
  it("shows only the intent when the Bash approval has just the generic confirmation sentence", () => {
    const entry = item("a", "甲");
    entry.approval.summary = "Allow Bash to run this command once?";
    entry.approval.reason = entry.approval.summary;
    entry.approval.recovery = { agentRunId: "r", toolCallId: "c", preview: { kind: "bash", command: "ls", title: "Bash", status: "running", intent: "看一下目录里有什么" } };
    render(<ApprovalTray items={[entry]} onView={vi.fn()} onDecide={vi.fn()} />);
    expect(document.querySelector("[data-tray-reason]")).toHaveTextContent(/^看一下目录里有什么$/);
  });
  it.each(["Allow Bash to run this command once?", "Allow this file to be deleted once?", "The requested file is outside the workspace."])("hides generic summary without a preview: %s", summary => {
    const entry = item("a", "甲");
    entry.approval.summary = summary;
    entry.approval.reason = summary;
    render(<ApprovalTray items={[entry]} onView={vi.fn()} onDecide={vi.fn()} />);
    expect(screen.queryByText(summary)).not.toBeInTheDocument();
  });
  it.each(["delete", "write", "edit_diff", "read"] as const)("shows the Chinese file action and path for %s", kind => {
    const entry = item("a", "甲");
    entry.approval.summary = "Allow this file to be deleted once?";
    entry.approval.reason = entry.approval.summary;
    entry.approval.recovery = { agentRunId: "r", toolCallId: "c", preview: { kind, filePath: "workspace/notes/old.md", displayText: "", additions: 0, deletions: 0, diff: "", collapsedLines: 0 } };
    render(<ApprovalTray items={[entry]} onView={vi.fn()} onDecide={vi.fn()} />);
    expect(screen.getByText(kind === "delete" ? "想删除文件" : kind === "read" ? "想读取文件" : "想写文件")).toBeInTheDocument();
    expect(document.querySelector("[data-tray-target]")).toHaveTextContent("workspace/notes/old.md");
    expect(document.querySelector("[data-tray-target] [data-approval-tail]")).toHaveAttribute("title", "workspace/notes/old.md");
    expect(screen.queryByText(/Allow this/)).not.toBeInTheDocument();
  });
  it("没有待处理时不渲染", () => {
    const { container } = render(<ApprovalTray items={[]} onView={vi.fn()} onDecide={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("一条审批一行：成员名、动作、对象（mono）；没有原因就没有第二行；单个时没有翻页", () => {
    render(<ApprovalTray items={[item("a", "后端", "pnpm test")]} onView={vi.fn()} onDecide={vi.fn()} />);
    const line = document.querySelector("[data-tray-title]") as HTMLElement;
    expect(line).toHaveTextContent("后端想运行命令pnpm test");
    expect(screen.getByText("pnpm test").tagName).toBe("CODE");
    expect(screen.getByText("pnpm test").className).toContain("font-mono");
    expect(document.querySelector("[data-tray-reason]")).toBeNull();
    expect(screen.queryByRole("button", { name: "下一个" })).not.toBeInTheDocument();
  });

  it("按钮从左到右：查看、完全权限、拒绝、允许；多条时前面有 ‹1/3›", () => {
    render(<ApprovalTray items={[item("a", "甲", "ls"), item("b", "乙", "pwd")]} onView={vi.fn()} onDecide={vi.fn()} />);
    const names = screen.getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent);
    expect(names).toEqual(["上一个", "下一个", "查看", "完全权限", "拒绝", "允许"]);
    const bar = screen.getByRole("button", { name: "允许" }).parentElement as HTMLElement;
    expect(bar.firstElementChild?.getAttribute("aria-label")).toBe("上一个");
    expect(bar.textContent).toContain("1/2");
  });

  it("有原因时多一行，一行截断，全文在 title；去掉了框内滚动", () => {
    const entry = item("a", "后端", "pnpm db:migrate --env staging-2");
    entry.approval.reason = "会改 staging-2 的库结构，这条命令不可撤销，请确认迁移脚本已经评审过。";
    render(<ApprovalTray items={[entry]} onView={vi.fn()} onDecide={vi.fn()} />);
    const reason = document.querySelector("[data-tray-reason]") as HTMLElement;
    expect(reason).toHaveTextContent("会改 staging-2 的库结构");
    expect(reason.className).toContain("truncate");
    expect(reason).toHaveAttribute("title", entry.approval.reason);
    const group = screen.getByRole("group", { name: "待你决定的操作" });
    expect(group.innerHTML).not.toContain("overflow-y-auto");
    expect(group.innerHTML).not.toContain("max-h-20");
  });

  it("对象一行截断，title 放全文；动作和成员名不被挤掉", () => {
    const long = "pnpm --filter @actspace/desktop exec vitest run src/renderer/test/space-dock-parts.test.tsx --reporter=verbose && git status";
    render(<ApprovalTray items={[item("a", "后端 Agent", long)]} onView={vi.fn()} onDecide={vi.fn()} />);
    const target = screen.getByText(long);
    expect(target.className).toContain("truncate");
    expect(target).toHaveAttribute("title", long);
    expect(screen.getByText("后端 Agent").className).toContain("shrink-0");
    expect(screen.getByText("想运行命令").className).toContain("shrink-0");
  });

  it("窄屏布局：文字列有最小宽度、按钮整排靠右，放不下时整排换行", () => {
    render(<ApprovalTray items={[item("a", "后端 Agent", "ls")]} onView={vi.fn()} onDecide={vi.fn()} />);
    const group = screen.getByRole("group", { name: "待你决定的操作" });
    expect(group.className).toContain("flex-wrap");
    expect((document.querySelector("[data-tray-title]") as HTMLElement).parentElement?.className).toContain("min-w-56");
    expect(screen.getByRole("button", { name: "允许" }).parentElement?.className).toContain("ml-auto");
  });

  it("认不出动作时写「{名} 有一个操作等你决定」，原因行照旧", () => {
    const entry = item("a", "后端");
    entry.approval.summary = "写一份迁移记录";
    entry.approval.reason = "";
    render(<ApprovalTray items={[entry]} onView={vi.fn()} onDecide={vi.fn()} />);
    expect(document.querySelector("[data-tray-title]")).toHaveTextContent("后端 有一个操作等你决定");
    expect(document.querySelector("[data-tray-reason]")).toHaveTextContent("写一份迁移记录");
    expect(screen.queryByText(/想运行命令/)).not.toBeInTheDocument();
  });

  it("多个时翻页并显示 1/3，查看和处理作用在当前这个", async () => {
    const user = userEvent.setup();
    const onView = vi.fn();
    const onDecide = vi.fn();
    render(<ApprovalTray items={[item("a", "甲", "ls"), item("b", "乙", "pwd"), item("c", "丙", "whoami")]} onView={onView} onDecide={onDecide} />);
    expect(screen.getByText("1/3")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "下一个" }));
    expect(screen.getByText("2/3")).toBeInTheDocument();
    expect(screen.getByText("pwd")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "查看" }));
    expect(onView).toHaveBeenCalledWith(expect.objectContaining({ key: "b" }));
    await user.click(screen.getByRole("button", { name: "拒绝" }));
    expect(onDecide).toHaveBeenCalledWith(expect.objectContaining({ key: "b" }), "reject");
    await user.click(screen.getByRole("button", { name: "上一个" }));
    await user.click(screen.getByRole("button", { name: "上一个" }));
    expect(screen.getByText("3/3")).toBeInTheDocument();
  });

  it("处理中按钮置灰，失败写红字原因并保留托盘", async () => {
    const user = userEvent.setup();
    let fail!: (error: Error) => void;
    const onDecide = vi.fn(() => new Promise<void>((_, reject) => { fail = reject; }));
    render(<ApprovalTray items={[item("a", "甲", "ls")]} onView={vi.fn()} onDecide={onDecide} />);
    await user.click(screen.getByRole("button", { name: "允许" }));
    expect(screen.getByRole("button", { name: "允许" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "拒绝" })).toBeDisabled();
    await act(async () => { fail(new Error("这条审批已经过期。")); });
    expect(await screen.findByRole("alert")).toHaveTextContent("这条审批已经过期。");
    expect(screen.getByRole("button", { name: "允许" })).toBeEnabled();
  });

  it("红按钮：对当前这一条发 approve-full-access；悬停提示写明只改这个成员", async () => {
    const user = userEvent.setup();
    const onDecide = vi.fn();
    render(<ApprovalTray items={[item("a", "甲", "ls"), item("b", "乙", "pwd")]} onView={vi.fn()} onDecide={onDecide} />);
    await user.click(screen.getByRole("button", { name: "下一个" }));
    const red = screen.getByRole("button", { name: "完全权限" });
    expect(red.className).toContain("text-on-danger");
    expect(red.className).toContain("enabled:hover:bg-danger-soft");
    await user.click(red);
    expect(onDecide).toHaveBeenCalledWith(expect.objectContaining({ key: "b" }), "approve-full-access");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("红按钮悬停提示：允许这一次、切换为完全权限、只改这个成员", async () => {
    const user = userEvent.setup();
    render(<TooltipProvider delayDuration={0}><ApprovalTray items={[item("a", "小文", "ls")]} onView={vi.fn()} onDecide={vi.fn()} /></TooltipProvider>);
    await user.hover(screen.getByRole("button", { name: "完全权限" }));
    expect((await screen.findAllByText("允许这一次，并把 小文 切换为完全权限，它以后不再问。只改 小文。")).length).toBeGreaterThan(0);
  });

  it("允许成功但切换失败：红字写「已允许这一次，切换完全权限没有成功」，按钮恢复，这一条已不在队列时红字也不丢", async () => {
    const user = userEvent.setup();
    const partial = Object.assign(new Error(FULL_ACCESS_FAILED_MESSAGE), {});
    const onDecide = vi.fn(async () => { throw new ApprovalPartialError(); });
    const { rerender } = render(<ApprovalTray items={[item("a", "甲", "ls"), item("b", "乙", "pwd")]} onView={vi.fn()} onDecide={onDecide} />);
    await user.click(screen.getByRole("button", { name: "完全权限" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(partial.message);
    // 队列已把允许过的那条移走：红字跟着留在现在显示的这一条上。
    rerender(<ApprovalTray items={[item("b", "乙", "pwd")]} onView={vi.fn()} onDecide={onDecide} />);
    expect(screen.getByRole("alert")).toHaveTextContent("已允许这一次，切换完全权限没有成功");
    expect(screen.getByRole("button", { name: "允许" })).toBeEnabled();
  });

  it("列表缩短后页码不越界", async () => {
    const user = userEvent.setup();
    const props = { onView: vi.fn(), onDecide: vi.fn() };
    const { rerender } = render(<ApprovalTray items={[item("a", "甲", "ls"), item("b", "乙", "pwd")]} {...props} />);
    await user.click(screen.getByRole("button", { name: "下一个" }));
    rerender(<ApprovalTray items={[item("a", "甲", "ls")]} {...props} />);
    expect(document.querySelector("[data-tray-title]")).toHaveTextContent("甲想运行命令ls");
    expect(screen.queryByText(/\d\/\d/)).not.toBeInTheDocument();
  });
});

describe("StatusPills", () => {
  const pills = (props: Partial<React.ComponentProps<typeof StatusPills>> = {}) => render(
    <StatusPills spaceId="spc_1" currentTab={COORD_TAB} awaitingCount={0} trayOpen={false} onToggleTray={vi.fn()} {...props} />,
  );

  it("按出错、运行中、有结果、空闲计数；0、已停下、停住不出", () => {
    detail = makeDetail("working", [["a", "working"], ["b", "error"], ["c", "stopped"], ["d", "halted"], ["e", "idle"], ["f", "has-result"]]);
    pills();
    const names = screen.getAllByRole("button").map((button) => button.textContent);
    expect(names).toEqual(["1 出错", "1 运行中", "1 有结果", "1 空闲"]);
  });

  it("运行绿点常亮，只有待审批黄点低频闪烁", () => {
    detail = makeDetail("working", [["a", "awaiting-decision"], ["b", "working"]]);
    pills({ awaitingCount: 1 });
    // 胶囊只数成员；成员胶囊里的点对读屏隐藏（文字已经写了状态），所以按隐藏的也找。
    const running = screen.getByRole("img", { name: "运行中", hidden: true });
    expect(running).toHaveClass("bg-operational");
    expect(running).not.toHaveClass("motion-safe:animate-pulse");
    expect(running).not.toHaveClass("indicator-blink");
    expect(screen.getByRole("img", { name: "等你决定" })).toHaveClass("bg-warning", "indicator-blink");
  });

  it("「等你决定」数量由调用方给，0 不显示，点击开关托盘并带 aria-expanded", async () => {
    detail = makeDetail("idle", [["a", "idle"]]);
    const user = userEvent.setup();
    const onToggleTray = vi.fn();
    const view = pills({ awaitingCount: 2, trayOpen: true, onToggleTray });
    const wait = screen.getByRole("button", { name: /2 等你决定/ });
    expect(wait).toHaveAttribute("aria-expanded", "true");
    await user.click(wait);
    expect(onToggleTray).toHaveBeenCalledTimes(1);
    view.unmount();
    pills({ awaitingCount: 0 });
    expect(screen.queryByText(/等你决定/)).not.toBeInTheDocument();
  });

  it("成员里有人等你决定时，这颗不进 pillCounts 那几颗", () => {
    detail = makeDetail("idle", [["a", "awaiting-decision"]]);
    pills({ awaitingCount: 0 });
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("点其他胶囊打开当前标签的右栏「成员」并确保右栏打开", async () => {
    detail = makeDetail("idle", [["a", "working"]]);
    const user = userEvent.setup();
    viewActions.openSpace("spc_1", "a");
    viewActions.closeSpacePanel("spc_1", "members");
    viewActions.setPanelOpen(false);
    pills({ currentTab: "a" });
    await user.click(screen.getByRole("button", { name: /1 运行中/ }));
    const state = viewStore.getState();
    expect(state.panelOpen).toBe(true);
    const ui = selectSpaceUi(state, "spc_1");
    expect(panelOf(ui, "a")).toMatchObject({ active: "members", temporary: ["members"] });
    expect(panelOf(ui, COORD_TAB).temporary).toEqual([]);
    expect(ui.layout.visible).not.toContain("members");
  });

  it("没有任何胶囊时整行不渲染", () => {
    detail = makeDetail("stopped", []);
    const { container } = pills();
    expect(container).toBeEmptyDOMElement();
  });
});
