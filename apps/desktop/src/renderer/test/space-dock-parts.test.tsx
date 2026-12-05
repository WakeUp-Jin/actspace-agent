import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PendingApprovalInfo, SpaceDetail } from "@actspace/shared";
import { ApprovalTray } from "../components/space/dock/ApprovalTray";
import { StatusPills } from "../components/space/dock/StatusPills";
import { awaitingElsewhere, useApprovalQueue, type ApprovalItem } from "../components/space/dock/use-approval-queue";
import { COORD_TAB } from "../components/space/model/space-selectors";
import { panelOf, selectSpaceUi, viewStore } from "../components/space/model/view-store";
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
  it("reads the accepted call preview when command is absent, hides boilerplate and keeps custom notes", () => {
    const entry = item("a", "甲");
    entry.approval.summary = "Allow Bash to run this command once?";
    entry.approval.reason = entry.approval.summary + "\n自定义规则需要确认";
    entry.approval.recovery = { agentRunId: "r", toolCallId: "c", preview: { kind: "bash", command: "touch /tmp/a7", title: "Bash", status: "running" } };
    render(<ApprovalTray items={[entry]} onView={vi.fn()} onDecide={vi.fn()} />);
    expect(screen.getByText("想运行命令")).toBeInTheDocument();
    expect(screen.getByText("touch /tmp/a7")).toBeInTheDocument();
    expect(screen.getByText("自定义规则需要确认")).toBeInTheDocument();
    expect(screen.queryByText(/Allow Bash/)).not.toBeInTheDocument();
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
    expect(screen.getByText("workspace/notes/old.md")).toBeInTheDocument();
    expect(screen.queryByText(/Allow this/)).not.toBeInTheDocument();
  });
  it("没有待处理时不渲染", () => {
    const { container } = render(<ApprovalTray items={[]} onView={vi.fn()} onDecide={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("显示名字、命令和三个按钮；单个时没有翻页", () => {
    render(<ApprovalTray items={[item("a", "后端", "pnpm test")]} onView={vi.fn()} onDecide={vi.fn()} />);
    expect(screen.getByText(/后端 有一个操作等你决定/)).toBeInTheDocument();
    expect(screen.getByText("pnpm test")).toBeInTheDocument();
    for (const name of ["查看", "拒绝", "允许"]) expect(screen.getByRole("button", { name })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "下一个" })).not.toBeInTheDocument();
  });

  it("窄屏布局：说明一行不折行，命令完整显示（换行、太长可滚动），文字列有最小宽度让按钮整排换行而不是把文字挤成几行", () => {
    const long = "pnpm --filter @actspace/desktop exec vitest run src/renderer/test/space-dock-parts.test.tsx --reporter=verbose && git status";
    render(<ApprovalTray items={[item("a", "后端 Agent", long)]} onView={vi.fn()} onDecide={vi.fn()} />);
    const title = document.querySelector("[data-tray-title]") as HTMLElement;
    expect(title).toHaveTextContent("后端 Agent 有一个操作等你决定");
    expect(title.className).toContain("truncate");
    const detail = document.querySelector("[data-tray-detail]") as HTMLElement;
    expect(detail).toHaveTextContent(long);
    expect(detail.className).not.toContain("truncate");
    for (const name of ["break-all", "whitespace-pre-wrap", "overflow-y-auto", "max-h-20"]) expect(detail.className).toContain(name);
    expect(title.parentElement?.className).toContain("min-w-56");
    expect(screen.getByRole("button", { name: "允许" }).parentElement?.className).toContain("ml-auto");
  });

  it("不是命令的审批用 summary 写", () => {
    render(<ApprovalTray items={[item("a", "后端")]} onView={vi.fn()} onDecide={vi.fn()} />);
    expect(screen.getByText("摘要-a")).toBeInTheDocument();
    expect(screen.queryByText(/想运行一条命令/)).not.toBeInTheDocument();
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

  it("列表缩短后页码不越界", async () => {
    const user = userEvent.setup();
    const props = { onView: vi.fn(), onDecide: vi.fn() };
    const { rerender } = render(<ApprovalTray items={[item("a", "甲", "ls"), item("b", "乙", "pwd")]} {...props} />);
    await user.click(screen.getByRole("button", { name: "下一个" }));
    rerender(<ApprovalTray items={[item("a", "甲", "ls")]} {...props} />);
    expect(screen.getByText(/甲 有一个操作等你决定/)).toBeInTheDocument();
    expect(screen.queryByText(/\d\/\d/)).not.toBeInTheDocument();
  });
});

describe("StatusPills", () => {
  const pills = (props: Partial<React.ComponentProps<typeof StatusPills>> = {}) => render(
    <StatusPills spaceId="spc_1" currentTab={COORD_TAB} awaitingCount={0} trayOpen={false} onToggleTray={vi.fn()} {...props} />,
  );

  it("按出错、工作中、有结果、空闲计数；0、已停下、停住不出", () => {
    detail = makeDetail("working", [["a", "working"], ["b", "error"], ["c", "stopped"], ["d", "halted"], ["e", "idle"], ["f", "has-result"]]);
    pills();
    const names = screen.getAllByRole("button").map((button) => button.textContent);
    expect(names).toEqual(["1 出错", "2 工作中", "1 有结果", "1 空闲"]);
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
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["1 空闲"]);
  });

  it("点其他胶囊打开当前标签的右栏「成员」并确保右栏打开", async () => {
    detail = makeDetail("idle", [["a", "working"]]);
    const user = userEvent.setup();
    pills({ currentTab: "a" });
    act(() => { viewStore.getState(); });
    await user.click(screen.getByRole("button", { name: /1 工作中/ }));
    const state = viewStore.getState();
    expect(state.panelOpen).toBe(true);
    expect(panelOf(selectSpaceUi(state, "spc_1"), "a").active).toBe("members");
  });

  it("没有任何胶囊时整行不渲染", () => {
    detail = makeDetail("stopped", []);
    const { container } = pills();
    expect(container).toBeEmptyDOMElement();
  });
});
