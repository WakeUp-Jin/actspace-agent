import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PendingApprovalInfo, RuntimeStreamEvent, SessionRecord } from "@actspace/shared";
import { App } from "../App";
import { TooltipProvider } from "../components/ui/Tooltip";
import { recordProjectionFixture } from "./projection-fixture";
import { overrideBridge, setupBridge } from "./helpers/bridge";

afterEach(() => { window.localStorage.clear(); });
function fixture(ordinary = false, pendingTool?: { name: string; preview: NonNullable<PendingApprovalInfo["recovery"]>["preview"] }) {

  window.localStorage.clear();
  const now = new Date().toISOString();
  const record: SessionRecord = { meta: { schemaVersion: 2, id: "reloaded", title: "Recover approvals", createdAt: now, updatedAt: now, agentRunCount: 1, workspaceRoot: "/tmp/workspace" }, events: [
    { id: "question", schemaVersion: 2, sessionId: "reloaded", agentRunId: "live-run", type: "user_message", timestamp: now, payload: { content: "read the fixture" } },
  ] };
  let pending: PendingApprovalInfo[] = [{ requestId: "live-approval", toolName: "read_file", reason: "outside workspace", summary: "Read fixture", createdAt: Date.now(), expiresAt: Date.now() + 60_000,
    recovery: { agentRunId: "live-run", toolCallId: "live-call", preview: { kind: "read", filePath: "/tmp/fixture.txt", displayText: "Read fixture" } } }];
  if (pendingTool) pending = pending.map(item => ({ ...item, toolName: pendingTool.name, recovery: { ...item.recovery!, preview: pendingTool.preview } }));
  if (ordinary) pending = [];
  let listener: (event: RuntimeStreamEvent) => void = () => {};
  let liveListener: (event: unknown) => void = () => {};
  const abort = vi.fn(async () => true);
  const decide = vi.fn(async () => ({ ok: true }));
  setupBridge({
    "app.getBootstrapState": async () => ({ appVersion: "test", dataRoot: "/tmp/test", sessionRoot: "/tmp/test", logRoot: "/tmp/test", tmpRoot: "/tmp/test", workspaceRoot: "/tmp/workspace" }),
    "workspaces.list": async () => ({ version: 1, items: [{ id: "default", kind: "folder", label: "workspace", path: "/tmp/workspace", order: 0, createdAt: now, updatedAt: now }] }),
    "sessions.list": async () => [{ id: "reloaded", title: record.meta.title, updatedAt: now, agentRunCount: 1, workspaceRoot: "/tmp/workspace" }],
    "sessions.getPage": async () => recordProjectionFixture(record),
    "approvals.listPending": async () => pending,
    ...(ordinary ? { "tasks.command": async () => ({ snapshot: { sessionId: "reloaded", revision: 1, paused: false, tasks: [], queue: [], runs: [{ runId: "live-run", state: "running" }] } }) } : {}),
    "events.agentStream": (callback: typeof listener) => { listener = callback; return () => {}; },
    "events.sessionLive": (callback: typeof liveListener) => { liveListener = callback; return () => {}; },
    "tasks.abort": abort, "approvals.submit": decide,
    "appearance.setUiZoom": () => {}, "appearance.setNativeTheme": () => {}, "events.shuttingDown": () => () => {},
  });
  const emit = (event: { type: RuntimeStreamEvent["type"]; [key: string]: unknown }) => act(() => listener({ sessionId: "reloaded", agentRunId: "live-run", ...event } as RuntimeStreamEvent));
  const view = render(<TooltipProvider><App /></TooltipProvider>);
  return { abort, decide, emit, view, refresh: () => act(() => liveListener({ event: { sessionId: "reloaded", message: "task-queue-updated" } })), clear: () => { pending = []; }, setPending: (value: PendingApprovalInfo[]) => { pending = value; }, record };
}

it("reattaches a pending approval on mount, keeps history, rejects it and settles without a local send promise", async () => {
  const f = fixture();
  await screen.findByRole("button", { name: "拒绝" });
  expect(screen.getByLabelText("停止 Agent")).toBeEnabled();
  expect(screen.getAllByText("read the fixture")).toHaveLength(1);
  await userEvent.click(screen.getByRole("button", { name: "拒绝" }));
  expect(f.decide).toHaveBeenCalledWith({ requestId: "live-approval", decision: "deny" });
  f.clear();
  f.emit({ type: "agent_run_finished" });
  await waitFor(() => expect(screen.queryByLabelText("停止 Agent")).not.toBeInTheDocument());
  expect(screen.queryByRole("button", { name: "拒绝" })).not.toBeInTheDocument();
  expect(screen.getAllByText("read the fixture")).toHaveLength(1);
});

it("does not resurrect an approval from a query overtaken by a terminal event", async () => {
  const f = fixture();
  await screen.findByRole("button", { name: "拒绝" });
  const stale = await window.actspace.approvals.listPending({ sessionId: "reloaded" });
  let release!: (value: PendingApprovalInfo[]) => void;
  overrideBridge({ "approvals.listPending": vi.fn().mockImplementationOnce(() => new Promise(resolve => { release = resolve; })).mockResolvedValue([]) });
  f.emit({ type: "tool_approval_resolved", toolCallId: "live-call", requestId: "live-approval", decision: "deny" });
  f.clear(); f.emit({ type: "agent_run_finished" });
  await waitFor(() => expect(screen.queryByLabelText("停止 Agent")).not.toBeInTheDocument());
  await act(async () => release(stale));
  expect(screen.queryByLabelText("停止 Agent")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "拒绝" })).not.toBeInTheDocument();
});

it("stops the original recovered run and clears the card after abort", async () => {
  const f = fixture();
  await screen.findByRole("button", { name: "拒绝" });
  await userEvent.click(screen.getByLabelText("停止 Agent"));
  expect(f.abort).toHaveBeenCalledWith({ sessionId: "reloaded", agentRunId: "live-run" });
  f.clear(); f.emit({ type: "agent_run_aborted" });
  await waitFor(() => expect(screen.queryByLabelText("停止 Agent")).not.toBeInTheDocument());
  expect(screen.queryByRole("button", { name: "拒绝" })).not.toBeInTheDocument();
});

it("recovers a running model request without approvals after reload and stops the original Run", async () => {
  const f = fixture(true);
  await screen.findByLabelText("停止 Agent");
  expect(screen.queryByRole("button", { name: "拒绝" })).not.toBeInTheDocument();
  expect(screen.getAllByText("read the fixture")).toHaveLength(1);
  await userEvent.click(screen.getByLabelText("停止 Agent"));
  expect(f.abort).toHaveBeenCalledWith({ sessionId: "reloaded", agentRunId: "live-run" });
  f.emit({ type: "agent_run_aborted" });
  await waitFor(() => expect(screen.queryByLabelText("停止 Agent")).not.toBeInTheDocument());
});

it("does not resurrect a Run from a snapshot overtaken by its terminal stream event", async () => {
  const f = fixture(true);
  await screen.findByLabelText("停止 Agent");
  const stale = await window.actspace.tasks.command({ sessionId: "reloaded", op: "snapshot" });
  let release!: (value: typeof stale) => void;
  overrideBridge({ "tasks.command": vi.fn(() => new Promise<typeof stale>(resolve => { release = resolve; })) });
  f.refresh();
  f.emit({ type: "agent_run_finished" });
  await waitFor(() => expect(screen.queryByLabelText("停止 Agent")).not.toBeInTheDocument());
  await act(async () => release(stale));
  expect(screen.queryByLabelText("停止 Agent")).not.toBeInTheDocument();
});

it("restores the approval card after a remote observation resets an existing running overlay", async () => {
  const f = fixture();
  await screen.findByRole("button", { name: "拒绝" });
  f.emit({ type: "agent_run_started", recoveredReset: true });
  f.emit({ type: "tool_approval_required", toolCallId: "live-call", requestId: "live-approval", toolName: "read_file", summary: "Read fixture", reason: "outside workspace" });
  const reject = await screen.findByRole("button", { name: "拒绝" });
  await userEvent.click(reject);
  expect(f.decide).toHaveBeenCalledWith({ requestId: "live-approval", decision: "deny" });
});

for (const decision of ["once", "deny"] as const) {
  it(`keeps the pending Bash input and completed thinking through remote reset and ${decision}`, async () => {
    const f = fixture(true);
    await screen.findByLabelText("停止 Agent");
    const command = "touch /tmp/f4-approval && ls -l /tmp/f4-approval", intent = "创建审批基线标记文件", justification = "写入工作区外，等待审批";
    const preview = { kind: "bash" as const, status: "running" as const, title: "Bash command", command, commandPreview: command, intent, justification, sandboxed: false };
    f.emit({ type: "agent_run_started" });
    f.emit({ type: "assistant_thinking_delta", delta: "Wait for the user's approval.", messageId: "thought" });
    f.emit({ type: "tool_call_streaming", toolCallId: "live-call", toolName: "bash", preview });
    await screen.findByText("思考了 1 秒");
    f.record.events.push({ id: "thought", schemaVersion: 2, sessionId: "reloaded", agentRunId: "live-run", type: "assistant_message", timestamp: new Date().toISOString(), payload: { content: [{ type: "reasoning", text: "Wait for the user's approval." }] } });
    f.setPending([{ requestId: "live-approval", toolName: "bash", summary: "Execute command", reason: justification, command, createdAt: Date.now(), expiresAt: Date.now() + 60_000, recovery: { agentRunId: "live-run", toolCallId: "live-call", preview } }]);
    f.emit({ type: "agent_run_started", recoveredReset: true });
    f.emit({ type: "live_output_baseline", revision: 10, segments: [] });
    f.emit({ type: "tool_approval_required", toolCallId: "live-call", requestId: "live-approval", toolName: "bash", summary: "Execute command", reason: justification });
    const button = await screen.findByRole("button", { name: decision === "once" ? "运行" : "拒绝" });
    await waitFor(() => expect(screen.getAllByText("思考了 1 秒")).toHaveLength(1));
    expect(screen.getByText(justification)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(intent))).toBeInTheDocument();
    expect(f.view.container.querySelector(".bash-approval-command")).toHaveTextContent(`$ ${command}`);
    expect(screen.queryByText(/Waiting for Bash result/)).not.toBeInTheDocument();
    // Another reconnect of the same run must retain the already carried timing too.
    f.emit({ type: "agent_run_started", recoveredReset: true });
    f.emit({ type: "live_output_baseline", revision: 11, segments: [] });
    f.emit({ type: "tool_approval_required", toolCallId: "live-call", requestId: "live-approval", toolName: "bash", summary: "Execute command", reason: justification });
    await waitFor(() => expect(screen.getAllByText("思考了 1 秒")).toHaveLength(1));
    expect(f.view.container.querySelector(".bash-approval-command")).toHaveTextContent(`$ ${command}`);
    await userEvent.click(await screen.findByRole("button", { name: button.textContent! }));
    expect(f.decide).toHaveBeenCalledWith({ requestId: "live-approval", decision });
    f.clear(); f.emit({ type: "agent_run_finished" });
    await waitFor(() => expect(screen.queryByLabelText("停止 Agent")).not.toBeInTheDocument());
    expect(screen.queryByText("思考了 1 秒")).not.toBeInTheDocument();
    // A late reset for the finished run cannot resurrect its tool or local timing.
    f.emit({ type: "agent_run_started", recoveredReset: true });
    expect(screen.queryByLabelText("停止 Agent")).not.toBeInTheDocument();
  });
}

it("drops an unfinished thinking segment at reset and takes its text from the live baseline", async () => {
  const f = fixture(true);
  await screen.findByLabelText("停止 Agent");
  f.emit({ type: "agent_run_started" });
  f.emit({ type: "assistant_thinking_delta", delta: "unfinished", messageId: "draft" });
  f.emit({ type: "agent_run_started", recoveredReset: true });
  f.emit({ type: "live_output_baseline", revision: 20, segments: [{ kind: "thinking", messageId: "draft", text: "fresh baseline. " }] });
  const title = await screen.findByText(/fresh baseline/);
  expect(title).toHaveAttribute("data-shimmer-text", expect.stringContaining("思考中"));
  expect(screen.queryByText(/unfinished/)).not.toBeInTheDocument();
  expect(screen.queryByText(/思考了/)).not.toBeInTheDocument();
});

it("does not carry a previous run's completed thinking into a new recovered run", async () => {
  const f = fixture(true);
  await screen.findByLabelText("停止 Agent");
  f.emit({ type: "agent_run_started" });
  f.emit({ type: "assistant_thinking_delta", delta: "previous thought" });
  f.emit({ type: "assistant_text_delta", delta: "previous answer" });
  await screen.findByText("思考了 1 秒");
  f.emit({ type: "agent_run_started", agentRunId: "next-run", recoveredReset: true });
  f.emit({ type: "live_output_baseline", agentRunId: "next-run", revision: 30, segments: [{ kind: "thinking", messageId: "next", text: "next thought. " }] });
  expect(await screen.findByText(/next thought/)).toHaveAttribute("data-shimmer-text", expect.stringContaining("思考中"));
  expect(screen.queryByText("思考了 1 秒")).not.toBeInTheDocument();
  f.emit({ type: "agent_run_finished", agentRunId: "next-run" });
  await waitFor(() => expect(screen.queryByLabelText("停止 Agent")).not.toBeInTheDocument());
});

for (const tool of [
  { name: "list_directory", allow: "允许", preview: { kind: "directory_list" as const, path: "/outside/templates", displayText: "Listed templates" } },
  // 插件修改有自己的审批卡，按钮叫「批准」。
  { name: "plugin_edit_submit", allow: "批准", preview: { kind: "generic" as const, title: "plugin_edit_submit", content: "Prepare candidate" } },
]) {
  it(`restores an actionable approval for ${tool.name} after reload`, async () => {
    const f = fixture(false, tool);
    await userEvent.click(await screen.findByRole("button", { name: tool.allow }));
    expect(f.decide).toHaveBeenCalledWith({ requestId: "live-approval", decision: "once" });
    f.clear();
    f.emit({ type: "agent_run_finished" });
    await waitFor(() => expect(screen.queryByRole("button", { name: tool.allow })).not.toBeInTheDocument());
  });
}

// 窗口必改 07：同一轮的实时 run（切走时错过了审批事件）也要把仍在等的审批挂回卡片；答过的请求号不会被旧结果带回。
it("attaches a still-pending approval to a live-started run of the same runId", async () => {
  const f = fixture(true);
  await screen.findByLabelText("停止 Agent");
  f.emit({ type: "agent_run_started" });
  expect(screen.queryByRole("button", { name: "拒绝" })).not.toBeInTheDocument();
  f.setPending([{ requestId: "late-approval", toolName: "read_file", reason: "outside workspace", summary: "Read fixture", createdAt: Date.now(), expiresAt: Date.now() + 60_000,
    recovery: { agentRunId: "live-run", toolCallId: "late-call", preview: { kind: "read", filePath: "/tmp/fixture.txt", displayText: "Read fixture" } } }]);
  // 任何一次审批相关事件都会按会话重读待答列表。
  f.emit({ type: "tool_approval_resolved", toolCallId: "other-call", requestId: "other-approval", decision: "once" });
  const reject = await screen.findByRole("button", { name: "拒绝" });
  await userEvent.click(reject);
  expect(f.decide).toHaveBeenCalledWith({ requestId: "late-approval", decision: "deny" });
});

it("a request already resolved in this window is not put back by a slower pending list", async () => {
  const f = fixture(true);
  await screen.findByLabelText("停止 Agent");
  f.emit({ type: "agent_run_started" });
  const stale = { requestId: "done-approval", toolName: "read_file", reason: "outside workspace", summary: "Read fixture", createdAt: Date.now(), expiresAt: Date.now() + 60_000,
    recovery: { agentRunId: "live-run", toolCallId: "done-call", preview: { kind: "read" as const, filePath: "/tmp/fixture.txt", displayText: "Read fixture" } } };
  f.emit({ type: "tool_approval_resolved", toolCallId: "done-call", requestId: "done-approval", decision: "once" });
  f.setPending([stale]);
  f.emit({ type: "tool_approval_resolved", toolCallId: "other-call", requestId: "other-approval", decision: "once" });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
  expect(screen.queryByRole("button", { name: "拒绝" })).not.toBeInTheDocument();
});

// 窗口第二轮必改 1：同一轮的重订阅重置（recoveredReset）不能把刚挂回的审批卡抹掉；查询和重置谁先到都成立。
describe("pending approval across a same-run observation reset", () => {
  it("query first, then reset: the restored card survives even while the re-query is still in flight", async () => {
    const f = fixture();
    await screen.findByRole("button", { name: "拒绝" });
    // 重置之后的那次重读还没回来：卡只能靠重置前带过去。
    overrideBridge({ "approvals.listPending": vi.fn(() => new Promise<PendingApprovalInfo[]>(() => undefined)) });
    f.emit({ type: "agent_run_started", recoveredReset: true });
    expect(screen.getByRole("button", { name: "拒绝" })).toBeInTheDocument();
    // 主进程不会再推 required：卡仍可答，且按请求号只有一张。
    expect(screen.getAllByRole("button", { name: "拒绝" })).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "拒绝" }));
    expect(f.decide).toHaveBeenCalledWith({ requestId: "live-approval", decision: "deny" });
  });

  it("reset first, then the query lands: the card is attached once", async () => {
    const f = fixture(true);
    await screen.findByLabelText("停止 Agent");
    f.setPending([{ requestId: "late-approval", toolName: "read_file", reason: "outside workspace", summary: "Read fixture", createdAt: Date.now(), expiresAt: Date.now() + 60_000,
      recovery: { agentRunId: "live-run", toolCallId: "late-call", preview: { kind: "read", filePath: "/tmp/fixture.txt", displayText: "Read fixture" } } }]);
    f.emit({ type: "agent_run_started", recoveredReset: true });
    await screen.findByRole("button", { name: "拒绝" });
    expect(screen.getAllByRole("button", { name: "拒绝" })).toHaveLength(1);
    // 再来一次重置：仍是一张。
    f.emit({ type: "agent_run_started", recoveredReset: true });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    expect(screen.getAllByRole("button", { name: "拒绝" })).toHaveLength(1);
  });

  it("an answered, expired or other-run request does not come back through a reset", async () => {
    const f = fixture();
    await screen.findByRole("button", { name: "拒绝" });
    await userEvent.click(screen.getByRole("button", { name: "拒绝" }));
    f.clear();
    f.emit({ type: "tool_approval_resolved", toolCallId: "live-call", requestId: "live-approval", decision: "deny" });
    f.emit({ type: "agent_run_started", recoveredReset: true });
    f.setPending([
      { requestId: "expired", toolName: "read_file", reason: "", summary: "", createdAt: 1, expiresAt: Date.now() - 1000, recovery: { agentRunId: "live-run", toolCallId: "c-expired", preview: { kind: "read", filePath: "/tmp/a", displayText: "a" } } },
      { requestId: "other-run", toolName: "read_file", reason: "", summary: "", createdAt: 1, expiresAt: Date.now() + 60_000, recovery: { agentRunId: "another-run", toolCallId: "c-other", preview: { kind: "read", filePath: "/tmp/b", displayText: "b" } } },
    ]);
    f.emit({ type: "tool_approval_resolved", toolCallId: "x", requestId: "x", decision: "once" });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    expect(screen.queryByRole("button", { name: "拒绝" })).not.toBeInTheDocument();
  });
});

it("shows a restored answer at once even when React batches the same-run reset and snapshot", async () => {
  const f = fixture(true);
  await screen.findByLabelText("停止 Agent");
  f.emit({ type: "agent_run_started" });
  f.emit({ type: "assistant_text_delta", delta: "原文", messageId: "draft" });
  await screen.findByText("原文");
  const text = "原文" + "后台生成的回复".repeat(20);
  await act(async () => {
    f.emit({ type: "agent_run_started", recoveredReset: true });
    f.emit({ type: "live_output_baseline", revision: 20, segments: [{ kind: "text", messageId: "draft", text }] });
  });
  expect(document.body).toHaveTextContent(text);
});
