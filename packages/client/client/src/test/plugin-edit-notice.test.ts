import { describe, expect, it } from "vitest";
import type { RuntimeSessionSnapshot, SessionEventEnvelopeV1 } from "@actspace/shared/runtime-v2";
import { projectChatSession } from "../sessions/chat.js";

// 插件修改的结果通知（收件箱里 kind: "plugin-edit"、taskId 是修改名）入队就显示，不等 Agent 读到：审批卡当场变成已生效 / 未生效。
function snapshot(messages: RuntimeSessionSnapshot["messages"] = []): RuntimeSessionSnapshot {
  return {
    kind: "session-snapshot", schemaVersion: 1, sessionId: "s", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", workspaceRoot: null, throughJournalSeq: 20, permissionMode: "default", accessState: "read-write",
    agentForm: "agent", metadata: { title: null, pinned: false, archived: false },
    messages, tools: [], pendingInbox: [], todos: [], delegations: [], usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, costUsd: null },
    activity: { turnCount: 1, completedTurnCount: 1, stepCount: 0, activeTurnId: null, activeStepId: null, compactionCount: 0, activeCompactionId: null, lastCompactionSummary: null, timing: { llmMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 } }, lineage: null,
  };
}

function envelope(seq: number, type: string, data: SessionEventEnvelopeV1["data"], surface: SessionEventEnvelopeV1["surface"] = null): SessionEventEnvelopeV1 {
  return { recordKind: "event", seq, type, eventVersion: 1, criticality: "required", time: "2026-12-01T00:00:00.000Z", source: { ownerPluginId: "@actspace/core" }, data, surface, provenance: { sourceEventSeqs: [], contributorIds: [], runtimeSelectionSeq: null } };
}

const notice = (status: string) => ({ taskId: "quiet-bash", kind: "plugin-edit", title: "插件修改 quiet-bash", status });
const enqueue = (seq: number, messageId: string, status: string) => envelope(seq, "agent/inbox/spliced", { operation: "enqueue", messageId, target: "next-step", source: "task_notification", content: `修改 quiet-bash ${status}`, notice: notice(status) });
const claim = (seq: number, messageId: string, status: string) => envelope(seq, "agent/inbox/spliced", { operation: "claim", agentRunId: "run-1", messageId, target: "next-step", source: "task_notification", content: `修改 quiet-bash ${status}`, notice: notice(status) }, { kind: "append" });
const noticesOf = (saved: RuntimeSessionSnapshot, journal: SessionEventEnvelopeV1[]) => projectChatSession(saved, journal, "/w").events
  .flatMap(event => event.type === "user_message" && event.payload.backgroundNotice ? [event.payload.backgroundNotice] : []);

describe("plugin-edit result notices", () => {
  it("shows a notice as soon as it is enqueued, before the Agent claims it", () => {
    expect(noticesOf(snapshot(), [enqueue(1, "m1", "applied"), enqueue(2, "m2", "apply-failed")])).toEqual([
      { taskId: "quiet-bash", taskKind: "plugin-edit", title: "插件修改 quiet-bash", status: "applied", opensTurn: false },
      { taskId: "quiet-bash", taskKind: "plugin-edit", title: "插件修改 quiet-bash", status: "apply-failed", opensTurn: false },
    ]);
  });

  it("does not show it a second time when the Agent claims it later", () => {
    const saved = snapshot([{ kind: "user", messageId: "m1", content: "" }] as RuntimeSessionSnapshot["messages"]);
    expect(noticesOf(saved, [enqueue(1, "m1", "restart-failed"), claim(2, "m1", "restart-failed")])).toHaveLength(1);
  });

  it("still shows a claim whose enqueue is outside the loaded window", () => {
    const saved = snapshot([{ kind: "user", messageId: "m1", content: "" }] as RuntimeSessionSnapshot["messages"]);
    expect(noticesOf(saved, [claim(2, "m1", "applied")])).toEqual([
      { taskId: "quiet-bash", taskKind: "plugin-edit", title: "插件修改 quiet-bash", status: "applied", opensTurn: false },
    ]);
  });

  it("leaves other notices to the claim, so bash and subagent rows keep their place", () => {
    const bash = envelope(1, "agent/inbox/spliced", { operation: "enqueue", messageId: "b1", target: "next-step", source: "task_notification", content: "done", notice: { taskId: "t", kind: "bash", title: "ls", status: "completed" } });
    expect(noticesOf(snapshot(), [bash])).toEqual([]);
  });

  it("turns an enqueued notice into a divider block of the message list", () => {
    const blocks = projectChatSession(snapshot(), [enqueue(1, "m1", "applied")], "/w").messageBlocks ?? [];
    expect(blocks.map(block => block.kind === "background_notice" ? [block.taskKind, block.status] : block.kind)).toEqual([["plugin-edit", "applied"]]);
  });

  it("passes the evaluation notice written into the engineer's session, shown when the Agent claims it", () => {
    const evaluation = { taskId: "quiet-bash", kind: "evaluation", title: "评估 quiet-bash", status: "evaluation-worse" };
    const enqueueEval = envelope(1, "agent/inbox/spliced", { operation: "enqueue", messageId: "e1", target: "next-step", source: "task_notification", content: "评估变差", notice: evaluation });
    const claimEval = envelope(2, "agent/inbox/spliced", { operation: "claim", agentRunId: "run-1", messageId: "e1", target: "next-step", source: "task_notification", content: "评估变差", notice: evaluation, opensTurn: true }, { kind: "append" });
    const saved = snapshot([{ kind: "user", messageId: "e1", content: "" }] as RuntimeSessionSnapshot["messages"]);
    expect(noticesOf(saved, [enqueueEval, claimEval])).toEqual([
      { taskId: "quiet-bash", taskKind: "evaluation", title: "评估 quiet-bash", status: "evaluation-worse", opensTurn: true },
    ]);
  });
});
