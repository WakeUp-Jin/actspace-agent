import { describe, expect, it } from "vitest";
import type { RuntimeSessionSnapshot, SessionEventEnvelopeV1 } from "@actspace/shared/runtime-v2";
import { projectChatEvents, projectChatSession, projectSubagentTranscript } from "../sessions/chat.js";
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
    expect(other.messageBlocks[0]).toMatchObject({ kind: "tool", title: `write_file · ${summary}`, content: "", isError: false });
  });

  it("keeps an explicit unknown tool result out of the live failure presentation", () => {
    const status = "outcome-unknown";
    const preview = toolPreview("read_file", undefined, { status, summary: "Tool outcome is unknown." }, undefined, undefined, "s", "run");
    const block = toolEntryToBlock("c", { toolName: "read_file", preview, finished: true, isError: true, terminalStatus: status }, "t");
    expect(block).toMatchObject({ kind: "tool", title: "read_file · 已开始，结果未知", isError: false });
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
