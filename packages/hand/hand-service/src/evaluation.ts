import { createHash, randomUUID } from "node:crypto";
import {
  HAND_EVALUATION_TTL_MS, type HandCallParams, type HandEvaluateParams, type HandEvaluateResult,
} from "@actspace/shared/host-protocol";
import { canonicalJson, handCommandPreview, redactToolText, redactToolValue, type NormalizedToolDefinition, type ToolAdmission } from "@actspace/tool-runtime";
import { handIntentPreview, type ApprovalRequest, type ApprovalResourceSummary, type GrantSelector, type PermissionMode } from "@actspace/shared/runtime-v2";

export type Ceiling = (() => PermissionMode) & { readonly localHostId?: string; readonly remoteHostId?: string };
type Issued = Exclude<HandEvaluateResult, { decision: "deny" }>;
export type Ticket = Pick<Issued, "evaluationId" | "digest" | "decision" | "expiresAt"> & { readonly suggestionIds: readonly string[] };

export function ticket(value: Issued): Ticket {
  const { evaluationId, digest, decision, expiresAt } = value;
  return { evaluationId, digest, decision, expiresAt, suggestionIds: value.decision === "ask" ? value.grantSuggestions.map(item => item.suggestionId) : [] };
}

export function deny(code: string, message: string): HandEvaluateResult {
  return { decision: "deny", code: redactToolText(code), message: redactToolText(message) };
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

function displayResource(resource: ApprovalResourceSummary): ApprovalResourceSummary {
  if (resource.kind === "file") return { ...resource, path: redactToolText(resource.path) };
  const { script } = resource;
  return {
    ...resource, cwd: redactToolText(resource.cwd),
    ...(script ? { script: {
      language: script.language,
      ...(script.source !== undefined ? { source: redactToolText(script.source) } : {}),
      ...(script.path !== undefined ? { path: redactToolText(script.path) } : {}),
    } } : {}),
  };
}

function visibleScope(selector: GrantSelector): boolean {
  const visible = (value: string) => redactToolText(value) === value;
  switch (selector.kind) {
    case "exact": return visible(selector.canonicalPath);
    case "subtree": return visible(selector.canonicalRoot);
    case "command_prefix": return visible(selector.cwdRoot) && selector.prefix.every(visible);
  }
}

type ApprovalFields = Pick<ApprovalRequest, "reasons" | "resources" | "grantSuggestions">;

/** Use the same display fields on the wire and in the lender's journal, without changing execution input. */
export function handApprovalFields({ reasons, resources, grantSuggestions }: ApprovalFields): ApprovalFields & Pick<ApprovalRequest, "supportedLifetimes"> {
  // The broker resolves grants by position. Never rewrite a scope or shift a grant to another index.
  const grants = grantSuggestions.every(grant => visibleScope(grant.selector)) ? grantSuggestions : [];
  return {
    reasons: reasons.map(({ code, message, risk }) => ({ code: redactToolText(code), message: redactToolText(message), risk })),
    resources: resources.map(displayResource),
    supportedLifetimes: grants.length ? ["once", "session"] : ["once"],
    grantSuggestions: grants.map(grant => ({ ...grant, label: redactToolText(grant.label) })),
  };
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
  if (action.decision === "allow") {
    if (toolName !== "bash" && toolName !== "pwsh") return { ...evaluation, decision: "allow" };
    const { intent: _, ...rest } = args;
    return { ...evaluation, arguments: rest, decision: "allow" };
  }
  const fields = handApprovalFields({ reasons: action.reasons, resources: summaries, grantSuggestions: suggestions });
  return {
    ...evaluation, decision: "ask", noSandbox: !context.sandbox,
    // Only an ask exposes a bounded preview to the caller's human or model reviewer.
    ...(toolName === "bash" || toolName === "pwsh" ? { arguments: {
      ...args,
      ...(typeof action.args.command === "string" ? { command: handCommandPreview(action.args.command) } : {}),
      ...(typeof action.args.intent === "string" ? { intent: handIntentPreview(action.args.intent) } : {}),
    } } : {}),
    ...fields,
    // Runtime IDs are per request. Wire IDs survive a renewal only for the same ordered set and digest.
    grantSuggestions: fields.grantSuggestions.map((grant, index) => ({ ...grant, suggestionId: `${digest}-${index}` })),
  };
}

function isArgumentsObject(value: unknown): value is HandEvaluateParams["arguments"] {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
