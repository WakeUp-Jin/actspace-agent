import { expect, it, vi } from "vitest";
import { createEmptyStreamingState, createLiveRunStore, FixedRendererStreamAdapter, toolEntryToBlock } from "@actspace/client/live";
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

it.each(["bash", "pwsh"])("redacts borrowed %s before the first preview and keeps local commands unchanged", (tool) => {
  const marker = "token-abcdefgh12345678";
  const command = "sleep 9; printf safe; : " + marker;
  const masked = "sleep 9; printf safe; : [REDACTED]";
  const hand = new HandPresentation();
  const stream = new FixedRendererStreamAdapter();
  const send = vi.fn();
  stream.subscribe(event => send(hand.output(event)));
  const borrowed = { ...args, tool, args: { command, intent: marker, justification: marker, cwd: "/" + marker } };
  const emit = event => stream.accept(hand.input({ ...ids, ...event }));
  emit({ kind: "tool-call-delta", argumentsDelta: JSON.stringify(borrowed) });
  emit({ kind: "tool-prepared", arguments: borrowed });
  emit({ kind: "tool-started" });
  emit({ kind: "tool-finished", result: { ...result, detail: [{ label: "origin", value: { ...origin, tool } }] }, resultEventId: "v2-1" });
  const rows = send.mock.calls.map(([row]) => row);
  expect(rows.map(row => row.type)).toEqual(["tool_call_streaming", "tool_call_streaming", "tool_started", "tool_finished"]);
  expect(JSON.stringify(rows)).not.toContain(marker);
  for (const row of rows.slice(1)) {
    const server = row.type === "tool_finished" ? "EV2" : args.server;
    expect(row.preview).toMatchObject({ kind: "bash", command: masked, commandPreview: server + " · " + masked });
    expect(JSON.stringify(toolEntryToBlock(ids.callId, row, time))).not.toContain(marker);
  }
  expect(borrowed.args.command).toBe(command);
  emit({ kind: "tool-prepared", callId: "long", arguments: { ...args, tool, args: { command: command + "😀".repeat(3000) } } });
  const long = send.mock.lastCall[0].preview.command;
  expect(long).toMatch(/^sleep 9; printf safe; : \[REDACTED\]😀+…\[truncated\]$/u);
  expect(long.length).toBeLessThanOrEqual(4096);
  emit({ kind: "tool-prepared", name: tool, callId: "local", arguments: { command } });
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

it.each(["bash", "pwsh"])("restores an actionable borrowed %s request without a live push or a readable journal", async tool => {
  const origin = { serverId: "host-2", serverName: "EV2", tool };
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
    agentRunId: ids.agentRunId, toolCallId: ids.callId, preview: { kind: "bash", command, title: "EV2 · " + tool, commandPreview: "EV2 · " + command },
  } });
  expect(toolEntryToBlock(ids.callId, {
    toolName: pending.toolName, preview: pending.recovery.preview, approvalPending: true, approvalRequestId: pending.requestId,
  }, time, ids.agentRunId)).toMatchObject({ kind: "bash", status: "pending", command, approvalRequestId: ids.requestId });
  expect(await approvals.decide({ requestId: pending.requestId, decision: "once" })).toEqual({ ok: true });
  expect(rpc).toHaveBeenLastCalledWith("approvals.decide", { sessionId: "s", requestId: "req", kind: "once" });
});

it("retains the approval's source during live delivery and pending-card recovery", async () => {
  const request = { ...ids, toolName: "remote_hand", origin, handCommand: "pwd", handIntent: "verify [REDACTED]", resources: [], reasons: [], requestedAt: time, expiresAt: time };
  const send = vi.fn();
  const approvals = new Approvals(new DesktopRpc({ call: vi.fn().mockResolvedValueOnce([request])
    .mockResolvedValueOnce({ journal: [call], snapshot }) }), send);
  approvals.publish("", { kind: "approvals", sessionId: "s", requests: [request] });
  const expected = { requestId: ids.requestId, toolName: "remote_hand", origin, command: "pwd" };
  expect(call.data.args.args).toBe("[REDACTED]");
  const preview = { kind: "bash", command: "pwd", commandPreview: "EV2 · pwd", intent: request.handIntent };
  expect(send).toHaveBeenCalledWith(channels.agentStream, expect.objectContaining({
    ...expected, type: "tool_approval_required", preview: expect.objectContaining(preview),
  }));
  expect(await approvals.list("s")).toMatchObject([{ ...expected, recovery: { toolCallId: "loan", preview } }]);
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

// Send the real bridge events through the client reducer. On a fresh watch the
// first live packet after approval is started locally and finished on a hand.
async function approvalRound(tool: string, access: string, borrowed: boolean, restored: boolean) {
  const pendingOrigin = borrowed ? { ...origin, tool } : undefined;
  const name = borrowed ? "remote_hand" : tool;
  const path = "/peer/[REDACTED].txt";
  const command = "printf [REDACTED]";
  const localArgs = { path, command, justification: "reason" };
  const request = { ...ids, toolName: name, origin: pendingOrigin, requestedAt: time, expiresAt: time,
    reasons: [{ code: "ask", message: "reason" }], ...(borrowed && tool === "bash" ? { handCommand: command } : {}),
    resources: tool === "bash" ? [{ kind: "process", noSandbox: true }] : [{ kind: "file", access, path }] };
  const position = { subscriptionId: "sub", generation: 1, cursor: 0, epoch: "epoch", sourceHostId: "", sourceEpoch: "epoch" };
  const transport = vi.fn(async method => {
    if (method === "sessions.observe") return { ...position, snapshot: {
      observation: { sessionId: "s", snapshot: { ...snapshot, workspaceRoot: "/local" } },
      tasks: { runs: [{ runId: "run", state: "running" }] }, approvals: restored ? [request] : [], output: null,
    } };
    if (method === "approvals.list") return [request];
    if (method === "sessions.tool") return { journal: [{ type: "tool/call", data: { ...ids, name, args: localArgs } }], snapshot };
    throw new Error(method);
  });
  const rpc = new DesktopRpc({ call: transport });
  const store = createLiveRunStore();
  store.start({ ...ids, state: createEmptyStreamingState(), userBlock: null, aborting: false });
  const send = vi.fn((channel, event) => {
    if (channel === channels.agentStream) store.applyStreamEvent(event, () => undefined);
  });
  const approvals = new Approvals(rpc, send, (id, item) => watches.prepared(id, item));
  const publish = vi.fn((host, event) => approvals.publish(host, event));
  const watches = new Observations(rpc, { send, approvals: publish, child: vi.fn(), invalidate: vi.fn() });
  watches.select(["s"]);
  watches.online("epoch");
  let cursor = 0;
  const emit = value => watches.accept({ ...position, value, cursor: ++cursor });
  const live = fields => emit({ kind: "live", event: { ...ids, name, ...fields } });
  const row = () => store.view("s").blocks[0];
  try {
    await vi.waitFor(() => expect(publish).toHaveBeenCalled(), { interval: 2 });
    if (!restored) {
      live({ kind: "tool-prepared", arguments: borrowed
        ? { ...args, tool, args: { path: "different", command: "different" } } : localArgs });
      if (borrowed) live({ kind: "tool-started" });
      emit({ kind: "approvals", sessionId: "s", requests: [request] });
    }
    const event = send.mock.calls.map(([, item]) => item).find(item => item.type === "tool_approval_required");
    const [pending] = await approvals.list("s");
    expect(event.preview).toEqual(pending.recovery.preview);
    expect(event.preview).toBeDefined();
    expect(event.origin).toEqual(pendingOrigin);
    expect(event.summary).toBe(pending.summary);
    if (tool !== "bash") expect(event.summary).toBe(({ read: "读取", write: "写入", delete: "删除" })[access] + " " + path);
    expect(transport.mock.calls.filter(([method]) => method === "sessions.tool")).toHaveLength(restored && !borrowed ? 1 : 0);
    expect(row()).toMatchObject({ status: "pending", approvalRequestId: "req" });
    const card = row();
    emit({ kind: "approvals", sessionId: "s", requests: [], settled: { request, decision: { kind: "once" } } });
    if (!borrowed) live({ kind: "tool-started" });
    const running = row();
    expect(running.status).toBe("running");
    live({ kind: "tool-finished", resultEventId: "done", result: { ...result,
      modelOutput: [{ type: "text", text: "output" }], detail: borrowed ? [{ label: "origin", value: pendingOrigin }] : [] } });
    const finished = row();
    expect(finished.status).toBe(tool === "bash" ? "success" : "completed");
    expect(JSON.stringify([card, running, finished])).not.toContain("different");
    if (tool === "bash") {
      expect(card).toMatchObject({ command, justification: "reason", sandboxed: false });
      expect(running).toMatchObject({ command, commandPreview: borrowed ? "EV2 · " + command : command });
      expect(finished).toMatchObject({ command, stdout: "output" });
    } else if (tool === "custom") {
      expect(card.title).toContain(path);
      expect(running.title).toBe(borrowed ? "EV2 · custom" : "custom");
      expect(finished.title).toBe(running.title);
    } else {
      const field = tool === "list_directory" ? "path" : "filePath";
      expect(JSON.stringify(card)).toContain(path);
      for (const block of [running, finished]) {
        expect(block[field]).toBe(path);
        expect(block.origin).toEqual(pendingOrigin);
      }
      if (tool === "write_file" || tool === "edit_file") expect(running.generationProgress.phase).toBe("saving");
    }
    return { preview: event.preview, card, running, finished };
  } finally { watches.offline(); }
}

for (const borrowed of [false, true]) {
  it.each([["bash", "execute"], ["read_file", "read"], ["list_directory", "read"], ["write_file", "write"],
    ["edit_file", "write"], ["delete_file", "delete"], ["custom", "write"]])(
    (borrowed ? "borrowed" : "local") + " %s has identical approval, running and result targets on resubscription",
    async (tool, access) => {
      const live = await approvalRound(tool, access, borrowed, false);
      const restored = await approvalRound(tool, access, borrowed, true);
      for (const value of [live, restored]) {
        for (const block of [value.card, value.running, value.finished]) delete block.createdAt;
      }
      expect(restored).toEqual(live);
    });
}

it("projects a withheld directory as unknown in history without reading a nested path", () => {
  const source = { ...origin, tool: "list_directory" };
  const raw = { ...call, data: { ...call.data, args: { ...args, tool: source.tool, args: { path: "/private/not-a-display-field" } } } };
  const terminal = { ...call, seq: 1, type: "tool/result", data: { ...ids, ...result, modelOutput: [{ type: "text", text: "mark.txt" }],
    detail: [{ label: "origin", value: source }, { label: "result", value: { entryCount: 1 } }] } };
  const page = desktopRemotePage("", {
    sessionId: "s", snapshot: { ...snapshot, tools: [{ ...snapshot.tools[0], name: source.tool, origin: source }] },
    window: { events: [raw, terminal] }, projection: { throughJournalSeq: 1, values: {} },
  });
  const history = projectChatWindow(page);
  expect(JSON.stringify(history)).not.toContain("not-a-display-field");
  expect(history.messageBlocks).toContainEqual(expect.objectContaining({
    kind: "directory_list", path: "[REDACTED]", entryCount: 1, resultPreview: ["mark.txt"],
  }));
});

it.each([true, false])("uses only a matching historical approval for the directory target (matching=%s)", matching => {
  const source = { ...origin, tool: "list_directory" };
  const target = "/peer/catalog-[REDACTED]";
  const start = { ...call, data: { ...call.data, args: { ...args, tool: source.tool, args: "[REDACTED]" } } };
  const ask = { ...call, seq: 1, type: "permission/asked", data: { ...ids, toolName: "remote_hand",
    origin: matching ? source : { ...source, serverId: "other" }, resources: [{ kind: "file", access: "read", path: target }] } };
  const terminal = { ...call, seq: 2, type: "tool/result", data: { ...ids, ...result,
    detail: [{ label: "origin", value: source }, { label: "result", value: { entryCount: 4 } }] } };
  const page = desktopRemotePage("", {
    sessionId: "s", snapshot: { ...snapshot, tools: [{ ...snapshot.tools[0], name: source.tool, origin: source }] },
    window: { events: [start, ask, terminal] }, projection: { throughJournalSeq: 2, values: {} },
  });
  const history = projectChatWindow(page);
  expect(history.events[0].payload.arguments).toEqual({});
  expect(history.messageBlocks).toContainEqual(expect.objectContaining({
    kind: "directory_list", path: matching ? target : "[REDACTED]", entryCount: 4,
  }));
});

it.each([false, true])("keeps a generic tool's actual identity in history (borrowed=%s)", borrowed => {
  const source = borrowed ? { ...origin, tool: "custom" } : undefined;
  const name = borrowed ? "remote_hand" : "custom";
  const start = { ...call, data: { ...call.data, name, args: borrowed
    ? { ...args, tool: "custom", args: { path: "private-input" } } : {} } };
  const ask = { ...call, seq: 1, type: "permission/asked", data: { ...ids, name, toolName: name, origin: source,
    resources: [{ kind: "file", access: "write", path: "display.txt" }] } };
  const terminal = { ...call, seq: 2, type: "tool/result", data: { ...ids, name, ...result,
    detail: source ? [{ label: "origin", value: source }] : [] } };
  const page = desktopRemotePage("", {
    sessionId: "s", snapshot: { ...snapshot, tools: [{ ...snapshot.tools[0], name: "custom", origin: source }] },
    window: { events: [start, ask, terminal] }, projection: { throughJournalSeq: 2, values: {} },
  });
  const history = projectChatWindow(page);
  expect(JSON.stringify(history)).not.toContain("private-input");
  const block = history.messageBlocks.find(item => item.kind === "tool");
  const payload = history.events.find(event => event.type === "tool_result")?.payload;
  expect(payload).toMatchObject({ toolName: "custom", toolCallId: ids.callId, status: "completed", ok: true });
  expect(payload.origin).toEqual(source);
  expect(block).toMatchObject({ title: "custom", content: "ok", renderKey: `turn:${ids.agentRunId}:tool:${ids.callId}` });
});
