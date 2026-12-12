import { isRecord, parseDeskOperation, type HostNotification, type HostObservationPosition } from "@actspace/shared/host-protocol";

export function positioned(value: unknown, epoch: string): value is HostObservationPosition {
  return isRecord(value) && value.epoch === epoch && typeof value.subscriptionId === "string" && !!value.subscriptionId &&
    Number.isSafeInteger(value.generation) && Number(value.generation) >= 0 && Number.isSafeInteger(value.cursor) && Number(value.cursor) >= 0 &&
    typeof value.sourceHostId === "string" && !!value.sourceHostId && typeof value.sourceEpoch === "string" && !!value.sourceEpoch;
}

export function matches(previous: HostObservationPosition | undefined, next: HostObservationPosition, reconnect = false): boolean {
  return !!previous && previous.sourceHostId === next.sourceHostId && previous.sourceEpoch === next.sourceEpoch &&
    previous.generation === next.generation && (next.cursor > previous.cursor || (reconnect && next.cursor === previous.cursor));
}

function strings(record: Record<string, unknown>, ...keys: string[]) {
  return keys.every(key => typeof record[key] === "string");
}
function oneOf(value: unknown, ...values: string[]) {
  return typeof value === "string" && values.includes(value);
}
function nullableString(value: unknown) {
  return value === null || typeof value === "string";
}
function deskCall(value: unknown) {
  if (!isRecord(value) || !strings(value, "callId", "sessionId", "taskId", "createdAt", "expiresAt")) return false;
  try { parseDeskOperation(value.method, value.params); return true; }
  catch { return false; }
}
function approval(value: unknown, session: unknown) {
  return isRecord(value) && value.schemaVersion === 1 && value.sessionId === session &&
    strings(value, "requestId", "callId", "agentRunId", "agentId", "pluginId", "toolName",
      "definitionDigest", "normalizedArgsDigest", "requestedAt", "expiresAt") &&
    Array.isArray(value.reasons) && Array.isArray(value.resources) &&
    Array.isArray(value.grantSuggestions) && Array.isArray(value.supportedLifetimes);
}
function settled(value: unknown, session: unknown) {
  if (!isRecord(value) || !isRecord(value.request) || !approval(value.request, session)) return false;
  const decision = value.decision;
  if (!isRecord(decision) || !strings(decision, "decidedAt") || decision.requestId !== value.request.requestId) return false;
  return decision.kind === "once" || (decision.kind === "session" && strings(decision, "suggestionId")) ||
    (decision.kind === "deny" && oneOf(decision.code, "user-denied", "timeout", "aborted", "broker-unavailable", "invalid-decision"));
}
function tasks(t: unknown) {
  return isRecord(t) && strings(t, "sessionId") && typeof t.paused === "boolean" && Number.isSafeInteger(t.revision)
    && Array.isArray(t.queue) && t.queue.every(id => typeof id === "string")
    && Array.isArray(t.tasks) && t.tasks.every(task => isRecord(task) && strings(task, "taskId", "submissionId")
      && "content" in task && Number.isSafeInteger(task.acceptedSeq)
      && oneOf(task.state, "pending", "claimed", "completed", "failed", "cancelled", "interrupted")
      && nullableString(task.targetRunId) && nullableString(task.runId) && nullableString(task.continuationOf))
    && Array.isArray(t.runs) && t.runs.every(run => isRecord(run) && strings(run, "runId", "taskId")
      && "configuration" in run && "result" in run && isRecord(run.harness) && strings(run.harness, "harnessId", "generationId")
      && Number.isSafeInteger(run.harness.revision) && oneOf(run.state, "running", "completed", "failed", "cancelled", "interrupted"));
}
function projection(update: unknown) {
  if (!isRecord(update) || !strings(update, "sessionId") || !Number.isSafeInteger(update.throughJournalSeq) || !isRecord(update.values)) return false;
  const e = update.event;
  return isRecord(e) && e.recordKind === "event" && Number.isSafeInteger(e.seq) && Number.isSafeInteger(e.eventVersion)
    && strings(e, "type", "time") && oneOf(e.criticality, "required", "ignorable") && isRecord(e.source) && strings(e.source, "ownerPluginId")
    && "data" in e && (e.surface === null || (isRecord(e.surface) && oneOf(e.surface.kind, "append", "replace")))
    && isRecord(e.provenance) && Array.isArray(e.provenance.sourceEventSeqs) && Array.isArray(e.provenance.contributorIds)
    && (e.provenance.runtimeSelectionSeq === null || Number.isSafeInteger(e.provenance.runtimeSelectionSeq));
}
function live(e: unknown): boolean {
  if (!isRecord(e) || !strings(e, "sessionId", "agentRunId", "turnId")) return false;
  switch (e.kind) {
    case "compaction-started": return true;
    case "compaction-finished": return Number.isFinite(e.durationMs) && Number.isSafeInteger(e.removedCount);
    case "compaction-failed": case "run-state": return strings(e, "message");
    case "inbox-claimed": return strings(e, "messageId");
    case "assistant-delta": case "reasoning-delta": return strings(e, "message", "requestId", "messageId");
    case "tool-call-delta": return strings(e, "callId", "name", "requestId", "messageId", "argumentsDelta");
    case "tool-progress": return strings(e, "stepId", "callId", "pluginId", "name", "message");
    case "tool-started": return strings(e, "callId", "name", "requestId");
    case "tool-prepared": return strings(e, "callId", "name", "requestId") && "arguments" in e;
    case "tool-finished": return strings(e, "callId", "name", "requestId", "resultEventId") && isRecord(e.result) && oneOf(e.result.status, "completed", "failed", "denied", "aborted", "outcome-unknown");
    default: return false;
  }
}

function agentsChanged(p: unknown): boolean {
  if (!isRecord(p)) return false;
  if (p.type === "resync") return true;
  if (p.type !== "change" || !isRecord(p.change)) return false;
  const { type, agent } = p.change;
  if (type === "removed") return strings(p.change, "agentId");
  if (type !== "added" && type !== "updated" && type !== "promoted") return false;
  return isRecord(agent) && agent.schemaVersion === 1 && strings(agent, "id", "name", "description", "createdAt")
    && Number.isSafeInteger(agent.avatar) && typeof agent.runnable === "boolean"
    && typeof agent.origin === "string" && ["user", "coordinator", "evolved", "migrated", "builtin", "server"].includes(agent.origin)
    && (agent.scope === "global" || (isRecord(agent.scope) && (strings(agent.scope, "space") || strings(agent.scope, "session"))))
    && (agent.model === null || (isRecord(agent.model) && strings(agent.model, "model") &&
      (agent.model.thinking === null || oneOf(agent.model.thinking, "off", "low", "medium", "high", "xhigh", "max"))));
}

function spaceChanged(p: unknown, single: boolean) {
  if (!isRecord(p) || (single && !strings(p, "spaceId"))) return false;
  if (p.type === "resync") return true;
  if (p.type !== "change" || !isRecord(p.change)) return false;
  const c = p.change;
  if (!single) {
    if (c.type === "removed") return strings(c, "id");
    return oneOf(c.type, "added", "updated") && isRecord(c.summary) && strings(c.summary, "id", "name", "createdAt")
      && oneOf(c.summary.state, "active", "archived") && Number.isSafeInteger(c.summary.avatar)
      && Number.isSafeInteger(c.summary.memberCount) && Number.isSafeInteger(c.summary.awaitingDecision);
  }
  switch (c.type) {
    case "space-changed": return isRecord(c.space) && c.space.id === p.spaceId && c.space.schemaVersion === 1 &&
      strings(c.space, "name", "instructions", "createdAt") && Number.isSafeInteger(c.space.avatar) &&
      oneOf(c.space.state, "active", "archived") && isRecord(c.space.coordinator) && Array.isArray(c.space.members);
    case "members-changed": return Array.isArray(c.members) && c.members.every(m => isRecord(m) &&
      strings(m, "sessionId", "agentId", "name", "description", "status") && typeof m.local === "boolean" && Number.isSafeInteger(m.avatar));
    case "member-status": return strings(c, "sessionId") && oneOf(c.role, "coordinator", "worker") && isRecord(c.state) && strings(c.state, "status");
    case "board-changed": case "subscription": return isRecord(c.change) && strings(c.change, "type");
    case "message": return isRecord(c.entry) && strings(c.entry, "id", "at", "preview") && Number.isSafeInteger(c.entry.seq)
      && oneOf(c.entry.kind, "agent", "result", "external", "reply") && isRecord(c.entry.from) && Array.isArray(c.entry.to);
    case "keep-suggested": return strings(c, "agentId");
    default: return false;
  }
}
function connection(c: unknown) {
  return isRecord(c) && strings(c, "id", "hostId", "name") && oneOf(c.state, "connecting", "connected", "offline", "revoked", "incompatible")
    && isRecord(c.endpoint) && ((c.endpoint.kind === "wss" && strings(c.endpoint, "url")) ||
      (c.endpoint.kind === "ssh" && strings(c.endpoint, "alias") && Number.isSafeInteger(c.endpoint.port)));
}
function hand(h: unknown) {
  return isRecord(h) && strings(h, "connectionId", "hostId", "name", "prefix") && (h.role === null || oneOf(h.role, "hand", "agent"))
    && typeof h.hand === "boolean" && typeof h.enabled === "boolean" && typeof h.canSetModel === "boolean"
    && oneOf(h.toolsState, "none", "loading", "ready", "error") && (h.sandbox === null || typeof h.sandbox === "boolean")
    && Number.isSafeInteger(h.modelCount) && nullableString(h.firstModel) && Array.isArray(h.tools)
    && h.tools.every(t => isRecord(t) && strings(t, "name", "proxyName") && oneOf(t.status, "ok", "too-long", "invalid-name"));
}
function direct(v: unknown): boolean {
  if (!isRecord(v)) return false;
  const p = v.payload;
  switch (v.kind) {
    case "live": return live(v.event);
    case "activity": return strings(v, "sessionId") && typeof v.running === "boolean";
    case "state": return v.state === "ready" || v.state === "blocked" || v.state === "draining";
    case "desk-calls": return Array.isArray(v.calls) && v.calls.every(deskCall);
    case "hand-tools-changed": return strings(v, "digest");
    case "approvals": return strings(v, "sessionId") && Array.isArray(v.requests) &&
      v.requests.every(r => approval(r, v.sessionId)) && (v.settled === undefined || settled(v.settled, v.sessionId));
    case "tasks": return tasks(v.snapshot);
    case "projection": return projection(v.update);
    case "sessions-changed": case "session-changed": return true;
    case "resync-required": return v.reason === "overflow" || v.reason === "reconnected";
    case "hostHandsChanged": return Array.isArray(p) && p.every(hand);
    case "hostsChanged": return Array.isArray(p) && p.every(connection);
    case "settingsChanged": return isRecord(p) && strings(p, "revision") && Array.isArray(p.changedNamespaces) &&
      p.changedNamespaces.every(n => typeof n === "string" && ["general", "models", "media", "tools", "skills", "subagents"].includes(n));
    case "speechReady": return isRecord(p) && strings(p, "clipId", "sha256") && p.mediaType === "audio/mpeg" &&
      Number.isSafeInteger(p.size) && Number.isFinite(p.expiresAt);
    case "agentsChanged": return agentsChanged(p);
    case "spacesChanged": case "spaceChanged": return spaceChanged(p, v.kind === "spaceChanged");
    case "reviewChanged": return isRecord(p) && strings(p, "workspaceId") && Number.isSafeInteger(p.generation) && p.reason === "refresh";
    case "harnessEvolutionChanged": return isRecord(p) && (p.kind === "run" || p.kind === "edit" || p.kind === "settings");
    case "englishLearningStateChanged": return isRecord(p) && typeof p.enabled === "boolean" && Number.isSafeInteger(p.revision) &&
      oneOf(p.promptStatus, "off", "active") && oneOf(p.speechStatus, "idle", "unconfigured", "unsupported", "synthesizing", "playing", "error") &&
      nullableString(p.targetSessionId) && nullableString(p.notice) && Number.isSafeInteger(p.queuedSegments) &&
      typeof p.hasApiKey === "boolean" && (p.error === null || (isRecord(p.error) && strings(p.error, "code", "message")));
    case "hostPairingProgress": case "hostModelProgress": return isRecord(p) && strings(p, "requestId") &&
      Array.isArray(p.elapsedMs) && p.elapsedMs.every(Number.isFinite) && (v.kind === "hostModelProgress"
        ? p.stage === "write" && oneOf(p.state, "running", "completed", "failed")
        : oneOf(p.stage, "connect", "authenticate", "credentials", "verify") && oneOf(p.state, "running", "completed", "failed", "cancelled"));
    case "hostUploadProgress": return isRecord(p) && strings(p, "sessionId", "submissionId") && oneOf(p.state, "uploading", "submitting", "finished") && Number.isFinite(p.bytes) && Number.isFinite(p.total);
    default: return false;
  }
}

export function notification(event: unknown, epoch: string): event is HostNotification {
  if (!positioned(event, epoch) || !("value" in event) || !isRecord(event.value)) return false;
  if (event.value.kind !== "hostEvent") return direct(event.value);
  const p = event.value.payload;
  return isRecord(p) && positioned(p.event, epoch) && p.hostId === p.event.sourceHostId && "value" in p.event && direct(p.event.value);
}
