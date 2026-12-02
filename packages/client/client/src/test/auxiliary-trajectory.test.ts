import { describe, expect, it } from "vitest";
import type { SessionEventEnvelopeV1 } from "@actspace/shared/runtime-v2";
import { projectTrajectoryWindow } from "../sessions/trajectory.js";

const usage = { inputTokens: 90, outputTokens: 10, cacheReadTokens: 20, cacheWriteTokens: 0, reasoningTokens: null, cost: null, costCurrency: null, source: "provider-reported" };
function event(seq: number, type: string, data: Record<string, unknown>): SessionEventEnvelopeV1 {
  return { recordKind: "event", seq, type, eventVersion: 1, criticality: "required", time: "2026-10-23T00:00:00Z", source: { ownerPluginId: "@actspace/core" }, data, surface: null, provenance: { sourceEventSeqs: [], contributorIds: [], runtimeSelectionSeq: null } } as SessionEventEnvelopeV1;
}
function auxiliary(seq: number, attemptId: string, attempt = 1) {
  return event(seq, "llm/auxiliary-start", { sessionId: "s", agentRunId: "run", turnId: "t", stepId: "step", callId: "image", logicalRequestId: "vision", attemptId, attempt, purpose: "image-inspection", routeId: "vision-route", model: "vision-model", startedAt: "2026-10-23T00:00:00Z" });
}
function end(start: SessionEventEnvelopeV1, seq: number, status = "completed", reported: Record<string, unknown> = usage) {
  return event(seq, "llm/auxiliary-end", { ...start.data as object, status, finishedAt: "2026-10-23T00:00:02Z", usage: reported });
}

describe("auxiliary request trajectory", () => {
  it("traces a vision attempt to the owning tool in the raw trajectory", () => {
    const start = auxiliary(3, "vision-1");
    const journal = [event(0, "turn/start", { turnId: "t", agentRunId: "run" }), event(1, "request/header", { requestId: "main", turnId: "t", stepId: "step", routeId: "main-route", model: "main-model" }), event(2, "tool/call", { callId: "image", turnId: "t", stepId: "step", name: "inspect_image" }), start, end(start, 4), event(5, "step/end", { stepId: "step", reason: "completed", usage: { inputTokens: 100, outputTokens: 20 } })];
    const trajectory = projectTrajectoryWindow("s", { events: journal, fromSeq: 0, throughJournalSeq: 5, beforeSeq: null, turnOffset: 0, requestOffset: 0 });
    expect(trajectory.nodes.find(node => node.eventSeq === 4)).toMatchObject({ kind: "request", state: "completed", callId: "image", data: { attemptId: "vision-1", usage } });
  });
});
