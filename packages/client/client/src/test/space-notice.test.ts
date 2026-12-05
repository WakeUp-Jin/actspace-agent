import { describe, expect, it } from "vitest";
import type { RuntimeSessionSnapshot, SessionEventEnvelopeV1 } from "@actspace/shared/runtime-v2";
import { projectChatSession } from "../sessions/chat.js";
import { FixedRendererStreamAdapter } from "../live/stream-adapter.js";

// 被读到的 Space 消息：收件箱 notice 是 `{ taskId: "space:<流水 id>", kind: "space" }`，来源 agent_message，和来信走同一条路。
function snapshot(messages: RuntimeSessionSnapshot["messages"] = []): RuntimeSessionSnapshot {
  return {
    kind: "session-snapshot", schemaVersion: 1, sessionId: "s", createdAt: "2026-12-05T00:00:00.000Z", updatedAt: "2026-12-05T00:00:00.000Z", workspaceRoot: null, throughJournalSeq: 20, permissionMode: "default", accessState: "read-write",
    agentForm: "agent", metadata: { title: null, pinned: false, archived: false },
    messages, tools: [], pendingInbox: [], todos: [], delegations: [], usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, costUsd: null },
    activity: { turnCount: 1, completedTurnCount: 1, stepCount: 0, activeTurnId: null, activeStepId: null, compactionCount: 0, activeCompactionId: null, lastCompactionSummary: null, timing: { llmMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 } }, lineage: null,
  };
}

function envelope(seq: number, type: string, data: SessionEventEnvelopeV1["data"], surface: SessionEventEnvelopeV1["surface"] = null): SessionEventEnvelopeV1 {
  return { recordKind: "event", seq, type, eventVersion: 1, criticality: "required", time: "2026-12-05T00:00:00.000Z", source: { ownerPluginId: "@actspace/core" }, data, surface, provenance: { sourceEventSeqs: [], contributorIds: [], runtimeSelectionSeq: null } };
}

const notice = { taskId: "space:msg_1", kind: "space", title: "2026-12-05T00:00:00.000Z", status: "agent" };

describe("space inbox notices", () => {
  it("projects a claimed Space message as a background notice of kind space", () => {
    const claim = envelope(1, "agent/inbox/spliced", { operation: "claim", agentRunId: "run-1", messageId: "m1", target: "next-step", source: "agent_message", content: "<agent_message />", notice, opensTurn: true }, { kind: "append" });
    const saved = snapshot([{ kind: "user", messageId: "m1", content: "" }] as RuntimeSessionSnapshot["messages"]);
    const notices = projectChatSession(saved, [claim], "/w").events
      .flatMap(event => event.type === "user_message" && event.payload.backgroundNotice ? [event.payload.backgroundNotice] : []);
    expect(notices).toEqual([{ taskId: "space:msg_1", taskKind: "space", title: notice.title, status: "agent", opensTurn: true }]);
  });

  it("emits a background_notice_claimed event of kind space from the live stream", () => {
    const adapter = new FixedRendererStreamAdapter(() => undefined);
    const seen: unknown[] = [];
    adapter.subscribe(event => { if (event.type === "background_notice_claimed") seen.push(event.notice); });
    adapter.accept({ kind: "inbox-claimed", sessionId: "s", agentRunId: "run-2", turnId: "turn-2", content: "<agent_message />", messageId: "m1", source: "agent_message", notice } as never);
    expect(seen).toEqual([{ taskId: "space:msg_1", taskKind: "space", title: notice.title, status: "agent", opensTurn: false }]);
  });
});
