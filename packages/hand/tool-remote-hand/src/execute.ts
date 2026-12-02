import { randomUUID } from "node:crypto";
import type { HandCallParams, HandCallResult, HandEvaluateResult, HandModelOutputBlock, HandResultResponse, HandToolDescriptor } from "@actspace/shared/host-protocol";
import type { ApprovalDecision, ApprovalReason, ApprovalRequest, GrantSuggestion, RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { ToolBodyResult, ToolExecutionContext, ToolModelOutputBlock } from "@actspace/tool-runtime";
import { canonical, originOf, sha256 } from "./descriptor.js";
import type { RemoteHandPorts, RemoteHandServer } from "./types.js";

/** Mirrors `HAND_DISCONNECT_GRACE_MS` of the Host protocol: a plugin bundle may not import runtime values from `@actspace/shared`. */
const HAND_DISCONNECT_GRACE_MS = 30_000;

const APPROVAL_TIMEOUT_MS = 10 * 60_000;

export type RemoteCallDeps = {
  readonly ports: RemoteHandPorts;
  readonly serverId: string;
  readonly tool: HandToolDescriptor;
  readonly proxyName: string;
  /** The server as it is now (it may have gone offline or been removed since registration). */
  readonly server: () => RemoteHandServer | undefined;
  /** Resolves true when the server is online again, false after `ms` or when `signal` aborts. */
  readonly waitOnline: (serverId: string, ms: number, signal?: AbortSignal) => Promise<boolean>;
  readonly graceMs?: number;
  readonly now?: () => number;
};

function failed(code: string, message: string, retryable: boolean, serverName: string | undefined, tool: string, serverId: string): ToolBodyResult {
  return {
    status: "failed", modelOutput: [{ type: "text", text: message }], summary: message,
    detail: serverName === undefined ? [] : [{ label: "origin", value: originOf({ serverId, serverName }, tool) as unknown as RuntimeJsonValue }],
    failure: { code, message, retryable },
  };
}

/** Transport errors have no protocol `kind`: the connection dropped or the request timed out, and the call may have run. */
function isTransportError(error: unknown): boolean {
  return !(error && typeof error === "object" && typeof (error as { kind?: unknown }).kind === "string");
}
function messageOf(error: unknown): string { return error instanceof Error ? error.message : "Remote request failed"; }

/**
 * One proxy call (设计 7.3): ask the server whether it needs approval, ask the user on this desktop, then run it on the server.
 * The decision is made here, the execution there; a disconnect in the middle is recovered by `callId` (设计 7.5).
 */
export async function executeRemoteCall(args: Readonly<Record<string, RuntimeJsonValue>>, context: ToolExecutionContext, deps: RemoteCallDeps): Promise<ToolBodyResult> {
  const { ports, serverId, tool } = deps;
  const known = deps.server();
  const name = known?.serverName ?? serverId;
  const fail = (code: string, message: string, retryable = false) => failed(code, message, retryable, name, tool.name, serverId);
  if (!known || !known.online) return fail("SERVER_OFFLINE", `Server ${name} is offline; the command was not run.`, true);
  const permissionMode = context.permissionMode ?? "default";

  let evaluation: HandEvaluateResult;
  try { evaluation = await ports.call(serverId, "hand.evaluate", { sessionId: context.sessionId, toolName: tool.name, arguments: args, permissionMode }) as HandEvaluateResult; }
  catch (error) { return fail(isTransportError(error) ? "SERVER_OFFLINE" : "REMOTE_ERROR", isTransportError(error) ? `Server ${name} is offline; the command was not run.` : messageOf(error), true); }
  if (evaluation?.decision === "deny") return fail(evaluation.code || "POLICY_DENIED", evaluation.message || "The server refused this call.");
  if (evaluation?.decision !== "allow" && evaluation?.decision !== "ask") return fail("REMOTE_ERROR", "The server returned an unreadable decision.");

  let sessionGrant: HandCallParams["sessionGrant"];
  if (evaluation.decision === "ask") {
    if (context.requestApproval === undefined) return fail("APPROVAL_REQUIRED", "This remote call needs approval, and this agent cannot ask for it.");
    const reasons: ApprovalReason[] = [...evaluation.reasons];
    if (evaluation.noSandbox) reasons.push({ code: "remote-no-sandbox", message: "这台服务器没有沙箱", risk: "medium" });
    const requestedAt = new Date();
    const request: ApprovalRequest = {
      schemaVersion: 1, requestId: randomUUID(), callId: context.callId, sessionId: context.sessionId, agentRunId: context.agentRunId,
      agentId: `main:${context.sessionId}`, pluginId: context.pluginId, toolName: context.name,
      definitionDigest: sha256(canonical(tool)), normalizedArgsDigest: sha256(canonical(args)),
      reasons, resources: [...evaluation.resources], grantSuggestions: [...evaluation.grantSuggestions], supportedLifetimes: [...evaluation.supportedLifetimes],
      requestedAt: requestedAt.toISOString(), expiresAt: new Date(requestedAt.getTime() + APPROVAL_TIMEOUT_MS).toISOString(),
      origin: originOf({ serverId, serverName: name }, tool.name),
    };
    let decision: ApprovalDecision;
    try { decision = await context.requestApproval(request, context.signal); }
    catch { return fail(context.signal.aborted ? "ABORTED" : "APPROVAL_TIMEOUT", context.signal.aborted ? "Approval was aborted." : "Approval did not finish.", context.signal.aborted); }
    if (decision.requestId !== request.requestId) return fail("APPROVAL_STALE", "Approval response does not match this request.");
    if (decision.kind === "deny") return fail(decision.code === "timeout" ? "APPROVAL_TIMEOUT" : decision.code === "broker-unavailable" ? "APPROVAL_REQUIRED" : "APPROVAL_DENIED", decision.reason ?? decision.code);
    if (decision.kind === "session") {
      const suggestion: GrantSuggestion | undefined = request.grantSuggestions.find(candidate => candidate.suggestionId === decision.suggestionId);
      if (suggestion === undefined) return fail("APPROVAL_INVALID", "Approval selected an unknown grant suggestion.");
      sessionGrant = { suggestionId: suggestion.suggestionId };
    }
  }
  if (context.signal.aborted) return fail("ABORTED", "The call was aborted before it started.", true);

  const params: HandCallParams = {
    sessionId: context.sessionId, callId: context.callId, turnId: context.turnId, stepId: context.stepId,
    ...(context.agentRunId ? { agentRunId: context.agentRunId } : {}),
    toolName: tool.name, arguments: args, permissionMode, approved: true, ...(sessionGrant ? { sessionGrant } : {}),
  };
  const onAbort = () => { void ports.call(serverId, "hand.cancel", { sessionId: context.sessionId, callId: context.callId }).catch(() => undefined); };
  context.signal.addEventListener("abort", onAbort, { once: true });
  try {
    const outcome = await callWithRecovery(params, deps, context.signal);
    if (outcome === "unknown") return fail("OUTCOME_UNKNOWN", `The connection to ${name} dropped and did not come back in time; it is not known whether the command finished.`, false);
    if (outcome === "offline") return fail("SERVER_OFFLINE", `Server ${name} is offline; the command was not run.`, true);
    if ("error" in outcome) return fail("REMOTE_ERROR", outcome.error, true);
    return toBody(outcome, serverId, name, tool.name);
  } finally { context.signal.removeEventListener("abort", onAbort); }
}

type Recovered = HandCallResult | "unknown" | "offline" | { readonly error: string };

/** `hand.call`; after a dropped connection or a timeout, wait for the server (at most the grace time) and ask `hand.result` for the same `callId`. */
async function callWithRecovery(params: HandCallParams, deps: RemoteCallDeps, signal: AbortSignal): Promise<Recovered> {
  const { ports, serverId } = deps;
  const graceMs = deps.graceMs ?? HAND_DISCONNECT_GRACE_MS;
  const now = deps.now ?? Date.now;
  try { return readResult(await ports.call(serverId, "hand.call", params)); }
  catch (error) {
    if (!isTransportError(error)) return { error: messageOf(error) };
    // A request that never left (offline from the start) did not run; anything else may have.
    if (deps.server()?.online === false && messageOf(error) === "Host is offline") return "offline";
  }
  let abortedAt: number | undefined = signal.aborted ? now() : undefined;
  const deadline = now() + graceMs;
  for (;;) {
    if (signal.aborted && abortedAt === undefined) abortedAt = now();
    if (abortedAt !== undefined && now() - abortedAt > graceMs) return "unknown";
    if (deps.server()?.online !== true) {
      const wait = Math.max(0, deadline - now());
      if (wait === 0 || !(await deps.waitOnline(serverId, wait))) return "unknown";
    }
    try {
      const response = await ports.call(serverId, "hand.result", { sessionId: params.sessionId, callId: params.callId }) as HandResultResponse;
      if (response?.found === true) return readResult(response.result);
      return "unknown";
    } catch (error) {
      if (!isTransportError(error)) return "unknown";
      // The server is connected but `hand.result` timed out: the call is still running, ask again. A drop goes back to waiting.
    }
  }
}

function readResult(value: unknown): HandCallResult {
  const result = value as HandCallResult | undefined;
  if (!result || typeof result.status !== "string" || !Array.isArray(result.modelOutput)) throw Object.assign(new Error("The server returned an unreadable result."), { kind: "INVALID_RESPONSE" });
  return result;
}

function outputBlock(block: HandModelOutputBlock, serverName: string): ToolModelOutputBlock {
  if (block.type === "text") return { type: "text", text: block.text };
  if (block.type === "json") return { type: "json", value: block.value as RuntimeJsonValue };
  // The artifact stays on the server; this machine cannot open it by id.
  const { artifact } = block;
  return { type: "text", text: `[${block.label ?? "artifact"}: ${artifact.mediaType}, ${artifact.size} bytes, stored on server ${serverName}]` };
}

export function toBody(result: HandCallResult, serverId: string, serverName: string, tool: string): ToolBodyResult {
  const origin = { label: "origin", value: originOf({ serverId, serverName }, tool) as unknown as RuntimeJsonValue };
  const detail = [...result.detail.filter(block => block.label !== "origin").map(block => ({ label: block.label, value: block.value as RuntimeJsonValue })), origin];
  const modelOutput = result.modelOutput.map(block => outputBlock(block, serverName));
  const summary = result.summary;
  if (result.status === "completed") return { status: "completed", modelOutput, summary, detail };
  const code = result.failure?.code ?? (result.status === "denied" ? "POLICY_DENIED" : result.status === "aborted" ? "ABORTED" : result.status === "outcome-unknown" ? "OUTCOME_UNKNOWN" : "REMOTE_ERROR");
  const message = result.failure?.message ?? (summary || `The call ${result.status} on ${serverName}.`);
  return { status: "failed", modelOutput: modelOutput.length > 0 ? modelOutput : [{ type: "text", text: message }], summary: summary || message, detail, failure: { code, message, retryable: result.failure?.retryable ?? result.status === "aborted", ...(result.failure?.fieldPath === undefined ? {} : { fieldPath: result.failure.fieldPath }) } };
}
