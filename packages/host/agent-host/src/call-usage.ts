import type { AgentApplicationContract } from "@actspace/agent-service";
import { isRecord, type CallUsage } from "@actspace/shared/host-protocol";
import type { SessionEventEnvelopeV1, TaskRecord } from "@actspace/shared/runtime-v2";
import { projectSessionUsageActivities } from "@actspace/stats-read-model";

function elapsed(start: string, end: string) {
  const duration = Date.parse(end) - Date.parse(start);
  return Number.isFinite(duration) ? Math.max(0, duration) : 0;
}

function text(content: unknown) {
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.map(block => isRecord(block) && block.type === "text" &&
    typeof block.text === "string" ? block.text : "").join("") : "";
}

/** Read once at settlement, starting at the call's acceptance, not on status polls.
 * Ignore unrelated runs, including any started after the terminal record. */
export async function settleCall(app: AgentApplicationContract, sessionId: string, tasks: readonly TaskRecord[]) {
  const usage: CallUsage = {
    requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0,
    costUsd: 0, unpricedRequests: 0, approvalMs: 0, durationMs: 0, subagents: 0,
    models: Object.create(null), tools: Object.create(null),
  };
  const runIds = new Set(tasks.map(task => task.runId).filter(Boolean));
  const children = new Map<string, number>();
  const events: SessionEventEnvelopeV1[] = [];
  const { events: tail } = await app.inspectSessionEventsAfter(sessionId, tasks[0]!.acceptedSeq);
  let active: string | undefined, started = "", last = "", ended = "", finalText = "", stopped = false;
  for (const event of tail) {
    const d = isRecord(event.data) ? event.data : {};
    if (event.type === "plugin/actspace.agent-service/run" && d.op === "start" &&
      typeof d.runId === "string" && runIds.has(d.runId)) {
      active = d.runId;
      started = last = event.time;
      continue;
    }
    if (!active) continue;
    if (event.type === "plugin/actspace.agent-service/task" && d.op === "stop"
      && d.taskId === tasks.at(-1)?.taskId && d.runId === active) stopped = true;
    const recovered = event.type === "plugin/actspace.agent-service/queue" && d.op === "recover";
    if (recovered || (event.type === "plugin/actspace.agent-service/run" && d.op === "finish" && d.runId === active)) {
      ended = recovered ? last : event.time;
      usage.durationMs += elapsed(started, ended);
      active = undefined;
      continue;
    }
    last = event.time;
    events.push(event);
    if (event.type === "assistant/message" && active === tasks.at(-1)?.runId) finalText = text(d.content);
    if (event.type === "subagent/spawned" && typeof d.agentId === "string")
      children.set(d.agentId, typeof d.inheritedThroughSeq === "number" ? d.inheritedThroughSeq : -1);
  }
  usage.subagents = children.size;

  async function add(id: string, records: readonly SessionEventEnvelopeV1[]) {
    const snapshot = await app.inspectSession(id);
    for (const row of projectSessionUsageActivities(snapshot, records)) {
      usage.requests++;
      const model = row.model ?? "unknown";
      usage.models[model] = (usage.models[model] ?? 0) + 1;
      if (row.costUsd === null) usage.unpricedRequests++;
      else usage.costUsd += row.costUsd;
      for (const field of ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "totalTokens"] as const)
        usage[field] += row.tokens[field] ?? 0;
    }
    const tools = new Map<string, string>(), approvals = new Map<string, string>();
    for (const event of records) {
      const d = isRecord(event.data) ? event.data : {};
      if (event.type === "tool/call" && typeof d.name === "string" && typeof d.callId === "string") {
        tools.set(d.callId, d.name);
        (usage.tools[d.name] ??= { calls: 0, failures: 0 }).calls++;
      }
      if (event.type === "tool/result" && d.status === "failed" && typeof d.callId === "string") {
        const tool = tools.get(d.callId);
        if (tool) usage.tools[tool]!.failures++;
      }
      if (event.type === "tool/recovery-outcome" && d.outcome === "not-started" && typeof d.callId === "string") {
        const tool = tools.get(d.callId);
        if (tool && --usage.tools[tool]!.calls === 0) delete usage.tools[tool];
        tools.delete(d.callId);
      }
      if (typeof d.requestId !== "string") continue;
      if (event.type === "permission/asked") approvals.set(d.requestId, typeof d.requestedAt === "string" ? d.requestedAt : event.time);
      if (event.type === "permission/decided") {
        const asked = approvals.get(d.requestId);
        if (asked) usage.approvalMs += elapsed(asked, typeof d.decidedAt === "string" ? d.decidedAt : event.time);
        approvals.delete(d.requestId);
      }
    }
  }
  await add(sessionId, events);
  for (const [id, inherited] of children) {
    const source = await app.sessionQuerySource(id);
    if (source?.header.lineage?.origin !== "delegation" || source.header.lineage.parentSessionId !== sessionId) continue;
    const child = await app.inspectSessionEventsAfter(id, inherited);
    await add(id, child.events.filter(e => e.seq <= source.throughSeq && e.time <= ended));
  }
  return { usage, finalText, stopped };
}
