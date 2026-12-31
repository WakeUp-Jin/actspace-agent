import { describe, expect, it } from "vitest";
import { COMPUTER_USE_RENDERER_ID, type RuntimeStreamEvent } from "@actspace/shared";
import type { RuntimeSessionSnapshot, RuntimeToolView, SessionEventEnvelopeV1 } from "@actspace/shared/runtime-v2";
import { projectChatEvents, projectChatSession, projectChatWindow, projectSubagentTranscript } from "../sessions/chat.js";
import { createEmptyStreamingState, createLiveRunStore, FixedRendererStreamAdapter } from "../live/index.js";
import { toolEntryToBlock } from "../live/stream-blocks.js";
import { toolPreview } from "../sessions/tool-card.js";

// 14 T12：投影出的事件带来源 envelope 的 seq；由多条 envelope 合成的 subagent 块只带 runId。
function snapshot(messageIds: string[]): RuntimeSessionSnapshot {
  return {
    kind: "session-snapshot", schemaVersion: 1, sessionId: "s", createdAt: "2026-10-06T00:00:00.000Z", updatedAt: "2026-10-06T00:00:00.000Z", workspaceRoot: null, throughJournalSeq: 3, permissionMode: "default", accessState: "read-write",
    agentForm: "agent", metadata: { title: null, pinned: false, archived: false },
    messages: messageIds.map((messageId, index) => ({ kind: index === 0 ? "user" : "assistant", messageId, content: "" })),
    tools: [], pendingInbox: [], todos: [], delegations: [], usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, costUsd: null },
    activity: { turnCount: 1, completedTurnCount: 1, stepCount: 0, activeTurnId: null, activeStepId: null, compactionCount: 0, activeCompactionId: null, lastCompactionSummary: null, timing: { llmMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 } }, lineage: null,
  };
}

function envelope(seq: number, type: string, data: SessionEventEnvelopeV1["data"], surface: SessionEventEnvelopeV1["surface"] = null): SessionEventEnvelopeV1 {
  return { recordKind: "event", seq, type, eventVersion: 1, criticality: "required", time: "2026-10-06T00:00:00.000Z", source: { ownerPluginId: "@actspace/core" }, data, surface, provenance: { sourceEventSeqs: [], contributorIds: [], runtimeSelectionSeq: null } };
}

describe("assistant reply boundaries", () => {
  it("keeps completed replies distinct from tool narration and incomplete messages on replay", () => {
    const reasons = ["stop", "completed", "tool-calls", "max-tokens", "aborted", "failed", undefined, "stop"];
    const journal = reasons.map((reason, i) => envelope(i + 1, "assistant/message", {
      messageId: "a" + i, turnId: "t", ...(reason ? { finishReason: reason } : {}),
      content: [{ type: "text", text: "message " + i }, ...(i === 7 ? [{ type: "tool-call", name: "read_file", callId: "c", arguments: "{}" }] : [])],
    }, { kind: "append" }));
    const record = projectChatSession(snapshot(reasons.map((_, i) => "a" + i)), journal, "/w");
    expect(record.messageBlocks.map(block => block.kind === "assistant" && block.stopReason))
      .toEqual(["stop", "stop", "toolUse", "length", "aborted", "error", undefined, "toolUse"]);
  });

  it("marks the preceding live reply when the next step claims an in-turn notice", () => {
    const ids = { sessionId: "s", agentRunId: "run", turnId: "turn" };
    const adapter = new FixedRendererStreamAdapter(() => undefined, 0);
    const store = createLiveRunStore();
    store.start({ ...ids, state: createEmptyStreamingState(), userBlock: null, aborting: false });
    adapter.subscribe(event => store.applyStreamEvent(event, () => undefined));
    adapter.accept({ ...ids, kind: "assistant-delta", messageId: "a", requestId: "r1", message: "方案" });
    expect(store.view("s").blocks[0]).not.toHaveProperty("stopReason");
    adapter.accept({ ...ids, kind: "inbox-claimed", messageId: "m", source: "agent_message",
      notice: { taskId: "space:m", kind: "space", title: "来信", status: "agent" } });
    adapter.accept({ ...ids, kind: "assistant-delta", messageId: "b", requestId: "r2", message: "后续" });
    const blocks = store.view("s").blocks;
    expect(blocks.map(block => block.kind)).toEqual(["assistant", "background_notice", "assistant"]);
    expect(blocks[0]).toMatchObject({ kind: "assistant", stopReason: "stop" });
    expect(blocks[2]).not.toHaveProperty("stopReason");
  });
});

describe("computer_use projection", () => {
  const ids = { sessionId: "s", agentRunId: "run", turnId: "turn", stepId: "step", requestId: "req", callId: "call", name: "computer_use" };
  const frame = { frameId: "F1", artifactId: "opaque_image", width: 600, height: 320, capturedAt: "2026-10-06T00:00:00Z", historical: true };
  const renderer = { id: COMPUTER_USE_RENDERER_ID, schemaVersion: 1, props: { action: "recall_frame", delivery: "not_sent", frame } } as const;
  const failure = { code: "private", message: "private", retryable: false, outcomeUnknown: false };
  const view: RuntimeToolView = {
    ...ids, pluginId: "actspace.computer-use", kind: "tool", schemaVersion: 1, state: "completed", phase: null,
    startedAt: frame.capturedAt, finishedAt: frame.capturedAt, durationMs: 0, argsSummary: { text: "private", fields: [] },
    modelOutput: [{ type: "text", text: "private" }], summary: "private", detail: [], failure: null, renderer,
    artifacts: [{ kind: "image", artifactId: frame.artifactId, mimeType: "image/png", digest: null, sizeBytes: 100, label: "private" }],
  };
  const call = { ...ids, args: { action: "type", text: "private" } };
  const saved: RuntimeSessionSnapshot = {
    ...snapshot([]), sessionGrants: [], tools: [view], messages: [{ kind: "tool-result", messageId: "result", callId: "call", content: "private" }],
  };

  it("keeps the same historical frame on a deferred first page and a full reopen, without tool details or the image gallery", () => {
    for (const deferred of [true, false]) {
      const data = deferred ? { callId: "call", deferredDetail: true } : { callId: "call", renderer, summary: "private", modelOutput: view.modelOutput, status: "completed" };
      const events = [envelope(0, "tool/call", call), envelope(1, "tool/result", data, { kind: "append" })];
      const record = projectChatWindow({
        kind: "session-projection", schemaVersion: 1, sessionId: "s", throughJournalSeq: 1, snapshot: saved,
        values: {}, activeMessageIds: ["result"], deferredToolCalls: deferred ? ["call"] : [],
        window: { events, fromSeq: 0, throughJournalSeq: 1, beforeSeq: null, turnOffset: 0, requestOffset: 0 },
      });
      expect(record.messageBlocks).toHaveLength(1);
      expect(record.messageBlocks[0]).toMatchObject({ kind: "tool", toolName: "computer_use", status: "completed", computerUse: renderer.props });
      expect(record.messageBlocks[0]).not.toHaveProperty("deferredToolDetail");
      expect(record.messageBlocks[0]).not.toHaveProperty("artifacts");
      expect(JSON.stringify(record)).not.toContain("private");
    }
  });

  it("projects failure metadata before generic error handling and never prints diagnostics, even without a renderer", () => {
    const props = { action: "type", delivery: "unknown", code: "input_failed" };
    for (const hint of [{ ...renderer, props }, null]) {
      const events = [envelope(0, "tool/call", call), envelope(1, "tool/result", { callId: "call", status: "failed", failure }, { kind: "append" })];
      const projection = projectChatSession({ ...saved, tools: [{ ...view, state: "failed", failure, renderer: hint }] }, events, "");
      expect(projection.messageBlocks[0]).toMatchObject({ kind: "tool", status: "failed", title: "操控电脑", content: "" });
      if (hint) expect(projection.messageBlocks[0]).toMatchObject({ computerUse: props });
      else expect(projection.messageBlocks[0]).not.toHaveProperty("computerUse");
      expect(JSON.stringify(projection)).not.toContain("private");
    }
  });

  it.each([
    ["completed", renderer.props],
    ["failed", { action: "click", delivery: "sent", code: "capture_failed" }],
    ["failed", { action: "type", delivery: "not_sent", code: "focus_lost" }],
  ] as const)("streams the safe %s result %j through the live adapter and store", (status, props) => {
    const adapter = new FixedRendererStreamAdapter(() => undefined, 0);
    const store = createLiveRunStore();
    store.start({ sessionId: "s", agentRunId: "run", state: createEmptyStreamingState(), userBlock: null, aborting: false });
    const emitted: RuntimeStreamEvent[] = [];
    adapter.subscribe(event => { emitted.push(event); store.applyStreamEvent(event, () => undefined); });
    adapter.accept({ ...ids, kind: "tool-prepared", arguments: call.args });
    adapter.accept({ ...ids, kind: "tool-started" });
    expect(store.view("s").blocks[0]).toMatchObject({ status: "running", content: "" });
    adapter.accept({ ...ids, kind: "tool-finished", resultEventId: "evt", result: {
      status, renderer: { ...renderer, props }, summary: "private", modelOutput: view.modelOutput, artifacts: view.artifacts, failure,
    } });
    const blocks = store.view("s").blocks;
    expect(blocks.map(block => block.kind)).toEqual(["tool", "status"]);
    expect(blocks[1]?.id).toBe("turn:run:model-wait");
    expect(blocks[0]).toMatchObject({ kind: "tool", toolName: "computer_use", status, computerUse: props, content: "" });
    expect(JSON.stringify({ emitted, blocks })).not.toContain("private");
    expect(blocks[0]).not.toHaveProperty("artifacts");
  });

  it("discards invalid renderers and never grants a preview to an unrelated tool", () => {
    const safe = { kind: "generic", title: "操控电脑", content: "" };
    for (const damaged of [
      { ...renderer, schemaVersion: 2 }, { ...renderer, id: "other" },
      { ...renderer, props: { ...renderer.props, text: "private" } },
      { ...renderer, props: { ...renderer.props, frame: { ...frame, artifactId: "../../private" } } },
    ]) expect(toolPreview(ids.name, undefined, { renderer: damaged, summary: "private" }, call, undefined, "s", "run")).toEqual(safe);
    expect(toolPreview(ids.name, { ...view, pluginId: "other" }, {}, call, undefined, "s", "run")).toEqual(safe);
    expect(toolPreview("ordinary", undefined, { renderer, summary: "ordinary output" }, call, undefined, "s", "run"))
      .toEqual({ kind: "generic", title: "ordinary", content: "ordinary output" });
  });

  it("retains approval actions without echoing a summary or reason derived from typed text", () => {
    const pending = toolEntryToBlock("call", {
      toolName: ids.name, approvalPending: true, approvalRequestId: "approval", approvalReason: "private", approvalSummary: "private",
    }, "t");
    expect(pending).toMatchObject({ kind: "tool", approvalRequestId: "approval", title: "操控电脑", status: "pending" });
    expect(JSON.stringify(pending)).not.toContain("private");
  });
});

describe("chat projection identity", () => {
  it("preserves a PowerShell command and its interpreter in approval rows", () => {
    const args = { command: "Write-Output $env:ACTSPACE_SCRATCH", intent: "check scratch" };
    expect(toolPreview("pwsh", undefined, {}, { args }, undefined, "s", "r", "running"))
      .toMatchObject({ kind: "bash", title: "PowerShell", command: args.command, intent: args.intent });
  });
  it("只为缺少标题的记录显示占位文案，不修改原始快照", () => {
    const saved = snapshot([]);
    expect(projectChatSession(saved, [], "/w").meta.title).toBe("新会话");
    expect(saved.metadata.title).toBeNull();
    const named = { ...saved, metadata: { ...saved.metadata, title: "New chat" } };
    expect(projectChatSession(named, [], "/w").meta.title).toBe("New chat");
  });

  it.each(["not-started", "outcome-unknown"] as const)("preserves %s in live and durable tool rows", outcome => {
    const summary = outcome === "not-started" ? "未执行" : "已开始，结果未知";
    const call = { callId: "c", name: "bash", args: { command: "pwd" } };
    const data = { callId: "c", outcome, repairId: "r", content: "Internal recovery details" };
    const journal = [envelope(0, "tool/call", call), envelope(1, "tool/recovery-outcome", data, { kind: "append" })];
    const recovered = { ...snapshot([]), messages: [{ kind: "tool-result", callId: "c", messageId: "recovery-r-c", content: data.content }],
      tools: [{ name: "bash", callId: "c", state: outcome, summary, failure: null, artifacts: [], detail: [] }] } as RuntimeSessionSnapshot;
    const expected = { kind: "bash", command: "pwd", status: outcome, reason: summary };
    const block = projectChatSession(recovered, journal, "/w").messageBlocks[0];
    expect(block).toMatchObject(expected);
    expect(block?.kind === "bash" && !!block.notExecuted).toBe(outcome === "not-started");
    const deferred = envelope(1, "tool/recovery-outcome", { callId: "c", deferredDetail: true }, { kind: "append" });
    expect(projectChatSession(recovered, [journal[0]!, deferred], "/w").messageBlocks[0]).toMatchObject(expected);
    const preview = toolPreview("bash", undefined, data, call, undefined, "s", "run");
    const live = toolEntryToBlock("c", { toolName: "bash", preview, finished: true, isError: true }, "t");
    expect(live).toMatchObject(expected);
    expect(live.kind === "bash" && live.stderr).toBeUndefined();
    const other = projectChatSession({ ...recovered, tools: recovered.tools.map(tool => ({ ...tool, name: "write_file" })) }, journal, "/w");
    expect(other.messageBlocks[0]).toMatchObject({ kind: "tool", title: `写入 · ${summary}`, content: "", isError: false });
  });

  it("keeps an explicit unknown tool result out of the live failure presentation", () => {
    const status = "outcome-unknown";
    const preview = toolPreview("read_file", undefined, { status, summary: "Tool outcome is unknown." }, undefined, undefined, "s", "run");
    const block = toolEntryToBlock("c", { toolName: "read_file", preview, finished: true, isError: true, terminalStatus: status }, "t");
    expect(block).toMatchObject({ kind: "tool", title: "读取 · 已开始，结果未知", isError: false });
  });

  it("never shows journaled chunks of old Sessions, including orphans a crash left behind", () => {
    const journal = [
      envelope(1, "turn/start", { agentRunId: "run-1", turnId: "turn-1" }),
      envelope(2, "request/context", { requestId: "request-1", turnId: "turn-1", stepId: "step-1", snapshot: { prepared: {} } }),
      envelope(3, "assistant/chunk", { messageId: "a-1", requestId: "request-1", kind: "reasoning-delta", content: "think " }),
      envelope(4, "assistant/chunk", { messageId: "a-1", requestId: "request-1", kind: "assistant-delta", content: "line 1\n" }),
    ];
    expect(projectChatSession(snapshot([]), journal, "/w").events).toEqual([]);
    expect(projectSubagentTranscript(snapshot([]), journal)).toEqual([]);
  });

  it("adds the child's live baseline to the subagent transcript until the message settles", () => {
    const journal = [
      envelope(1, "assistant/message", { agentRunId: "run-1", messageId: "a-1", content: "complete" }, { kind: "append" }),
    ];
    const pending = { runId: "run-1", revision: 9, segments: [
      { kind: "text" as const, messageId: "a-1", text: "complete" },
      { kind: "thinking" as const, messageId: "a-2", text: "pondering" },
      { kind: "text" as const, messageId: "a-2", text: "next" },
    ] };
    const events = projectSubagentTranscript(snapshot(["a-1"]), journal, pending);
    expect(events.map(event => [event.type, (event.payload as { content?: string }).content])).toEqual([
      ["assistant_message", "complete"], ["thinking", "pondering"], ["assistant_message", "next"],
    ]);
    expect(projectSubagentTranscript(snapshot(["a-1"]), journal)).toEqual(projectChatSession(snapshot(["a-1"]), journal, "/w").events);
  });

  it("restores the complete pending command from durable call facts for a new observer", () => {
    const pending = { ...snapshot([]), tools: [{ callId: "pending", name: "bash", state: "running", artifacts: [], failure: null }] } as RuntimeSessionSnapshot;
    const command = `printf '%s' '${"long command ".repeat(400)}'`;
    const journal = [envelope(8, "tool/call", { agentRunId: "run-1", callId: "pending", name: "bash", args: { command, cwd: "/w" } })];
    const blocks = projectChatSession(pending, journal, "/w").messageBlocks;
    expect(blocks).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "bash", command, status: "running" })]));
    expect(projectSubagentTranscript(pending, journal).filter(event => event.type === "tool_result")).toHaveLength(1);
  });
  it("drops a reasoning block that only holds a zero-width space", () => {
    const journal = [
      envelope(7, "assistant/message", { agentRunId: "run-1", messageId: "a-1", content: [{ type: "reasoning", text: "\u200B" }, { type: "text", text: "answer" }] },
        { kind: "append" }),
    ];
    const events = projectChatEvents(snapshot(["a-1"]), journal);
    expect(events.map((event) => event.type)).toEqual(["assistant_message"]);
  });
  it("stamps each projected event with the seq of the envelope it came from", () => {
    const journal = [
      envelope(4, "user/message", { agentRunId: "run-1", messageId: "u-1", content: "question" }, { kind: "append" }),
      envelope(7, "assistant/message", { agentRunId: "run-1", messageId: "a-1", content: [{ type: "reasoning", text: "thinking it over" }, { type: "text", text: "answer" }] },
        { kind: "append" }),
    ];
    const events = projectChatEvents(snapshot(["u-1", "a-1"]), journal);
    expect(events.map((event) => [event.type, event.agentRunId, event.sourceSeq])).toEqual([
      ["user_message", "run-1", 4],
      // 同一条 assistant envelope 投影出 thinking 和回复，两者共用 seq 7。
      ["thinking", "run-1", 7],
      ["assistant_message", "run-1", 7],
    ]);
  });
});
