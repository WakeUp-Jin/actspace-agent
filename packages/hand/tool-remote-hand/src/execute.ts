import type { HandCallParams, HandCallResponse, HandCallResult, HandEvaluateResult, HandModelOutputBlock, HandOrigin, HandResultResponse } from "@actspace/shared/host-protocol";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { ToolBodyResult, ToolExecutionContext, ToolModelOutputBlock } from "@actspace/tool-runtime";
import type { RemoteHandPorts, RemoteHandServer } from "./types.js";

const HAND_DISCONNECT_GRACE_MS = 30_000;

export type RemoteCallDeps = {
  readonly ports: RemoteHandPorts;
  readonly target: RemoteHandServer;
  readonly tool: string;
  readonly current: (settling?: boolean) => RemoteHandServer | undefined;
};

export function failed(code: string, message: string, retryable = false, origin?: HandOrigin): ToolBodyResult {
  return {
    status: "failed", modelOutput: [{ type: "text", text: message }], summary: message,
    detail: origin ? [{ label: "origin", value: origin }] : [],
    failure: { code, message, retryable },
  };
}

/** A disconnect is untyped on HostClient and retryable MAINTENANCE on reverse links. */
function isTransportError(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("kind" in error)) return true;
  return error.kind === "MAINTENANCE" && "retryable" in error && error.retryable === true;
}
export function messageOf(error: unknown): string { return error instanceof Error ? error.message : "Remote request failed"; }

type Answer = Pick<HandCallParams, "decision" | "sessionGrant">;
export const availableTools = (server: Pick<RemoteHandServer, "tools">) => server.tools.filter(item => item.name !== "remote_hand" && item.modes.includes("agent"));
export async function executeRemoteCall(args: Readonly<Record<string, RuntimeJsonValue>>, context: ToolExecutionContext, deps: RemoteCallDeps): Promise<ToolBodyResult> {
  const { ports, target, tool, current } = deps;
  const { pairingId, serverName, serverId } = target;
  const origin = { serverId, serverName, tool };
  const fail = (code: string, message: string, retryable = false) => failed(code, message, retryable, origin);
  const offline = () => fail("SERVER_OFFLINE", `Server ${serverName} is offline. No command was sent.`, true);
  if (!target.online) return offline();
  const tools = availableTools(target);
  if (!tools.some(item => item.name === tool)) {
    return fail("TOOL_UNAVAILABLE", `Tool ${tool} unavailable on ${serverName}. Available: ${tools.map(item => item.name).join(", ")}.`);
  }

  const { callId, sessionId, turnId, stepId, agentRunId, signal } = context;
  const mode = () => context.currentPermissionMode?.() ?? context.permissionMode ?? "default";
  const action = { sessionId, callId, toolName: tool, arguments: args };
  const cancel = () => ports.call(pairingId, "hand.cancel", { sessionId, callId }).catch(() => undefined);
  const abort = () => { void cancel(); };
  // Release an unsubmitted ticket on every terminal review path, including a declined recheck.
  const decline = async (code: string, message: string) => {
    await cancel();
    return fail(code, message);
  };
  let evaluation: HandEvaluateResult | undefined;
  let answer: Answer | undefined;
  // Only an explicit recheck can authorize another submission. A transport failure never does.
  for (;;) {
    if (signal.aborted) return fail("ABORTED", "Call cancelled before dispatch.");
    const server = current();
    if (!server) return fail("FORBIDDEN", `Cannot borrow from ${serverName}.`);
    if (!server.online) return offline();
    const permissionMode = mode();
    if (!evaluation) {
      try { evaluation = await ports.call(pairingId, "hand.evaluate", { ...action, permissionMode }) as HandEvaluateResult; }
      catch (error) { return isTransportError(error) ? offline() : fail("REMOTE_ERROR", messageOf(error)); }
    }
    if (evaluation?.decision === "deny") return fail(evaluation.code, evaluation.message);
    if (!evaluation?.evaluationId || !evaluation.digest || (evaluation.decision !== "ask" && evaluation.decision !== "allow")) {
      return fail("REMOTE_ERROR", "The service returned an unreadable evaluation.");
    }
    if (evaluation.decision === "allow") answer = { decision: { kind: "unneeded", digest: evaluation.digest } };
    else if (answer?.decision.digest !== evaluation.digest || answer.decision.kind === "unneeded") {
      if (!context.reviewHand) return decline("APPROVAL_REQUIRED", "This remote call needs approval.");
      const approval = await context.reviewHand({ origin, evaluation, mode: permissionMode }).catch(async error => {
        await cancel();
        throw error;
      });
      if (approval === "mode-changed") { evaluation = answer = undefined; continue; }
      if ("code" in approval) return decline(approval.code, approval.message);
      answer = approval;
    }
    if (signal.aborted) return decline("ABORTED", "Call cancelled before dispatch.");
    if (mode() !== permissionMode) { evaluation = answer = undefined; continue; }
    const live = current();
    if (!live) return fail("FORBIDDEN", `Cannot borrow from ${serverName}.`);
    if (!live.online) return offline();
    const params: HandCallParams = { ...action, turnId, stepId, agentRunId, permissionMode, evaluationId: evaluation.evaluationId, ...answer };
    signal.addEventListener("abort", abort, { once: true });
    try {
      const outcome = await callWithRecovery(params, deps, signal, abort);
      if (!outcome) return fail("OUTCOME_UNKNOWN", `Unknown outcome on ${serverName}. Do not repeat this call.`);
      if ("recheck" in outcome) {
        if (!outcome.recheck || ("evaluationId" in outcome.recheck && outcome.recheck.evaluationId === evaluation.evaluationId)) {
          return fail("REMOTE_ERROR", "Invalid replacement evaluation.");
        }
        evaluation = outcome.recheck;
        if (mode() !== permissionMode) evaluation = answer = undefined;
        continue;
      }
      if (outcome.callId !== callId || !Array.isArray(outcome.modelOutput)) return fail("OUTCOME_UNKNOWN", "No matching result.");
      return toBody(outcome, serverId, serverName, tool);
    } catch (error) { return fail("REMOTE_ERROR", messageOf(error)); }
    finally { signal.removeEventListener("abort", abort); }
  }
}

/** Once sent, recover only by the original pairing, session and call. Never queue or repeat the action. */
async function callWithRecovery(params: HandCallParams, deps: RemoteCallDeps, signal: AbortSignal, cancel: () => void): Promise<HandCallResponse | undefined> {
  const { ports, target: { pairingId }, current } = deps;
  try { return await ports.call(pairingId, "hand.call", params) as HandCallResponse; }
  catch (error) { if (!isTransportError(error)) throw error; }
  const deadline = Date.now() + HAND_DISCONNECT_GRACE_MS;
  while (Date.now() < deadline) {
    if (!current(true)?.online) {
      const online = await new Promise<boolean>(resolve => {
        const finish = (value: boolean) => { clearTimeout(timer); unsubscribe(); resolve(value); };
        const timer = setTimeout(() => finish(false), Math.max(0, deadline - Date.now()));
        const unsubscribe = ports.subscribe(() => {
          try { if (current(true)?.online) finish(true); } catch { finish(false); }
        });
      });
      if (!online || !current(true)?.online) return;
      if (signal.aborted) cancel();
    }
    try {
      const response = await ports.call(pairingId, "hand.result", { sessionId: params.sessionId, callId: params.callId }) as HandResultResponse;
      return response?.found === true ? response.result : undefined;
    } catch (error) {
      if (!isTransportError(error)) return;
      if (current(true)?.online) await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
}

function outputBlock(block: HandModelOutputBlock, serverName: string): ToolModelOutputBlock {
  if (block.type === "text") return { type: "text", text: block.text };
  if (block.type === "json") return { type: "json", value: block.value as RuntimeJsonValue };
  // The artifact stays on the server; this machine cannot open it by id.
  const { artifact } = block;
  return { type: "text", text: `[${block.label ?? "artifact"}: ${artifact.mediaType}, ${artifact.size} bytes, stored on server ${serverName}]` };
}

export function toBody(result: HandCallResult, serverId: string, serverName: string, tool: string): ToolBodyResult {
  const origin = { label: "origin", value: { serverId, serverName, tool } };
  // The caller bounds both the number and byte size of blocks again. Reserve the first slot for identity.
  const detail = [origin, ...result.detail.filter(block => block.label !== "origin")];
  const modelOutput = result.modelOutput.map(block => outputBlock(block, serverName));
  if (result.outputId) modelOutput.unshift({ type: "text", text: `Saved on ${serverName}. Use read_output with id ${result.outputId}.` });
  const summary = result.summary;
  if (result.status === "completed") return { status: "completed", modelOutput, summary, detail };
  const code = result.failure?.code ?? (result.status === "denied" ? "POLICY_DENIED" : result.status === "aborted" ? "ABORTED" : result.status === "outcome-unknown" ? "OUTCOME_UNKNOWN" : "REMOTE_ERROR");
  const message = result.failure?.message ?? (summary || `The call ${result.status} on ${serverName}.`);
  return { status: "failed", modelOutput: modelOutput.length > 0 ? modelOutput : [{ type: "text", text: message }], summary: summary || message, detail, failure: { code, message, retryable: result.failure?.retryable ?? result.status === "aborted", ...(result.failure?.fieldPath === undefined ? {} : { fieldPath: result.failure.fieldPath }) } };
}
