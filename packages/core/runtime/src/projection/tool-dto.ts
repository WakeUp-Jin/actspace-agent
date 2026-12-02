import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type {
  RuntimeToolArgsSummary,
  RuntimeToolDetailBlock,
  RuntimeToolFailure,
  RuntimeToolModelOutputBlock,
  RuntimeToolRendererHint,
  RuntimeToolView,
} from "@actspace/shared/runtime-v2/projection";
import type { HandOrigin } from "@actspace/shared/host-protocol";
import type { SessionEventEnvelopeV1 } from "@actspace/session-journal";
import type { ToolExecutionResult } from "@actspace/tool-runtime";
import type { ToolDetailBlock, ToolModelOutputBlock } from "@actspace/tool-runtime";
import { projectUnknownArtifact } from "./artifact.js";
import { redactProjectionText, redactProjectionValue, truncate } from "./redaction.js";

export type ToolProjectionIdentity = {
  readonly sessionId: string;
  readonly agentRunId: string;
  readonly turnId: string;
  readonly stepId: string;
  readonly pluginId: string;
  readonly name: string;
  readonly callId: string;
};

export type RendererAllowlistEntry = {
  readonly id: string;
  readonly schemaVersion: number;
  readonly validate: (props: RuntimeJsonValue) => boolean;
};

export type RendererAllowlist = ReadonlyMap<string, RendererAllowlistEntry>;

export function createArgsSummary(args: RuntimeJsonValue): RuntimeToolArgsSummary {
  const fields = isRecord(args)
    ? Object.entries(args).slice(0, 32).map(([name, value]) => Object.freeze({ name, value: formatValue(value), redacted: isRedactedValue(value, name) }))
    : [];
  const text = fields.length === 0 ? "{}" : `{ ${fields.map((field) => `${field.name}: ${field.value}`).join(", ")} }`;
  return Object.freeze({ text: truncate(text, 1200), fields: Object.freeze(fields) });
}

/** Plugin id of the desktop's remote-hand proxy tools (`@actspace/tool-remote-hand`); their names are `<prefix>__<tool>`. */
const REMOTE_HAND_PLUGIN_ID = "actspace.tool-remote-hand";

/**
 * Where a call ran. A running call only has its name, so the server is its name prefix; a finished one carries the exact
 * `{ serverId, serverName, tool }` in an `origin` detail block, which wins.
 */
function originFromIdentity(identity: ToolProjectionIdentity): HandOrigin | undefined {
  if (identity.pluginId !== REMOTE_HAND_PLUGIN_ID) return undefined;
  const at = identity.name.indexOf("__");
  if (at <= 0 || at + 2 >= identity.name.length) return undefined;
  const prefix = identity.name.slice(0, at);
  return Object.freeze({ serverId: prefix, serverName: prefix, tool: identity.name.slice(at + 2) });
}

/** Failure codes of a connected server's call that mean "refused" (`tool-remote-hand` execute.ts). */
const REMOTE_DENIAL_CODES: ReadonlySet<string> = new Set(["APPROVAL_DENIED", "POLICY_DENIED"]);

function originFromDetail(detail: readonly ToolDetailBlock[]): HandOrigin | undefined {
  const block = detail.find(item => item.label === "origin");
  const value = block?.value;
  if (!isRecord(value) || typeof value.serverId !== "string" || typeof value.serverName !== "string" || typeof value.tool !== "string") return undefined;
  return Object.freeze({ serverId: value.serverId, serverName: redactProjectionText(value.serverName, 160), tool: value.tool });
}

export function createRunningToolView(identity: ToolProjectionIdentity, event: SessionEventEnvelopeV1, args: RuntimeJsonValue, renderer: RuntimeToolRendererHint | null = null): RuntimeToolView {
  const origin = originFromIdentity(identity);
  return Object.freeze({
    kind: "tool",
    schemaVersion: 1,
    ...identity,
    state: "running",
    phase: "queued",
    startedAt: event.time,
    finishedAt: null,
    durationMs: null,
    argsSummary: createArgsSummary(args),
    modelOutput: null,
    summary: "Tool call is in progress.",
    detail: Object.freeze([]),
    artifacts: Object.freeze([]),
    failure: null,
    renderer,
    ...(origin === undefined ? {} : { origin }),
  });
}

export function completeToolView(previous: RuntimeToolView, result: ToolExecutionResult, finishedAt: string, renderer: RuntimeToolRendererHint | null = previous.renderer): RuntimeToolView {
  const failure = result.status === "outcome-unknown" || result.failure !== undefined ? toFailure(result) : null;
  const reported = originFromDetail(result.detail);
  const origin = reported ?? previous.origin;
  // A refusal on a connected server ends as `failed` in the Tool Runtime (an executor cannot return `denied`); it is projected as denied, like a local one.
  const state = result.status === "outcome-unknown" ? "failed"
    : result.status === "failed" && origin !== undefined && REMOTE_DENIAL_CODES.has(result.failure?.code ?? "") ? "denied"
    : result.status;
  return Object.freeze({
    ...previous,
    ...(origin === undefined ? {} : { origin }),
    ...(result.approvalMode ? { approvalMode: result.approvalMode } : {}),
    ...(result.approvalReason ? { approvalReason: redactProjectionText(result.approvalReason, 600) } : {}),
    state,
    phase: null,
    finishedAt,
    durationMs: duration(previous.startedAt, finishedAt),
    modelOutput: Object.freeze(result.modelOutput.map(toModelOutput)),
    summary: redactProjectionText(result.summary),
    detail: Object.freeze((reported === undefined ? result.detail : result.detail.filter(block => block.label !== "origin")).map(toDetail)),
    artifacts: Object.freeze(result.artifacts.map((artifact) => projectUnknownArtifact(artifact)).filter((artifact): artifact is NonNullable<typeof artifact> => artifact !== null)),
    failure,
    renderer,
  });
}

export function projectRendererHint(value: unknown, allowlist: RendererAllowlist | undefined): RuntimeToolRendererHint | null {
  if (!isRecord(value) || typeof value.id !== "string" || !Number.isSafeInteger(value.schemaVersion) || allowlist === undefined) return null;
  const entry = allowlist.get(value.id);
  if (entry === undefined || entry.schemaVersion !== value.schemaVersion || !isRuntimeJson(value.props) || !entry.validate(value.props)) return null;
  return Object.freeze({ id: entry.id, schemaVersion: entry.schemaVersion, props: redactProjectionValue(value.props) });
}

export function projectFailure(status: "denied" | "aborted" | "failed" | "outcome-unknown", message: string, code?: string): RuntimeToolFailure {
  return Object.freeze({ code: code ?? (status === "outcome-unknown" ? "TOOL_OUTCOME_UNKNOWN" : `TOOL_${status.toUpperCase()}`), message: redactProjectionText(message), retryable: false, outcomeUnknown: status === "outcome-unknown" });
}

function toFailure(result: ToolExecutionResult): RuntimeToolFailure {
  return projectFailure(result.status === "outcome-unknown" ? "outcome-unknown" : "failed", result.failure?.message ?? "Tool outcome is unknown.", result.failure?.code);
}

function toModelOutput(block: ToolModelOutputBlock): RuntimeToolModelOutputBlock {
  if (!isRecord(block)) return Object.freeze({ type: "text", text: "[UNAVAILABLE]" });
  if (block.type === "text" && typeof block.text === "string") return Object.freeze({ type: "text", text: redactProjectionText(block.text) });
  if (block.type === "artifact" && isRecord(block.artifact) && typeof block.artifact.artifactId === "string" && typeof block.artifact.mediaType === "string") return Object.freeze({ type: "artifact-ref", artifactId: block.artifact.artifactId, mimeType: block.artifact.mediaType, alt: redactProjectionText(typeof block.label === "string" ? block.label : block.artifact.artifactId, 160) });
  const value = (block as { readonly value?: unknown }).value;
  return Object.freeze({ type: "text", text: redactProjectionText(JSON.stringify(redactProjectionValue(isRuntimeJson(value) ? value : null)) ?? "null") });
}

function toDetail(block: ToolDetailBlock): RuntimeToolDetailBlock {
  return Object.freeze({ type: "key-value", items: Object.freeze([{ label: redactProjectionText(typeof block.label === "string" ? block.label : "detail", 160), value: redactProjectionText(JSON.stringify(redactProjectionValue(isRuntimeJson(block.value) ? block.value : null)) ?? "null") }]) });
}

function formatValue(value: RuntimeJsonValue): string {
  return redactProjectionText(typeof value === "string" ? value : JSON.stringify(redactProjectionValue(value)) ?? "null", 240);
}

function isRedactedValue(value: RuntimeJsonValue, key: string): boolean {
  return /authorization|api[-_]?key|secret|password|cookie|token/i.test(key) || value === "[REDACTED]";
}

function isRecord(value: unknown): value is Readonly<Record<string, RuntimeJsonValue>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isRuntimeJson(value: unknown): value is RuntimeJsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isRuntimeJson);
  return isRecord(value) && Object.values(value).every(isRuntimeJson);
}

function duration(startedAt: string, finishedAt: string): number | null {
  const value = Date.parse(finishedAt) - Date.parse(startedAt);
  return Number.isFinite(value) && value >= 0 ? value : null;
}
