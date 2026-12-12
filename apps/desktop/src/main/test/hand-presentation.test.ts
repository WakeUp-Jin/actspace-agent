import { expect, it, vi } from "vitest";
import { FixedRendererStreamAdapter, toolEntryToBlock } from "@actspace/client/live";
import { projectChatEvents, projectChatWindow } from "@actspace/client/sessions";
import { createMessageBlocks } from "@actspace/shared";
import { coreEvent, RUNTIME_FIXED_RENDERER_CHANNELS as channels } from "@actspace/shared/runtime-v2";
import { Approvals } from "../remote-hosts/approvals";
import { HandPresentation } from "../remote-hosts/hand-presentation";
import { Observations } from "../remote-hosts/observations";
import { desktopRemotePage } from "../remote-hosts/projection";
import { DesktopRpc } from "../service";

const ids = { sessionId: "s", agentRunId: "run", turnId: "t", stepId: "step", requestId: "req", callId: "loan", name: "remote_hand" };
const origin = { serverId: "host-2", serverName: "EV2", tool: "bash" };
const args = { action: "call", server: "short-2", tool: "bash", args: { command: "pwd" } };
const time = "2026-12-12T00:00:00Z";
const call = { ...coreEvent("tool/call", { ...ids, pluginId: "actspace.tool-remote-hand", args }), sessionId: "s", seq: 0, time };
const result = { status: "completed", summary: "ok", modelOutput: [], artifacts: [], detail: [{ label: "origin", value: origin }] };
const snapshot = {
  sessionId: "s", historyGeneration: 0, metadata: {}, activity: {}, sessionGrants: [],
  tools: [{ name: "bash", callId: ids.callId, state: "completed", origin, detail: [], artifacts: [], modelOutput: null }],
  messages: [{ messageId: "m", kind: "tool-result", callId: ids.callId }],
};

it("sends actual names and visible source labels over the existing live bridge without changing the command", async () => {
  const position = { subscriptionId: "sub", generation: 1, cursor: 0, epoch: "epoch", sourceHostId: "", sourceEpoch: "epoch" };
  const rpc = new DesktopRpc({ call: vi.fn().mockResolvedValue({ ...position, snapshot: {
    observation: { sessionId: "s", snapshot }, tasks: { runs: [] }, approvals: [], output: null,
  } }) });
  const callbacks = { send: vi.fn(), child: vi.fn(), approvals: vi.fn(), invalidate: vi.fn() };
  const watches = new Observations(rpc, callbacks);
  watches.select(["s"]);
  watches.online("epoch");
  try {
    await vi.waitFor(() => expect(callbacks.approvals).toHaveBeenCalled());
    let cursor = 0;
    const emit = event => watches.accept({ ...position, cursor: ++cursor, value: { kind: "live", event: { ...ids, ...event } } });
    emit({ kind: "tool-call-delta", argumentsDelta: "{" });
    emit({ kind: "tool-prepared", arguments: args });
    emit({ kind: "tool-started" });
    emit({ kind: "tool-finished", result, resultEventId: "v2-1" });
    emit({ kind: "tool-prepared", callId: "read", arguments: { ...args, tool: "read_file", args: { path: "file" } } });
    emit({ kind: "tool-prepared", callId: "list", arguments: { action: "list", server: "EV2" } });
    const rows = callbacks.send.mock.calls.filter(([channel]) => channel === channels.agentStream).map(([, row]) => row);
    expect(rows.map(row => row.toolName)).toEqual(["remote_hand", "bash", "bash", "bash", "read_file", "remote_hand"]);
    expect(rows[2].preview).toMatchObject({ command: "pwd", commandPreview: "short-2 · pwd" });
    expect(toolEntryToBlock(ids.callId, rows[3], time)).toMatchObject({ kind: "bash", command: "pwd", commandPreview: "EV2 · pwd" });
    expect(toolEntryToBlock("read", rows[4], time)).toMatchObject({ kind: "tool", title: "short-2 · read_file" });
    expect(rows[5].preview.title).toBe("remote_hand");
  } finally { watches.offline(); }
});

it("redacts borrowed Bash before the first preview and keeps local Bash unchanged", () => {
  const marker = "token-abcdefgh12345678";
  const command = "sleep 9; printf safe; : " + marker;
  const masked = "sleep 9; printf safe; : [REDACTED]";
  const hand = new HandPresentation();
  const stream = new FixedRendererStreamAdapter();
  const send = vi.fn();
  stream.subscribe(event => send(hand.output(event)));
  const borrowed = { ...args, args: { command, intent: marker, justification: marker, cwd: "/" + marker } };
  const emit = event => stream.accept(hand.input({ ...ids, ...event }));
  emit({ kind: "tool-call-delta", argumentsDelta: JSON.stringify(borrowed) });
  emit({ kind: "tool-prepared", arguments: borrowed });
  emit({ kind: "tool-started" });
  emit({ kind: "tool-finished", result, resultEventId: "v2-1" });
  const rows = send.mock.calls.map(([row]) => row);
  expect(rows.map(row => row.type)).toEqual(["tool_call_streaming", "tool_call_streaming", "tool_started", "tool_finished"]);
  expect(JSON.stringify(rows)).not.toContain(marker);
  for (const row of rows.slice(1)) {
    const server = row.type === "tool_finished" ? "EV2" : args.server;
    expect(row.preview).toMatchObject({ kind: "bash", command: masked, commandPreview: server + " · " + masked });
    expect(JSON.stringify(toolEntryToBlock(ids.callId, row, time))).not.toContain(marker);
  }
  expect(borrowed.args.command).toBe(command);
  emit({ kind: "tool-prepared", callId: "long", arguments: { ...args, args: { command: command + "😀".repeat(3000) } } });
  const long = send.mock.lastCall[0].preview.command;
  expect(long).toMatch(/^sleep 9; printf safe; : \[REDACTED\]😀+…\[truncated\]$/u);
  expect(long.length).toBeLessThanOrEqual(4096);
  emit({ kind: "tool-prepared", name: "bash", callId: "local", arguments: { command } });
  expect(send.mock.lastCall[0].preview).toMatchObject({ command, commandPreview: command });
  stream.dispose();
});

it.each(["", "connected"])("keeps source and the actual tool in history for host %s, without mutating the journal", hostId => {
  const terminal = { ...call, seq: 1, type: "tool/result", data: { ...ids, ...result } };
  const page = desktopRemotePage(hostId, {
    sessionId: "s", snapshot, window: { events: [call, terminal] }, projection: { throughJournalSeq: 1, values: {} },
  });
  const record = projectChatWindow(page);
  expect(record.events[0].payload).toMatchObject({ name: "bash", arguments: {} });
  expect(record.events[1].payload).toMatchObject({ toolCallId: ids.callId, toolName: "bash", origin, uiPreview: { kind: "bash", command: "" } });
  const expected = expect.objectContaining({
    kind: "bash", renderKey: "turn:run:tool:loan", title: "EV2 · bash", commandPreview: "EV2 · bash", command: "",
  });
  expect(record.messageBlocks).toContainEqual(expected);
  const detail = projectChatEvents(page.snapshot, page.window.events);
  expect(createMessageBlocks(detail)).toContainEqual(expected);
  expect(call.data).toMatchObject({ name: "remote_hand", args: { args: "[REDACTED]" } });
});

it("restores an actionable borrowed Bash request without a live push or a readable journal", async () => {
  const command = "printf safe; : [REDACTED]";
  const request = { ...ids, toolName: "remote_hand", origin, handCommand: command, resources: [], reasons: [],
    requestedAt: time, expiresAt: "2026-12-12T03:00:00Z" };
  const rpc = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([request])
    .mockResolvedValueOnce([request]).mockResolvedValueOnce(null);
  const approvals = new Approvals(new DesktopRpc({ call: rpc }), vi.fn());
  const expected = { requestId: ids.requestId, toolName: "remote_hand", origin, command };
  expect(await approvals.list()).toMatchObject([expected]);
  const [pending] = await approvals.list(ids.sessionId);
  expect(pending).toMatchObject({ ...expected, recovery: {
    agentRunId: ids.agentRunId, toolCallId: ids.callId, preview: { kind: "bash", command, title: "EV2 · bash", commandPreview: "EV2 · " + command },
  } });
  expect(toolEntryToBlock(ids.callId, {
    toolName: pending.toolName, preview: pending.recovery.preview, approvalPending: true, approvalRequestId: pending.requestId,
  }, time, ids.agentRunId)).toMatchObject({ kind: "bash", status: "pending", command, approvalRequestId: ids.requestId });
  expect(await approvals.decide({ requestId: pending.requestId, decision: "once" })).toEqual({ ok: true });
  expect(rpc).toHaveBeenLastCalledWith("approvals.decide", { sessionId: "s", requestId: "req", kind: "once" });
});

it("retains the approval's source during live delivery and pending-card recovery", async () => {
  const request = { ...ids, toolName: "remote_hand", origin, handCommand: "pwd", resources: [], reasons: [], requestedAt: time, expiresAt: time };
  const send = vi.fn();
  const approvals = new Approvals(new DesktopRpc({ call: vi.fn().mockResolvedValueOnce([request])
    .mockResolvedValueOnce({ journal: [call], snapshot }) }), send);
  approvals.publish("", { kind: "approvals", sessionId: "s", requests: [request] });
  const expected = { requestId: ids.requestId, toolName: "remote_hand", origin, command: "pwd" };
  expect(call.data.args.args).toBe("[REDACTED]");
  expect(send).toHaveBeenCalledWith(channels.agentStream, expect.objectContaining({ ...expected, type: "tool_approval_required" }));
  expect(await approvals.list("s")).toMatchObject([{ ...expected, recovery: { toolCallId: "loan", preview: { kind: "bash", command: "pwd", commandPreview: "EV2 · pwd" } } }]);
});

it("restores the borrowed Bash explanation and running label solely from approval display fields", async () => {
  const justification = "Print [REDACTED]";
  const request = { ...ids, toolName: "remote_hand", origin, handCommand: "printf [REDACTED]",
    resources: [{ kind: "process", noSandbox: true }], reasons: [
      { code: "ask", message: justification }, { code: "remote-no-sandbox", message: "No sandbox" },
    ], requestedAt: time, expiresAt: time };
  const rpc = vi.fn().mockResolvedValueOnce([request]);
  const [item] = await new Approvals(new DesktopRpc({ call: rpc }), vi.fn()).list("s");
  expect(rpc).toHaveBeenCalledOnce();
  const entry = { toolName: item.toolName, preview: item.recovery.preview, approvalRequestId: item.requestId };
  expect(item.reason).toBe(justification + "\nNo sandbox");
  expect(toolEntryToBlock("loan", { ...entry, approvalPending: true }, time)).toMatchObject({
    status: "pending", justification, command: request.handCommand, sandboxed: false,
  });
  expect(toolEntryToBlock("loan", entry, time)).toMatchObject({
    status: "running", title: "EV2 · bash", commandPreview: "EV2 · printf [REDACTED]", command: request.handCommand,
  });
});

it.each(["/peer/two.txt", "/peer/[REDACTED].txt"])("restores only the approved read target %s without consulting arguments or grants", async path => {
  const request = { ...ids, toolName: "remote_hand", origin: { ...origin, tool: "read_file" }, reasons: [],
    resources: [{ kind: "file", access: "write", path: "/other" }, { kind: "file", access: "read", path }],
    grantSuggestions: [], requestedAt: time, expiresAt: time };
  const rpc = vi.fn().mockResolvedValueOnce([request]);
  const [item] = await new Approvals(new DesktopRpc({ call: rpc }), vi.fn()).list("s");
  expect(rpc).toHaveBeenCalledOnce();
  expect(item).toMatchObject({ origin: request.origin, recovery: { preview: { kind: "read", filePath: path } } });
});

it("keeps local Bash recovery on its local preview without a server prefix", async () => {
  const local = { ...ids, name: "bash", toolName: "bash", reasons: [], resources: [], requestedAt: time, expiresAt: time };
  const rpc = vi.fn().mockResolvedValueOnce([local]).mockResolvedValueOnce({
    journal: [{ type: "tool/call", data: { ...local, args: { command: "pwd", justification: "Local" } } }], snapshot: { tools: [] },
  });
  const [item] = await new Approvals(new DesktopRpc({ call: rpc }), vi.fn()).list("s");
  expect(item.recovery.preview).toMatchObject({ kind: "bash", title: "Bash command", commandPreview: "pwd", justification: "Local" });
});
