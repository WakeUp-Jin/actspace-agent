import { randomUUID } from "node:crypto";
import { MainAgentInbox } from "@actspace/agent";
import type { PeerCalls } from "@actspace/connections";
import type { SessionHandle } from "@actspace/session-persistence";
import { SpaceServiceError, type RemoteSpaceMember, type SpaceMember } from "@actspace/shared";
import type { MemberPort } from "@actspace/shared/host-protocol";
import type { SpaceRuntimePort } from "./ports.js";
import { sessionFacts } from "./session-state.js";

const DELIVERED = Symbol.for("actspace.space.delivered");
/** Incremental journal projection also survives a crash between inbox commit and index append. */
function receiptInSession(session: SessionHandle, id: string): string | undefined {
  return session.journal
    .project(
      DELIVERED,
      () => new Map<string, string>(),
      (state, event) => {
        if (event.type !== "agent/inbox/spliced") return state;
        const data = event.data as { operation?: string; notice?: { taskId?: string; title?: string } };
        if (data.operation === "enqueue" && data.notice?.taskId?.startsWith("space:"))
          state.set(data.notice.taskId.slice(6), data.notice.title ?? "");
        return state;
      },
    )
    .get(id);
}
export function isRemote(m: SpaceMember): m is RemoteSpaceMember {
  return m.location === "server" && !!m.binding && !!m.address;
}

type Mail = {
  id: string; kind: string; at: string; previous(time: string): void;
  wake: Parameters<SpaceRuntimePort["wakeSession"]>[1];
};

type StoppableRuntime = {
  readonly runs: { abort(sessionId: string): Promise<unknown>; readonly service: { waitForIdle(sessionId: string): Promise<unknown> } };
  readonly backgroundTasks?: {
    list(sessionId: string): readonly { readonly taskId: string; readonly status: string }[];
    stopByUser(sessionId: string, taskId: string): Promise<unknown>;
  };
};
/**
 * Stops everything one session has going: its Run, then the commands and subagents it left running in the background.
 * Aborting the Run alone leaves those alive, and in a stopped or archived Space nothing would ever collect them.
 */
export async function stopSessionWork(runtime: StoppableRuntime, sessionId: string): Promise<void> {
  await runtime.runs.abort(sessionId);
  await runtime.runs.service.waitForIdle(sessionId);
  const tasks = runtime.backgroundTasks;
  if (!tasks) return;
  // After the Run is idle: a command it was still waiting on can no longer move to the background.
  await Promise.all(tasks.list(sessionId).filter(task => task.status === "running").map(task => tasks.stopByUser(sessionId, task.taskId)));
}

export async function stopLocalMember(runtime: SpaceRuntimePort, sid: string, callId?: string): Promise<string[]> {
  if (callId === undefined) {
    await runtime.stop(sid);
    return [];
  }
  const { running, claimedCallIds } = sessionFacts(await runtime.open(sid));
  if (!running || !claimedCallIds.has(callId)) return [];
  // The Run may have finished since we read the journal. Never abort its successor.
  return await runtime.stopRun(sid, running.id) ? [callId] : [];
}

export function localMember(runtime: SpaceRuntimePort, sid: string, mail?: Mail): MemberPort {
  const facts = async () => sessionFacts(await runtime.open(sid));
  return {
    async send(input, sender) {
      const session = await runtime.open(sid);
      const id = mail?.id ?? randomUUID();
      const previous = receiptInSession(session, id);
      if (previous) mail?.previous(previous);
      else await new MainAgentInbox(session).enqueue(input,
        { taskId: 'space:' + id, kind: "space", title: mail?.at ?? new Date().toISOString(), status: mail?.kind ?? "agent" },
        { source: "agent_message", senderId: sender });
      await session.flush();
      return id;
    },
    wake: () => runtime.wakeSession(sid, mail?.wake ?? { resumePaused: true }),
    async status() {
      const session = await runtime.open(sid);
      const f = sessionFacts(session);
      return { connection: "online", stale: false, pending: 0, queued: f.pendingTasks.size,
        running: Number(!!f.running && !f.approvals.size), approval: Number(!!f.approvals.size),
        approvalIds: [...f.approvals.keys()], version: session.lastSeq };
    },
    async result(id) {
      const run = (await facts()).finished;
      if (run?.id !== id) return;
      return { outcome: run.outcome === "done" ? "completed" : run.outcome === "stopped" ? "cancelled" :
        run.outcome === "interrupted" ? "interrupted" : "failed", reply: run.reply, error: run.failure,
        // Local accounting is read from the journal projection, never from call summaries.
        usage: { requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
          totalTokens: 0, costUsd: 0, unpricedRequests: 0, approvalMs: 0, durationMs: 0, subagents: 0, models: {}, tools: {} } };
    },
    async stop(id) { await stopLocalMember(runtime, sid, id); },
    async setPermission(permissionMode, version) {
      await runtime.setPermissionMode(sid, permissionMode);
      return { permissionMode, version: version + 1 };
    },
    async archive(archived) {
      if (archived) await runtime.stop(sid);
      else await runtime.wakePendingSessions([sid], { resumePaused: true });
    },
    workDir: async () => (await facts()).workspaceRoot,
  };
}

export function remoteMember(calls: PeerCalls, member: RemoteSpaceMember, coordinator: string,
  callId: string = randomUUID()): MemberPort {
  const { binding } = member;
  return {
    async send(input, sender, context) {
      if (member.serverMode === "hand") throw new SpaceServiceError("SERVER_IS_HAND", "成员已切换为手");
      if (calls.repeatedInput(binding, callId, sender, input)) return callId;
      return calls.submit({ binding, callId, target: calls.address(binding), input, sender, context,
        permissionMode: calls.memberPermission(binding)?.permissionMode ?? member.permissionMode }, [coordinator]);
    },
    async wake() { /* The executor schedules a durable submission. */ },
    async status() { return calls.status(binding); },
    async result(id) {
      const row = calls.get(binding.pairingId, id);
      if (row?.binding.memberId === binding.memberId) return row.receipt?.result;
    },
    async stop(id) {
      if (id) calls.cancel(binding, id);
      else for (const row of calls.activeCalls(binding)) calls.cancel(binding, row.callId);
    },
    async setPermission(permissionMode, version) {
      return calls.setMemberPermission(binding, permissionMode, version);
    },
    async archive(archived) {
      if (calls.bindingState(binding).archived !== archived) calls.change(binding, archived ? "archive" : "restore");
    },
    async workDir() { return calls.workDir(binding); },
  };
}
