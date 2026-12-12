import { expect, it, vi } from "vitest";
import { toolEntryToBlock } from "@actspace/client/live";
import { projectChatWindow } from "@actspace/client/sessions";
import { coreEvent, RUNTIME_FIXED_RENDERER_CHANNELS as channels } from "@actspace/shared/runtime-v2";
import { Approvals } from "../remote-hosts/approvals";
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

it.each(["", "connected"])("keeps source and the actual tool in history for host %s, without mutating the journal", hostId => {
  const terminal = { ...call, seq: 1, type: "tool/result", data: { ...ids, ...result } };
  const page = desktopRemotePage(hostId, {
    sessionId: "s", snapshot, window: { events: [call, terminal] }, projection: { throughJournalSeq: 1, values: {} },
  });
  const record = projectChatWindow(page);
  expect(record.events[0].payload).toMatchObject({ name: "bash", arguments: {} });
  expect(record.events[1].payload).toMatchObject({ toolCallId: ids.callId, toolName: "bash", origin, uiPreview: { kind: "bash", command: "" } });
  // The existing renderer joins tool_result.origin to the block by the call id in renderKey.
  expect(record.messageBlocks).toContainEqual(expect.objectContaining({ kind: "bash", renderKey: "turn:run:tool:loan" }));
  expect(call.data).toMatchObject({ name: "remote_hand", args: { args: "[REDACTED]" } });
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
  expect(await approvals.list("s")).toMatchObject([{ ...expected, recovery: { toolCallId: "loan", preview: { kind: "bash", command: "pwd", commandPreview: "pwd" } } }]);
});
