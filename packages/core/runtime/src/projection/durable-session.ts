import { applyContextEstimate, initialContextEstimate, viewContextEstimate, type ContextEstimateState } from "@actspace/shared";
import { advancesSessionActivity, mainAgentFormFromPresetId, TOOL_RECOVERY_SUMMARY, type RuntimeAgentMode, type RuntimeJsonValue, type RuntimeSessionSnapshot, type RuntimeToolView } from "@actspace/shared/runtime-v2";
import { SessionSurface, type SessionSurfaceView, type EventCodecRegistry, type SessionEventEnvelopeV1, type SessionHeaderV1 } from "@actspace/session-journal";
import { registerSessionFacts, sessionFacts, SessionProjectionRegistry, type SessionProjectionService } from "@actspace/session-projection";
import { createRunningToolView, completeToolView, projectFailure, projectRendererHint, type RendererAllowlist } from "./tool-dto.js";
import { redactProjectionText } from "./redaction.js";

export class SessionReadModel {
  readonly projections: SessionProjectionRegistry;
  constructor(readonly header: SessionHeaderV1, readonly codecs: EventCodecRegistry, readonly rendererAllowlist?: RendererAllowlist, readonly projectionService?: SessionProjectionService) {
    this.projections = projectionService?.createRegistry(event => codecs.resolve(event).kind === "known") ?? new SessionProjectionRegistry(event => codecs.resolve(event).kind === "known");
    registerSessionFacts(this.projections, redactProjectionText);
    this.projections.register<{ readonly mode: RuntimeAgentMode; readonly revision: number }>({
      key: "agentMode", stateVersion: 1,
      init: () => ({ mode: header.createdWith.initialAgentMode ?? (header.createdWith.presetId === "actspace.chat" ? "chat" : "agent"), revision: 0 }),
      view: state => state,
      apply: (state, event) => {
        if (event.type === "agent/mode-set" && isRecord(event.data)) {
          const mode = event.data.mode;
          const revision = event.data.revision;
          if ((mode === "chat" || mode === "plan" || mode === "agent") && typeof revision === "number" && revision === state.revision + 1) return { mode, revision };
        }
        if (event.type === "turn/start" && state.revision === 0 && header.createdWith.initialAgentMode === undefined && header.createdWith.presetId !== "actspace.chat" && isRecord(event.data)) {
          const mode = event.data.mode;
          if (mode === "plan" || mode === "agent") return { mode, revision: 0 };
        }
        return state;
      },
    });
    projectionService?.applyContributors(this.projections, redactProjectionText);
    this.projections.register<SessionSurfaceView>({
      key: "surface", stateVersion: 1, init: () => ({ entries: [], replaceGeneration: 0 }), view: state => state,
      apply: (state, event) => {
        if (!event.surface) return state;
        const surface = SessionSurface.fromView(state);
        surface.apply(event);
        return surface.view;
      },
    });
    this.projections.register<readonly RuntimeToolView[]>({
      key: "tools", stateVersion: 2, init: () => [], view: state => state,
      apply: (state, event) => applyTool(state, header.sessionId, event, rendererAllowlist),
    });
    this.projections.register<string | null>({
      key: "workspaceRoot", stateVersion: 1, init: () => header.cwd ?? null, view: state => state,
      apply: (state, event) => event.type === "session/workspace-set" && isRecord(event.data) && typeof event.data.workspaceRoot === "string" && event.data.workspaceRoot.trim() ? event.data.workspaceRoot : state,
    });
    this.projections.register<string>({
      key: "updatedAt", stateVersion: 2, init: () => header.createdAt, view: state => state,
      apply: (state, event) => advancesSessionActivity(event.type) ? event.time : state,
    });
    // Constant work per appended event; ownership never scans Session history.
    this.projections.register<string | null>({
      key: "ownerAgentId", stateVersion: 1, init: () => null, view: state => state,
      apply: (state, event) => event.type === "session/agent-set" && isRecord(event.data) && (event.data.ownerAgentId === null || typeof event.data.ownerAgentId === "string") ? event.data.ownerAgentId : state,
    });
    // 上下文估算（agent-spec-request-record.md §6.3）：状态只含非对话项与两个对话合计，不随消息数增长；
    // 与估算无关的事件返回同一引用，注册表不重建、不推送。
    this.projections.register<ContextEstimateState>({
      key: "contextEstimate", stateVersion: 1, init: initialContextEstimate,
      apply: (state, event) => applyContextEstimate(state, event),
      view: state => viewContextEstimate(state) as unknown as RuntimeJsonValue,
    });
    this.projections.seal();
    this.projections.ensureSession(header.sessionId);
  }

  replay(events: readonly SessionEventEnvelopeV1[]): this { this.projections.sync(this.header.sessionId, events); return this; }
  apply(event: SessionEventEnvelopeV1) { return this.projections.apply(this.header.sessionId, event); }

  snapshot(accessState: RuntimeSessionSnapshot["accessState"] = "read-write"): RuntimeSessionSnapshot {
    const projection = this.projections.snapshot(this.header.sessionId);
    const values = projection.values;
    const surface = values.surface as SessionSurfaceView;
    const agentMode = values.agentMode as { readonly mode: RuntimeAgentMode; readonly revision: number };
    return {
      kind: "session-snapshot", schemaVersion: 1, sessionId: this.header.sessionId,
      historyGeneration: this.header.historyGeneration,
      createdAt: this.header.createdAt, updatedAt: values.updatedAt as string,
      workspaceRoot: values.workspaceRoot as string | null, ...(this.header.worktree ? { worktree: this.header.worktree } : {}), agentForm: this.header.lineage?.origin === "delegation" ? "agent" : mainAgentFormFromPresetId(this.header.createdWith.presetId), agentFormId: "actspace.main", agentMode: agentMode.mode, agentModeRevision: agentMode.revision, throughJournalSeq: projection.throughJournalSeq, accessState,
      ...sessionFacts(this.projections, this.header.sessionId),
      messages: surface.entries.map(entry => ({ kind: entry.node.kind, messageId: entry.node.messageId, content: entry.node.content, ...(entry.node.kind === "tool-result" ? { callId: entry.node.callId } : {}) })),
      tools: values.tools as readonly RuntimeToolView[], lineage: this.header.lineage as RuntimeJsonValue | null,
      ...(this.header.harnessEngineer ? { harnessEngineer: this.header.harnessEngineer } : {}),
      ...(typeof values.ownerAgentId === "string" ? { ownerAgentId: values.ownerAgentId } : {}),
      ...(this.header.space ? { space: this.header.space } : {}),
    };
  }
}

function applyTool(state: readonly RuntimeToolView[], sessionId: string, event: SessionEventEnvelopeV1, allowlist: RendererAllowlist | undefined): readonly RuntimeToolView[] {
  if (!isRecord(event.data)) return state;
  const data = event.data; const callId = stringValue(data.callId);
  if (!callId) return state;
  if (event.type === "tool/call") {
    const tool = createRunningToolView({ sessionId, callId, agentRunId: stringValue(data.agentRunId) ?? "unknown", turnId: stringValue(data.turnId) ?? "unknown", stepId: stringValue(data.stepId) ?? "unknown", pluginId: stringValue(data.pluginId) ?? event.source.ownerPluginId, name: stringValue(data.name) ?? "unknown" }, event, data.args ?? {}, projectRendererHint(data.renderer, allowlist));
    return [...state.filter(item => item.callId !== callId), tool].sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.callId.localeCompare(b.callId));
  }
  const previous = state.find(item => item.callId === callId);
  if (!previous) return state;
  let next = previous;
  if (["tool-workflow/run-start", "tool-workflow/agent-start", "tool/code-dispatch-start"].includes(event.type)) next = { ...previous, phase: "executing" };
  if (["tool/result", "tool/recovery-outcome"].includes(event.type)) next = completeFromEvent(previous, event, allowlist);
  return next === previous ? state : state.map(item => item.callId === callId ? next : item);
}

function completeFromEvent(previous: RuntimeToolView, event: SessionEventEnvelopeV1, rendererAllowlist: RendererAllowlist | undefined): RuntimeToolView {
  const data = isRecord(event.data) ? event.data : {};
  // 恢复事实没有工具输出或可信结束时长。只读本条事件，不回扫派发和审批记录。
  if (event.type === "tool/recovery-outcome") {
    const state = data.outcome;
    if (state !== "not-started" && state !== "outcome-unknown") return previous;
    const summary = TOOL_RECOVERY_SUMMARY[state];
    return Object.freeze({ ...previous, state, phase: null, finishedAt: event.time, durationMs: null, summary,
      failure: state === "not-started" ? null : projectFailure(state, summary) });
  }
  const rawStatus = stringValue(data.status);
  const status = rawStatus === "failed" || rawStatus === "denied" || rawStatus === "aborted" || rawStatus === "outcome-unknown" || rawStatus === "completed"
    ? rawStatus
    : "completed";
  const result = {
    status,
    callId: previous.callId,
    pluginId: previous.pluginId,
    name: previous.name,
    registrationId: "journal",
    definitionVersion: 1,
    definitionDigest: "journal",
    summary: stringValue(data.summary) ?? (status === "completed" ? "Tool completed." : `Tool ${status}.`),
    modelOutput: Array.isArray(data.modelOutput) ? data.modelOutput : [],
    detail: Array.isArray(data.detail) ? data.detail : [],
    artifacts: Array.isArray(data.artifacts) ? data.artifacts : [],
    failure: isRecord(data.failure) ? {
      code: stringValue(data.failure.code) ?? "TOOL_FAILURE",
      message: stringValue(data.failure.message) ?? "Tool failed.",
      retryable: data.failure.retryable === true,
      phase: "body" as const,
    } : undefined,
    ...(data.approvalMode === "auto" || data.approvalMode === "manual" || data.approvalMode === "session" ? { approvalMode: data.approvalMode as "auto" | "manual" | "session" } : {}),
    ...(typeof data.approvalReason === "string" ? { approvalReason: data.approvalReason } : {}),
    finalizerFailures: [],
    dispatched: true,
  } as const;
  return completeToolView(previous, result, event.time, projectRendererHint(data.renderer, rendererAllowlist));
}

function isRecord(value: RuntimeJsonValue | undefined): value is Readonly<Record<string, RuntimeJsonValue>> {
  return value !== undefined && value !== null && typeof value === "object" && !Array.isArray(value);
}

function stringValue(value: RuntimeJsonValue | undefined): string | null {
  return typeof value === "string" && value.length > 0 ? redactProjectionText(value, 240) : null;
}
