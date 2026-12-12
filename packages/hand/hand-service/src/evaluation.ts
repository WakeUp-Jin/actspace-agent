import { createHash, randomUUID } from "node:crypto";
import {
  HAND_EVALUATION_TTL_MS, type HandCallParams, type HandEvaluateParams, type HandEvaluateResult,
} from "@actspace/shared/host-protocol";
import { canonicalJson, redactToolText, redactToolValue, sliceWholeChars, type NormalizedToolDefinition, type ToolAdmission } from "@actspace/tool-runtime";
import type { PermissionMode } from "@actspace/shared/runtime-v2";

export type Ceiling = (() => PermissionMode) & { readonly localHostId?: string; readonly remoteHostId?: string };
type Issued = Exclude<HandEvaluateResult, { decision: "deny" }>;
export type Ticket = Pick<Issued, "evaluationId" | "digest" | "decision" | "expiresAt"> & { readonly suggestionIds: readonly string[] };

export function ticket(value: Issued): Ticket {
  const { evaluationId, digest, decision, expiresAt } = value;
  return { evaluationId, digest, decision, expiresAt, suggestionIds: value.decision === "ask" ? value.grantSuggestions.map(item => item.suggestionId) : [] };
}

export function deny(code: string, message: string): HandEvaluateResult {
  return { decision: "deny", code, message };
}

export function validateDecision(params: HandCallParams, issued?: Ticket): HandEvaluateResult | undefined {
  const { decision, sessionGrant } = params;
  if (!issued || issued.evaluationId !== params.evaluationId || issued.digest !== decision.digest) {
    return deny("HAND_STALE", "No matching evaluation for this call.");
  }
  if ((decision.kind === "unneeded") !== (issued.decision === "allow") ||
      (decision.kind === "auto" && params.permissionMode !== "auto-review") ||
      (sessionGrant && (decision.kind !== "manual" || !issued.suggestionIds.includes(sessionGrant.suggestionId)))) {
    return deny("HAND_DECISION", "Decision does not match the evaluation.");
  }
  if (decision.kind !== "unneeded") {
    const { askedAt, decidedAt } = decision;
    if (!Number.isSafeInteger(askedAt) || !Number.isSafeInteger(decidedAt) || decidedAt < askedAt || decidedAt - askedAt >= HAND_EVALUATION_TTL_MS) {
      return deny("APPROVAL_TIMEOUT", "The approval was not received within three hours.");
    }
  }
  return undefined;
}

function commandPreview(command: string): string {
  const text = redactToolText(command);
  const marker = "…[truncated]";
  if (text.length <= 4096) return text;
  return sliceWholeChars(text, 4096 - marker.length) + marker;
}

/** Hash only this admission. Registration identity covers in-place replacement even with an unchanged schema. */
export function evaluateAction(
  params: HandEvaluateParams, action: ToolAdmission, definition: NormalizedToolDefinition,
  context: {
    readonly registrationId: string; readonly deviceId: string; readonly workspaceRoot: string;
    readonly policy?: import("@actspace/shared/runtime-v2").GrantAudience;
    readonly localHostId?: string; readonly remoteHostId?: string; readonly sandbox: boolean;
    readonly ceiling: PermissionMode; readonly grants: readonly string[]; readonly capabilities: readonly string[];
  },
): Issued {
  const { suggestions, summaries, ...facts } = action;
  const { sessionId, callId, permissionMode, toolName } = params;
  const digest = createHash("sha256").update(canonicalJson({
    ...context, sessionId, callId, permissionMode, toolName, facts,
    definition: definition.definitionDigest, version: definition.definitionVersion, pluginId: definition.pluginId,
    suggestions: suggestions.map(({ suggestionId: _, ...grant }) => grant),
  })).digest("hex");
  const args = redactToolValue(action.args, definition.sensitiveArgumentPaths);
  if (!isArgumentsObject(args)) throw new Error("Invalid redacted tool arguments.");
  const evaluation = {
    evaluationId: randomUUID(), digest, workspaceRoot: context.workspaceRoot,
    arguments: args, expiresAt: Date.now() + HAND_EVALUATION_TTL_MS,
  };
  if (action.decision === "allow") return { ...evaluation, decision: "allow" };
  return {
    ...evaluation, decision: "ask", noSandbox: !context.sandbox,
    // Only an ask exposes a bounded preview to the caller's human or model reviewer.
    ...(toolName === "bash" && typeof action.args.command === "string"
      ? { arguments: { ...args, command: commandPreview(action.args.command) } } : {}),
    reasons: action.reasons.map(({ code, message, risk }) => ({ code, message, risk })),
    resources: summaries, supportedLifetimes: suggestions.length ? ["once", "session"] : ["once"],
    // Runtime IDs are per request. Wire IDs survive a renewal only for the same ordered set and digest.
    grantSuggestions: suggestions.map((grant, index) => ({ ...grant, suggestionId: `${digest}-${index}` })),
  };
}

function isArgumentsObject(value: unknown): value is HandEvaluateParams["arguments"] {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
