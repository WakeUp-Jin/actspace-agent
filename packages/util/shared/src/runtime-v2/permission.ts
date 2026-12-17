import { evaluationOutcomeProblem, evaluationReplayProblem, truncateEvaluationReplay, type EvaluationOutcome, type EvaluationReplay } from "../harness-evaluation";
import type { EvolutionChangeKind } from "../harness-evolution";
import type { ScriptCommand } from "./script-command";
import type { HandOrigin } from "../host-protocol/hand";

export type PermissionMode = "default" | "full-access" | "auto-review";
export type FileScope = "workspace" | "all";
export type GrantLifetime = "once" | "session";

export type GrantAction = "file.read" | "file.write" | "process.execute";
export type GrantAccess = "read" | "write" | "execute";

export type FileGrantSelector =
  | { readonly kind: "exact"; readonly canonicalPath: string }
  | { readonly kind: "subtree"; readonly canonicalRoot: string };

export type CommandPrefixGrantSelector = {
  readonly kind: "command_prefix";
  readonly prefix: readonly string[];
  readonly cwdRoot: string;
};
export type GrantSelector = FileGrantSelector | CommandPrefixGrantSelector;

/** Shared structural validation; command policy remains owned by shell-tools. */
export function isCommandPrefixSelector(value: unknown): value is CommandPrefixGrantSelector {
  if (!value || typeof value !== "object") return false;
  const selector = value as Partial<CommandPrefixGrantSelector>;
  return selector.kind === "command_prefix"
    && Array.isArray(selector.prefix) && selector.prefix.length >= 1 && selector.prefix.length <= 2
    && selector.prefix.every(token => typeof token === "string" && /^[A-Za-z0-9._@+-]{1,64}$/.test(token))
    && typeof selector.cwdRoot === "string" && /^(?:\/|[A-Za-z]:[\\/])/.test(selector.cwdRoot)
    && !/[*?\[\]{}]/.test(selector.cwdRoot);
}

export type GrantAudience = {
  readonly pluginId: string;
  readonly permissionDomain: string;
  readonly policyVersion: number;
};

export type SessionGrant = {
  readonly schemaVersion: 1;
  readonly grantId: string;
  readonly sessionId: string;
  readonly agentId: string;
  readonly audience: GrantAudience;
  readonly action: GrantAction;
  readonly access: GrantAccess;
  readonly selector: GrantSelector;
  readonly sourceRequestId: string;
  readonly sourceCallId: string;
  readonly sourceToolName: string;
  readonly issuedAt: string;
  readonly expiresAt?: string;
};

export type ApprovalReason = {
  readonly code: string;
  readonly message: string;
  readonly risk: "low" | "medium" | "high";
};

export type ApprovalResourceSummary =
  | {
      readonly kind: "file";
      readonly access: "read" | "write" | "delete";
      readonly path: string;
      readonly targetKind: "file" | "directory" | "missing";
    }
  | {
      readonly kind: "process";
      readonly access: "execute";
      readonly commandDigest: string;
      readonly cwd: string;
      readonly dynamic: boolean;
      /** Set by Bash: approving runs the command outside the sandbox. */
      readonly noSandbox?: boolean;
      /** Set by Bash: the command runs a script (inline body or file); the card shows it as code. */
      readonly script?: ScriptCommand;
    };

export type GrantSuggestion = {
  readonly suggestionId: string;
  readonly lifetime: "session";
  readonly action: GrantAction;
  readonly access: GrantAccess;
  readonly selector: GrantSelector;
  readonly audience: GrantAudience;
  readonly label: string;
};

export type ApprovalRequest = {
  readonly schemaVersion: 1;
  readonly requestId: string;
  readonly callId: string;
  readonly sessionId: string;
  readonly agentRunId: string;
  readonly agentId: string;
  /** The Agent (roster id, `agt_…`) that owns the Session; absent for a base (`main`) Session, so base requests are unchanged. */
  readonly ownerAgentId?: string;
  readonly pluginId: string;
  readonly toolName: string;
  readonly definitionDigest: string;
  readonly normalizedArgsDigest: string;
  readonly reasons: readonly ApprovalReason[];
  readonly resources: readonly ApprovalResourceSummary[];
  readonly grantSuggestions: readonly GrantSuggestion[];
  readonly supportedLifetimes: readonly GrantLifetime[];
  readonly requestedAt: string;
  readonly expiresAt: string;
  /** Present on a plugin edit submit: what the user reviews before the code runs in the app process. */
  readonly review?: PluginEditReview;
  /** Set when the call runs on a connected server (a 「手」): the card shows the original tool and the server name. */
  readonly origin?: HandOrigin;
  /** Digest of the lender's complete action, independent of the evaluation ticket lifetime. */
  readonly handDigest?: string;
  /** Lender-redacted Bash preview for pending remote_hand approvals only. Never journal this field. */
  readonly handCommand?: string;
  /** Same pending-only scope as handCommand. Redacted by the lender, at most 512 UTF-16 units. */
  readonly handIntent?: string;
};

export type PluginEditReviewFile = {
  readonly path: string;
  readonly status: "added" | "modified" | "deleted";
  /** What the diff compares against: the approved commit, or the builtin source the file was copied from. */
  readonly baseline: "approved" | "builtin";
  /** Unified diff text. */
  readonly diff: string;
  readonly truncated: boolean;
};

/** The structured part of a plugin edit review: what the approval card's one line is built from (design V1-03 §2.4). */
export type PluginEditReviewChanges = {
  readonly tools: { readonly added: readonly string[]; readonly changed: readonly string[]; readonly removed: readonly string[] };
  readonly builtins: { readonly replaced: readonly string[]; readonly disabled: readonly string[] };
  readonly context?: readonly PluginEditReviewContextChange[];
};

export type PluginEditReviewContextChange = {
  readonly entryId: string;
  readonly mode: "append" | "replace" | "skill-add" | "skill-replace" | "delete";
  readonly defaultText: string;
  readonly finalText: string;
  /** Unified diff between defaultText and finalText, usable by UnifiedDiffLines. */
  readonly diff: string;
  readonly residentDelta: number;
  readonly truncated?: boolean;
};

/** 被动修改的一条依据：一句话，可以带一个会话 id（页面上点它打开那个会话）。 */
export type PluginEditEvidence = { readonly text: string; readonly sessionId?: string };

export type PluginEditReview = {
  readonly kind: "plugin-edit";
  readonly edit: string;
  /** Which Agent's harness the edit changes (V1-02 §6). Absent: the base. `isNew`: the edit grows a new Agent out of a base Session; `name` is then a proposal. */
  readonly agent?: { readonly id: string; readonly name?: string; readonly isNew?: boolean };
  readonly purpose: string;
  /** The changes, one line each. */
  readonly summary: readonly string[];
  /** Added later: reviews from older sessions or Hosts have no `changes`, and the card falls back to `summary`. */
  readonly changes?: PluginEditReviewChanges;
  readonly effective: "next-step" | "idle" | "restart";
  readonly hostCapabilities: readonly string[];
  readonly kernelPlugins: readonly string[];
  readonly hostPlugins: readonly string[];
  readonly files: readonly PluginEditReviewFile[];
  /** 被动修改（Harness 工程师提出）才有以下三项，`plugin_edit_submit` 时必填；主动修改没有。老的审阅内容也没有。 */
  /** 列表上标题（`purpose`）下面那一句原因。 */
  readonly reason?: string;
  readonly evidence?: readonly PluginEditEvidence[];
  /** 评估结果，或未评估、评估不到的原因（V2-02 §7、§8）；评估结束后由 Host 补进去，不由 Agent 填。 */
  readonly evaluation?: EvaluationOutcome;
  readonly kinds?: readonly EvolutionChangeKind[];
  /** Requested session ids survive the review/evaluation handoff. */
  readonly replaySessions?: readonly string[];
  readonly replay?: EvaluationReplay;
};

/** A file diff longer than `fileLines` is cut; a review larger than `requestBytes` (UTF-8 JSON) is cut from the largest file down. */
export const PLUGIN_EDIT_REVIEW_LIMITS = { fileLines: 2000, requestBytes: 400 * 1024, titleChars: 40, reasonChars: 300, evidenceItems: 20, evidenceChars: 400 } as const;

/** Applies `PLUGIN_EDIT_REVIEW_LIMITS`, marking every cut file `truncated`. A passive edit's reason and evidence are cut to their limits too (no marker), so the result always passes `pluginEditReviewProblem`. */
export function truncatePluginEditReview(input: PluginEditReview): PluginEditReview {
  const review = truncatePassiveFields(input);
  const files = review.files.map((file) => {
    const lines = file.diff.split("\n");
    return lines.length > PLUGIN_EDIT_REVIEW_LIMITS.fileLines ? { ...file, diff: lines.slice(0, PLUGIN_EDIT_REVIEW_LIMITS.fileLines).join("\n"), truncated: true } : { ...file };
  });
  const context = review.changes?.context?.map(item => ({ ...item }));
  const result = () => ({ ...review, files, ...(context === undefined ? {} : { changes: { ...review.changes!, context } }) });
  const size = () => utf8Length(JSON.stringify(result()));
  while (size() > PLUGIN_EDIT_REVIEW_LIMITS.requestBytes) {
    let largest = -1;
    files.forEach((file, index) => { if (file.diff.length > 0 && (largest < 0 || file.diff.length > files[largest]!.diff.length)) largest = index; });
    let contextIndex = -1;
    let contextField: "defaultText" | "finalText" | "diff" = "diff";
    let contextLength = largest < 0 ? 0 : files[largest]!.diff.length;
    context?.forEach((item, index) => {
      for (const key of ["defaultText", "finalText", "diff"] as const) if (item[key].length > contextLength) {
        contextIndex = index; contextField = key; contextLength = item[key].length;
      }
    });
    if (contextIndex >= 0) {
      const item = context![contextIndex]!;
      context![contextIndex] = { ...item, [contextField]: item[contextField].slice(0, Math.floor(item[contextField].length / 2)), truncated: true };
      continue;
    }
    if (largest < 0) break;
    const file = files[largest]!;
    const lines = file.diff.split("\n");
    files[largest] = { ...file, diff: lines.length > 1 ? lines.slice(0, Math.floor(lines.length / 2)).join("\n") : "", truncated: true };
  }
  return result();
}

function truncatePassiveFields(review: PluginEditReview): PluginEditReview {
  const { reasonChars, evidenceItems, evidenceChars } = PLUGIN_EDIT_REVIEW_LIMITS;
  const cut = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit - 1)}…` : text);
  const next: { -readonly [K in keyof PluginEditReview]: PluginEditReview[K] } = { ...review };
  if (review.reason !== undefined) next.reason = cut(review.reason, reasonChars);
  if (review.evidence !== undefined) next.evidence = review.evidence.slice(0, evidenceItems).map((item) => ({ ...item, text: cut(item.text, evidenceChars) }));
  if (review.replaySessions !== undefined) next.replaySessions = review.replaySessions.slice(0, 3);
  if (review.replay !== undefined) next.replay = truncateEvaluationReplay(review.replay);
  if (review.evaluation?.replay !== undefined) next.evaluation = { ...review.evaluation, replay: truncateEvaluationReplay(review.evaluation.replay) };
  if (review.changes?.context !== undefined) next.changes = { ...review.changes, context: review.changes.context.map(item => {
    const diff = item.diff.split("\n").slice(0, PLUGIN_EDIT_REVIEW_LIMITS.fileLines).join("\n");
    return { ...item, diff, ...(diff === item.diff ? {} : { truncated: true }) };
  }) };
  return next;
}

/** Returns why `value` is not a valid `PluginEditReview` within the limits, or `undefined` when it is. */
export function pluginEditReviewProblem(value: unknown): string | undefined {
  if (!isPlainRecord(value)) return "review must be an object";
  if (value.kind !== "plugin-edit") return "review.kind must be plugin-edit";
  for (const field of ["edit", "purpose"] as const) if (typeof value[field] !== "string" || value[field].length === 0) return `review.${field} must be a non-empty string`;
  if (value.effective !== "next-step" && value.effective !== "idle" && value.effective !== "restart") return "review.effective must be next-step, idle or restart";
  for (const field of ["summary", "hostCapabilities", "kernelPlugins", "hostPlugins"] as const) {
    const list = value[field];
    if (!Array.isArray(list) || list.some((item) => typeof item !== "string")) return `review.${field} must be an array of strings`;
  }
  if (value.agent !== undefined && (!isPlainRecord(value.agent) || typeof value.agent.id !== "string" || value.agent.id.length === 0 || (value.agent.name !== undefined && typeof value.agent.name !== "string") || (value.agent.isNew !== undefined && typeof value.agent.isNew !== "boolean"))) return "review.agent is invalid";
  if (value.changes !== undefined) {
    const problem = pluginEditReviewChangesProblem(value.changes);
    if (problem) return problem;
  }
  if (value.kinds !== undefined && (!Array.isArray(value.kinds) || value.kinds.some(kind => !["context", "tool-plugin", "auxiliary-plugin"].includes(kind)))) return "review.kinds is invalid";
  if (value.replaySessions !== undefined && (!Array.isArray(value.replaySessions) || value.replaySessions.length > 3 || value.replaySessions.some(id => typeof id !== "string" || id.length === 0))) return "review.replaySessions must contain at most 3 non-empty session ids";
  if (value.replay !== undefined) { const problem = evaluationReplayProblem(value.replay); if (problem) return `review.${problem}`; }
  const passive = passiveReviewProblem(value);
  if (passive) return passive;
  if (!Array.isArray(value.files)) return "review.files must be an array";
  for (const [index, file] of value.files.entries()) {
    if (!isPlainRecord(file)) return `review.files[${index}] must be an object`;
    if (typeof file.path !== "string" || file.path.length === 0) return `review.files[${index}].path must be a non-empty string`;
    if (file.status !== "added" && file.status !== "modified" && file.status !== "deleted") return `review.files[${index}].status is invalid`;
    if (file.baseline !== "approved" && file.baseline !== "builtin") return `review.files[${index}].baseline is invalid`;
    if (typeof file.diff !== "string") return `review.files[${index}].diff must be a string`;
    if (typeof file.truncated !== "boolean") return `review.files[${index}].truncated must be a boolean`;
    if (file.diff.split("\n").length > PLUGIN_EDIT_REVIEW_LIMITS.fileLines) return `review.files[${index}].diff exceeds ${PLUGIN_EDIT_REVIEW_LIMITS.fileLines} lines`;
  }
  if (utf8Length(JSON.stringify(value)) > PLUGIN_EDIT_REVIEW_LIMITS.requestBytes) return `review exceeds ${PLUGIN_EDIT_REVIEW_LIMITS.requestBytes} bytes`;
  return undefined;
}

function passiveReviewProblem(value: Record<string, unknown>): string | undefined {
  if (value.reason !== undefined && (typeof value.reason !== "string" || value.reason.length === 0 || value.reason.length > PLUGIN_EDIT_REVIEW_LIMITS.reasonChars)) {
    return `review.reason must be a non-empty string of at most ${PLUGIN_EDIT_REVIEW_LIMITS.reasonChars} characters`;
  }
  if (value.evidence !== undefined) {
    if (!Array.isArray(value.evidence) || value.evidence.length > PLUGIN_EDIT_REVIEW_LIMITS.evidenceItems) return `review.evidence must be an array of at most ${PLUGIN_EDIT_REVIEW_LIMITS.evidenceItems} items`;
    for (const [index, item] of value.evidence.entries()) {
      if (!isPlainRecord(item)) return `review.evidence[${index}] must be an object`;
      if (typeof item.text !== "string" || item.text.length === 0 || item.text.length > PLUGIN_EDIT_REVIEW_LIMITS.evidenceChars) return `review.evidence[${index}].text must be a non-empty string of at most ${PLUGIN_EDIT_REVIEW_LIMITS.evidenceChars} characters`;
      if (item.sessionId !== undefined && (typeof item.sessionId !== "string" || item.sessionId.length === 0)) return `review.evidence[${index}].sessionId must be a non-empty string`;
    }
  }
  if (value.evaluation !== undefined) return evaluationOutcomeProblem(value.evaluation);
  return undefined;
}

function pluginEditReviewChangesProblem(changes: unknown): string | undefined {
  if (!isPlainRecord(changes)) return "review.changes must be an object";
  const groups = { tools: ["added", "changed", "removed"], builtins: ["replaced", "disabled"] } as const;
  for (const [group, fields] of Object.entries(groups)) {
    const value = changes[group];
    if (!isPlainRecord(value)) return `review.changes.${group} must be an object`;
    for (const field of fields) {
      const list = value[field];
      if (!Array.isArray(list) || list.some((item) => typeof item !== "string")) return `review.changes.${group}.${field} must be an array of strings`;
    }
  }
  if (changes.context !== undefined) {
    if (!Array.isArray(changes.context)) return "review.changes.context must be an array";
    for (const [index, item] of changes.context.entries()) {
      const path = `review.changes.context[${index}]`;
      if (!isPlainRecord(item)) return `${path} must be an object`;
      if (typeof item.entryId !== "string" || item.entryId.length === 0) return `${path}.entryId must be a non-empty string`;
      if (typeof item.mode !== "string" || !["append", "replace", "skill-add", "skill-replace", "delete"].includes(item.mode)) return `${path}.mode is invalid`;
      for (const key of ["defaultText", "finalText", "diff"] as const) if (typeof item[key] !== "string") return `${path}.${key} must be a string`;
      if (!Number.isSafeInteger(item.residentDelta)) return `${path}.residentDelta must be an integer`;
      if (item.truncated !== undefined && typeof item.truncated !== "boolean") return `${path}.truncated must be a boolean`;
      if ((item.diff as string).split("\n").length > PLUGIN_EDIT_REVIEW_LIMITS.fileLines) return `${path}.diff exceeds ${PLUGIN_EDIT_REVIEW_LIMITS.fileLines} lines`;
    }
  }

  return undefined;
}

/** UTF-8 byte length without `TextEncoder`, which this package's lib does not declare. */
function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) { bytes += 4; index += 1; }
    else bytes += 3;
  }
  return bytes;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export type ApprovalDecision = {
  /** Automatic approvals have no permission/asked event to link back to. */
  readonly hand?: { readonly callId: string; readonly origin: HandOrigin; readonly digest: string; readonly mode: "auto" | "manual" };
} & (
  | { readonly requestId: string; readonly kind: "once"; readonly decidedAt: string }
  | { readonly requestId: string; readonly kind: "session"; readonly suggestionId: string; readonly decidedAt: string }
  | {
      readonly requestId: string;
      readonly kind: "deny";
      readonly code: "user-denied" | "timeout" | "aborted" | "broker-unavailable" | "invalid-decision";
      readonly decidedAt: string;
      /** What the user wrote when denying, e.g. on a plugin edit; handed back to the Agent. */
      readonly reason?: string;
    });
