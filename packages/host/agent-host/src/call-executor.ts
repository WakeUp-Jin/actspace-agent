import { isDeepStrictEqual } from "node:util";
import { FINAL_REPLY_BYTES, HostError, isRecord, type CallExecutor, type MemberBinding } from "@actspace/shared/host-protocol";
import type { TaskRecord, TaskSnapshot } from "@actspace/shared/runtime-v2";
import type { HostRpcOptions } from "./rpc.js";
import { TaskPositions } from "./task-positions.js";
import { settleCall } from "./call-usage.js";
import { workspace } from "./plugins/plugin.js";

function chain(positions: TaskPositions, snapshot: TaskSnapshot, callId: string): TaskRecord[] {
  const first = positions.bySubmission(snapshot, callId);
  if (!first || !isRecord(first.content) || !isRecord(first.content.serviceCall)
    || first.content.serviceCall.callId !== callId) return [];
  const tasks = [first];
  // One original submission and at most three continuations. Never infer an
  // interrupted call's fate from a session-wide pause or the latest Run.
  let task = first;
  while (task.state === "interrupted" && task.runId && tasks.length <= 3) {
    const next = positions.bySubmission(snapshot, "restart:" + task.runId);
    if (!next || next.continuationOf !== task.taskId) break;
    tasks.push(next);
    task = next;
  }
  return tasks;
}

export function createCallExecutor(options: HostRpcOptions): CallExecutor {
  const { application: app, registry } = options;
  const positions = new TaskPositions();

  async function published(binding: MemberBinding) {
    if (!registry || registry.hostId !== binding.hostId) throw new HostError("FORBIDDEN", "Invalid member service");
    // Only this service's published, runnable global instances may accept calls.
    const response = await registry.resolve("agents.get")({ agentId: binding.agentId }, {
      deviceId: binding.pairingId, connectionId: binding.pairingId,
      notify() {}, onClose() {}, afterReply() {},
    });
    const agent = isRecord(response) && response.ok === true ? response.value : null;
    if (!isRecord(agent) || agent.id !== binding.agentId || agent.scope !== "global" || agent.runnable !== true
      || agent.engine || agent.server || agent.origin === "server")
      throw new HostError("FORBIDDEN", "Instance is not published or cannot run");
  }

  async function existing(sessionId: string) {
    try { return await app.inspectSession(sessionId); }
    catch (error) {
      if (isRecord(error) && error.code === "ENOENT") return;
      throw error;
    }
  }

  async function lookup(sessionId: string, callId: string) {
    const session = await existing(sessionId);
    if (!session) return;
    if (!session.space?.binding) throw new HostError("FORBIDDEN", "Not a visiting session");
    const { snapshot } = await app.taskCommand({ sessionId, op: "snapshot" });
    const tasks = chain(positions, snapshot, callId);
    const current = tasks.at(-1);
    if (current) return { tasks, current, snapshot, binding: session.space.binding };
  }

  return {
    async ensure(binding, sessionId) {
      await published(binding);
      const session = await existing(sessionId);
      if (session) {
        if (!isDeepStrictEqual(session.space?.binding, binding))
          throw new HostError("CONFLICT", "Session already belongs to another binding");
        // The header can reach disk before the first owner event.
        if (session.ownerAgentId !== binding.agentId) {
          if (await app.latestSessionEvent(sessionId, "session/agent-set")) throw new HostError("CONFLICT", "Wrong member instance");
          await app.updateSessionOwner(sessionId, binding.agentId);
        }
        return session.workspaceRoot ?? undefined;
      }
      const prepared = await workspace(options).prepare({});
      try {
        await app.createMainSession(sessionId, prepared.workspaceRoot, "agent", prepared.worktree, undefined,
          { agentId: binding.agentId, space: { role: "worker", spaceId: binding.spaceId, binding } });
        return prepared.workspaceRoot;
      } catch (error) { await prepared.rollback(); throw error; }
    },
    async submit(sessionId, call, mode) {
      const { binding, callId, sender, context, target, permissionMode } = call;
      if (callId.startsWith("restart:") || callId.startsWith("background-wake:"))
        throw new HostError("CONFLICT", "Reserved submission id");
      const session = await app.inspectSession(sessionId);
      if (!isDeepStrictEqual(session.space?.binding, binding) || session.ownerAgentId !== binding.agentId ||
          target.hostId !== binding.hostId || target.agentId !== binding.agentId ||
          (target.sessionId !== undefined && target.sessionId !== sessionId))
        throw new HostError("FORBIDDEN", "Wrong member binding");
      const content = { kind: "composer-task", prepared: call.input, original: { sender },
        serviceCall: { callId, binding, sender, permissionMode, ...(context !== undefined ? { context } : {}) } };
      const prior = positions.bySubmission((await app.taskCommand({ sessionId, op: "snapshot" })).snapshot, callId);
      if (prior) {
        if (!isDeepStrictEqual(prior.content, content)) throw new HostError("CONFLICT", "Call has different content");
        return prior.taskId;
      }
      await published(binding);
      await app.updateSessionPermissionMode(sessionId, mode);
      const receipt = await app.submitTask(sessionId, callId, content);
      if (receipt.durableSeq === null) throw new HostError("CONFLICT", "Member task must be durable");
      return receipt.task.taskId;
    },
    async inspect(sessionId, callId) {
      const found = await lookup(sessionId, callId);
      if (!found) return null;
      const { current, tasks, snapshot, binding } = found;
      const taskId = tasks[0]!.taskId;
      if (current.state === "pending") return { taskId, state: "queued" };
      if (current.state === "claimed") {
        const approvalIds = options.approvals.list(sessionId).filter(a => a.agentRunId === current.runId).map(a => a.requestId);
        return approvalIds.length ? { taskId, state: "approval", approvalIds } : { taskId, state: "running" };
      }
      const run = snapshot.runs.find(r => r.runId === current.runId);
      const result = isRecord(run?.result) ? run.result : {};
      const settled = await settleCall(app, sessionId, tasks);
      // A crash after the durable stop and before finish yields an interrupted
      // task that TaskLedger deliberately never restarts. Release the call slot.
      const outcome = current.state === "interrupted" && settled.stopped ? "cancelled" : current.state;
      if (outcome === "interrupted" && tasks.length <= 3) return { taskId, state: "queued" };
      const reply = typeof result.finalText === "string" ? result.finalText : settled.finalText;
      const bytes = Buffer.from(reply);
      let end = Math.min(bytes.length, FINAL_REPLY_BYTES);
      while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
      return { taskId, state: "done", result: {
        outcome, reply: bytes.toString("utf8", 0, end), ...(end < bytes.length ? { truncated: true } : {}),
        ...(current.state === "failed" ? { error: typeof result.error === "string" ? result.error.slice(0, 2048) : "执行失败" } : {}),
        address: { hostId: binding.hostId, agentId: binding.agentId, sessionId }, usage: settled.usage,
      } };
    },
    async cancel(sessionId, callId) {
      const found = await lookup(sessionId, callId);
      if (!found || (found.current.state !== "pending" && found.current.state !== "claimed")) return;
      await app.abortRun(sessionId, "call-cancel", found.current.taskId);
    },
    async permission(sessionId, mode) { await app.updateSessionPermissionMode(sessionId, mode); },
    async archive(sessionId, archived) { await app.updateSessionMetadata(sessionId, { archived }); },
  };
}
