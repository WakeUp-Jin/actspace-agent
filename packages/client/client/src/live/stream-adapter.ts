import type { AgentLiveEvent } from "@actspace/shared/runtime-v2";
import type { RuntimeStreamEvent } from "@actspace/shared";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { HandOrigin } from "@actspace/shared/host-protocol";
import { FileGenerationCounter } from "./file-generation-counter.js";
import { toolPreview } from "../sessions/tool-card.js";
import { SubagentActivity } from "./subagent-activity.js";

type Identity = { sessionId: string; agentRunId: string; turnId: string; llmCallId: string; toolCallId: string; toolName: string };
type Entry = { identity: Identity; args: RuntimeJsonValue; phase: "streaming" | "prepared" | "running" | "finished"; counter?: FileGenerationCounter; timer?: ReturnType<typeof setTimeout>; message?: string; additions?: number; deletions?: number; childSessionId?: string; activity?: SubagentActivity };

/** Transient presentation state. Journal and tool execution remain the source of truth. */
export class FixedRendererStreamAdapter {
  /**
   * `coalesceMs` > 0 merges consecutive text/reasoning deltas of one message into a single event every
   * `coalesceMs`. Any other event flushes the pending delta first, so order never changes; the run end,
   * `clearTransient` and `dispose` flush as well. 0 (default) emits every delta immediately.
   */
  constructor(
    private readonly workspaceFor: (sessionId: string) => string | undefined = () => undefined,
    private readonly coalesceMs = 0,
    /**
     * Tells which connected server a proxy tool name (`<prefix>__<tool>`) belongs to; the desktop passes its server list.
     * A call to such a tool is drawn as the original tool (`prefix__bash` as `bash`), the same as a local call.
     */
    private readonly remoteOrigin: (toolName: string) => HandOrigin | undefined = () => undefined,
  ) {}
  #pendingDelta: Extract<RuntimeStreamEvent, { type: "assistant_text_delta" | "assistant_thinking_delta" }> | undefined;
  #deltaTimer: ReturnType<typeof setTimeout> | undefined;
  readonly #calls = new Map<string, Entry>();
  // A fresh subscription may start after tool-prepared. Keep only pending display
  // inputs, never synthesize a model request id or replay a tool invocation.
  readonly #approvals = new Map<string, { run: string; args: RuntimeJsonValue; borrowed: boolean }>();
  readonly #closedRuns = new Set<string>();
  readonly #listeners = new Set<(event: RuntimeStreamEvent) => void>();
  subscribe(listener: (event: RuntimeStreamEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }
  dispose(): void {
    this.clearTransient();
    this.#listeners.clear();
  }
  /** Emit a buffered delta now. Hosts call this before sending a related message through another path. */
  flush(): void {
    if (this.#deltaTimer !== undefined) { clearTimeout(this.#deltaTimer); this.#deltaTimer = undefined; }
    const pending = this.#pendingDelta;
    if (pending === undefined) return;
    this.#pendingDelta = undefined;
    this.#send(pending);
  }
  clearTransient(): void {
    this.flush();
    for (const entry of this.#calls.values()) this.#clearTimer(entry);
    this.#calls.clear();
    this.#approvals.clear();
    this.#closedRuns.clear();
  }
  #emit(event: RuntimeStreamEvent): void {
    this.flush();
    this.#send(event);
  }
  #emitDelta(event: Extract<RuntimeStreamEvent, { type: "assistant_text_delta" | "assistant_thinking_delta" }>): void {
    if (this.coalesceMs <= 0) { this.#send(event); return; }
    const pending = this.#pendingDelta;
    if (pending !== undefined) {
      if (sameDeltaTarget(pending, event)) {
        // The merged frame carries the newest live revision it contains.
        this.#pendingDelta = { ...pending, delta: pending.delta + event.delta, ...(event.liveRevision === undefined ? {} : { liveRevision: event.liveRevision }) };
        return;
      }
      this.flush();
    }
    this.#pendingDelta = event;
    this.#deltaTimer = setTimeout(() => { this.#deltaTimer = undefined; this.flush(); }, this.coalesceMs);
  }
  #send(event: RuntimeStreamEvent): void {
    for (const listener of this.#listeners) {
      try { listener(event); } catch { /* Presentation observers cannot fail the run. */ }
    }
  }
  #key(sessionId: string, agentRunId: string, callId: string): string { return JSON.stringify([sessionId, agentRunId, callId]); }
  preparedArgs(sessionId: string, agentRunId: string, callId: string) {
    const key = this.#key(sessionId, agentRunId, callId);
    const entry = this.#calls.get(key);
    return this.#approvals.get(key)?.args ?? (entry?.phase === "prepared" || entry?.phase === "running" ? entry.args : undefined);
  }
  rememberApproval(sessionId: string, agentRunId: string, callId: string, args: RuntimeJsonValue, borrowed: boolean) {
    const key = this.#key(sessionId, agentRunId, callId);
    const run = JSON.stringify([sessionId, agentRunId]);
    if (this.#closedRuns.has(run) || this.#calls.get(key)?.phase === "finished") return;
    this.#approvals.set(key, { run, args, borrowed });
  }
  #preview(entry: Entry) {
    const { sessionId, agentRunId, toolCallId } = entry.identity;
    const approval = this.#approvals.get(this.#key(sessionId, agentRunId, toolCallId));
    const preview = toolPreview(this.remoteOrigin(entry.identity.toolName)?.tool ?? entry.identity.toolName, undefined, entry.message ? { summary: entry.message } : {}, { args: approval?.args ?? entry.args }, undefined, entry.identity.sessionId, entry.identity.agentRunId, entry.phase, approval?.borrowed ? undefined : this.workspaceFor(sessionId), entry.additions === undefined && entry.deletions === undefined ? undefined : { additions: entry.additions ?? 0, deletions: entry.deletions ?? 0 });
    if ((preview.kind === "write" || preview.kind === "edit_diff") && entry.phase !== "finished") {
      preview.generationProgress = { phase: entry.phase === "streaming" ? "generating" : entry.phase === "prepared" ? "preparing" : "saving", characters: entry.counter?.count ?? 0 };
    }
    if (preview.kind === "agent" && entry.activity?.model) preview.model = entry.activity.model;
    if (preview.kind === "agent" && entry.childSessionId) preview.transcriptRef = { kind: "subagent_transcript", sessionId: entry.identity.sessionId, agentRunId: entry.identity.agentRunId, runId: entry.childSessionId };
    return preview;
  }
  #clearTimer(entry: Entry): void {
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    entry.timer = undefined;
  }
  #publish(entry: Entry, isInitial = false): void {
    this.#emit({ type: "tool_call_streaming", ...entry.identity, preview: this.#preview(entry), isInitial });
  }
  accept(event: AgentLiveEvent): void {
    const runKey = JSON.stringify([event.sessionId, event.agentRunId]);
    if (this.#closedRuns.has(runKey)) return;
    if (event.parentSessionId && event.parentCallId) {
      const parent = [...this.#calls.values()].find((entry) => entry.identity.sessionId === event.parentSessionId && entry.identity.toolCallId === event.parentCallId && entry.phase === "running");
      if (parent && (!parent.childSessionId || parent.childSessionId === event.sessionId)) {
        parent.activity ??= new SubagentActivity();
        const message = parent.activity.accept(event);
        const changed = parent.message !== message || !parent.childSessionId;
        parent.message = message;
        parent.childSessionId = event.sessionId;
        if (changed) this.#publish(parent);
      }
    }
    const ids = { sessionId: event.sessionId, agentRunId: event.agentRunId, turnId: event.turnId };
    // A subagent's Run carries its main Session, so clients leave the child's task queue alone.
    const child = event.parentSessionId ? { parentSessionId: event.parentSessionId } : {};
    if (event.kind === "assistant-delta" || event.kind === "reasoning-delta") {
      this.#emitDelta({ type: event.kind === "assistant-delta" ? "assistant_text_delta" : "assistant_thinking_delta", ...ids, llmCallId: event.requestId, messageId: event.messageId, delta: event.message,
        ...(event.liveRevision === undefined ? {} : { liveRevision: event.liveRevision }) });
      return;
    }
    if (event.kind === "run-state") {
      if (event.message === "started") {
        this.#emit({ type: "agent_run_started", sessionId: event.sessionId, agentRunId: event.agentRunId, ...child });
        this.#emit({ type: "agent_turn_started", ...ids, turnIndex: 0 });
      } else if (event.message === "request-started" && event.requestId) {
        this.#emit({ type: "llm_call_started", ...ids, llmCallId: event.requestId, turnIndex: 0, attempt: 1 });
      } else if (["completed", "step-limit", "aborted", "failed"].includes(event.message)) {
        this.#closedRuns.add(runKey);
        if (this.#closedRuns.size > 128) this.#closedRuns.delete(this.#closedRuns.values().next().value!);
        for (const [key, approval] of this.#approvals) if (approval.run === runKey) this.#approvals.delete(key);
        for (const [key, entry] of this.#calls) {
          if (entry.identity.sessionId !== event.sessionId || entry.identity.agentRunId !== event.agentRunId) continue;
          this.#clearTimer(entry);
          this.#calls.delete(key);
        }
        if (event.message === "aborted") this.#emit({ type: "agent_run_aborted", ...ids, ...child });
        else if (event.message === "failed") this.#emit({ type: "agent_run_failed", ...ids, error: { code: event.failure?.kind ?? "AGENT_RUN_FAILED", message: event.failure?.message ?? "The Agent run failed.", recoverable: event.failure?.retryable ?? false }, ...child });
        else this.#emit({ type: "agent_run_finished", ...ids, resultEventIds: [], ...child });
      }
      return;
    }
    if (event.kind === "compaction-started") {
      this.#emit({ type: "context_compaction_started", sessionId: event.sessionId, agentRunId: event.agentRunId, startedAt: new Date().toISOString() });
      return;
    }
    if (event.kind === "compaction-finished") {
      this.#emit({ type: "context_compaction_finished", sessionId: event.sessionId, agentRunId: event.agentRunId, payload: { triggerTokens: event.beforeTokens ?? 0, thresholdTokens: 0, beforeCount: event.removedCount, afterCount: 1, summaryChars: 0, historyRefPath: "journal.jsonl", status: "compacted", removedCount: event.removedCount, durationMs: event.durationMs,
        ...(event.compactionId ? { compactionId: event.compactionId } : {}), ...(event.trigger ? { trigger: event.trigger } : {}),
        ...(event.beforeTokens === undefined ? {} : { beforeTokens: event.beforeTokens }), ...(event.afterTokens === undefined ? {} : { afterTokens: event.afterTokens }),
        ...(event.beforeEstimated ? { beforeEstimated: true } : {}) } });
      return;
    }
    if (event.kind === "compaction-failed") {
      this.#emit({ type: "context_compaction_failed", sessionId: event.sessionId, agentRunId: event.agentRunId, error: { code: "CONTEXT_COMPACTION_FAILED", message: event.message, recoverable: true } });
      return;
    }
    if (event.kind === "inbox-claimed") {
      // 任务通知只给模型看；用户插入的消息要立刻出现在当前回合里。
      if (event.source === "steer") this.#emit({ type: "user_message_steered", ...ids, messageId: event.messageId });
      const notice = event.notice;
      // Background tasks, subagent completion notices and agent messages, whether they open a Turn or arrive inside one.
      const taskKind = notice && (event.source === "task_notification" || event.source === "subagent_notification" || event.source === "agent_message") && isNoticeKind(notice.kind) ? notice.kind : undefined;
      if (notice && taskKind) {
        this.#emit({ type: "background_notice_claimed", ...ids, messageId: event.messageId, content: event.content ?? "", notice: { taskId: notice.taskId, taskKind, title: notice.title, status: notice.status, ...(typeof notice.ordinal === "number" ? { ordinal: notice.ordinal } : {}), opensTurn: event.opensTurn === true } });
      }
      return;
    }
    const key = this.#key(event.sessionId, event.agentRunId, event.callId);
    let entry = this.#calls.get(key);
    if (entry?.phase === "finished") return;
    if (entry && entry.identity.llmCallId !== event.requestId) return;
    const initial = entry === undefined;
    entry ??= { identity: { ...ids, llmCallId: event.requestId, toolCallId: event.callId, toolName: event.name }, args: {}, phase: "streaming" };
    if (event.name) entry.identity.toolName = event.name;
    this.#calls.set(key, entry);
    if (event.kind === "tool-call-delta") {
      if (entry.phase !== "streaming") return;
      if (entry.identity.toolName === "write_file" || entry.identity.toolName === "edit_file") {
        entry.counter ??= new FileGenerationCounter(entry.identity.toolName === "write_file" ? "content" : "new_string");
        const before = entry.counter.count;
        entry.counter.accept(event.argumentsDelta);
        if (entry.counter.count !== before && entry.timer === undefined) {
          const current = entry;
          current.timer = setTimeout(() => {
            current.timer = undefined;
            if (current.phase === "streaming") this.#publish(current);
          }, 1_000);
        }
      }
      if (initial) this.#publish(entry, true);
    } else if (event.kind === "tool-prepared") {
      if (entry.phase === "running") return;
      this.#clearTimer(entry);
      entry.args = event.arguments;
      entry.phase = "prepared";
      this.#publish(entry, initial);
    } else if (event.kind === "tool-started") {
      this.#clearTimer(entry);
      entry.phase = "running";
      this.#emit({ type: "tool_started", ...entry.identity, argsPreview: "", preview: this.#preview(entry) });
    } else if (event.kind === "tool-finished") {
      this.#clearTimer(entry);
      entry.counter = undefined;
      entry.phase = "finished";
      // A refusal on a connected server (the user said no, or the server's policy did) ends as `failed` in the Tool Runtime; it reads as 已拒绝, like a local one.
      const approval = this.#approvals.get(key);
      this.#approvals.delete(key);
      const origin = this.remoteOrigin(event.name) ?? originOfResult(event.result);
      const status = origin !== undefined && event.result.status === "failed" && isRemoteDenial(event.result) ? "denied" : event.result.status;
      const preview = toolPreview(origin?.tool ?? event.name, undefined, { ...event.result, status, ...(origin !== undefined && Array.isArray(event.result.detail) ? { detail: event.result.detail.filter((block) => (block as { label?: unknown })?.label !== "background-task") } : {}) } as unknown as Record<string, RuntimeJsonValue>, { args: approval?.args ?? entry.args }, undefined, event.sessionId, event.agentRunId, "finished", origin || approval?.borrowed ? undefined : this.workspaceFor(event.sessionId));
      this.#emit({ type: "tool_finished", ...entry.identity, resultEventId: event.resultEventId, isError: status !== "completed", status, preview });
      entry.args = {};
    }
  }
  progress(update: { sessionId: string; agentRunId: string; callId: string; message: string; additions?: number; deletions?: number }): void {
    const entry = this.#calls.get(this.#key(update.sessionId, update.agentRunId, update.callId));
    if (entry?.phase !== "running") return;
    entry.message = update.message;
    if (update.additions !== undefined) entry.additions = Math.max(0, update.additions);
    if (update.deletions !== undefined) entry.deletions = Math.max(0, update.deletions);
    this.#publish(entry);
  }
}

/** Failure codes of a connected server's call that mean "refused", not "went wrong" (`tool-remote-hand` execute.ts). */
const REMOTE_DENIAL_CODES: ReadonlySet<string> = new Set(["APPROVAL_DENIED", "POLICY_DENIED"]);
function isRemoteDenial(result: object): boolean {
  const failure = (result as { failure?: unknown }).failure;
  return typeof failure === "object" && failure !== null && REMOTE_DENIAL_CODES.has(String((failure as { code?: unknown }).code));
}
/** A finished remote call carries the exact `{ serverId, serverName, tool }` in an `origin` detail block. */
function originOfResult(result: object): HandOrigin | undefined {
  const detail = (result as { detail?: unknown }).detail;
  if (!Array.isArray(detail)) return undefined;
  const block = detail.find((item) => typeof item === "object" && item !== null && (item as { label?: unknown }).label === "origin") as { value?: unknown } | undefined;
  const value = block?.value as Partial<HandOrigin> | null | undefined;
  return value && typeof value.serverId === "string" && typeof value.serverName === "string" && typeof value.tool === "string" ? { serverId: value.serverId, serverName: value.serverName, tool: value.tool } : undefined;
}

function isNoticeKind(kind: string): kind is "bash" | "pwsh" | "agent" | "subagent" | "agent_message" | "evaluation" | "space" {
  return kind === "bash" || kind === "pwsh" || kind === "agent" || kind === "subagent" || kind === "agent_message" || kind === "evaluation" || kind === "space";
}

type DeltaEvent = Extract<RuntimeStreamEvent, { type: "assistant_text_delta" | "assistant_thinking_delta" }>;
function sameDeltaTarget(a: DeltaEvent, b: DeltaEvent): boolean {
  return a.type === b.type && a.sessionId === b.sessionId && a.agentRunId === b.agentRunId && a.turnId === b.turnId && a.llmCallId === b.llmCallId && a.messageId === b.messageId;
}
