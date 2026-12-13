import { SessionError } from "./errors.js";
import { snapshotSessionJson, validateSessionJson } from "./event-envelope.js";

export const SESSION_FORMAT = "actspace-session" as const;
export const SESSION_FORMAT_VERSION = 1 as const;
export const SESSION_BACKEND = "raw-jsonl" as const;
export const SESSION_BACKEND_SCHEMA_VERSION = 1 as const;

export type SessionPluginProvenance = {
  readonly id: string;
  readonly version: string;
};

/** How a Session was derived: a user fork, a subagent delegation, or a side chat opened from the right panel. */
export type SessionLineageOrigin = "fork" | "delegation" | "side-chat";

export type SessionLineageV1 = {
  readonly parentSessionId: string;
  readonly parentBoundarySeq: number;
  readonly origin: SessionLineageOrigin;
  readonly delegationDepth: number;
  readonly parentCallId?: string;
  readonly seedDigest?: string;
  /** A forked subagent copied the parent's events `[0..inheritedThroughSeq]`; only with `origin: "delegation"`. */
  readonly inheritedThroughSeq?: number;
};

export type SessionCreatedWithV1 = {
  readonly profileId: string;
  readonly presetId?: string;
  readonly agentFormId?: "actspace.main";
  readonly agentFormVersion?: number;
  readonly agentCompositionDigest?: string;
  readonly agentMembers?: readonly { readonly id: string; readonly version: number }[];
  readonly initialAgentMode?: "chat" | "plan" | "agent";
  readonly runtimeContractVersion: string;
  readonly manifestDigest: string;
  readonly plugins: readonly SessionPluginProvenance[];
  readonly codecSetDigest: string;
};

export type SessionHeaderV1 = {
  readonly recordKind: "header";
  readonly format: typeof SESSION_FORMAT;
  readonly formatVersion: typeof SESSION_FORMAT_VERSION;
  readonly backend: typeof SESSION_BACKEND;
  readonly backendSchemaVersion: typeof SESSION_BACKEND_SCHEMA_VERSION;
  readonly sessionId: string;
  /** Increments with the atomic replacement of this Session's history. */
  readonly historyGeneration: number;
  readonly createdAt: string;
  readonly cwd?: string;
  readonly worktree?: import("@actspace/shared").SessionWorktreeContext;
  readonly lineage: SessionLineageV1 | null;
  /** Present only on a Harness engineer run's own Session (see `HarnessEngineerSessionMarker`); absent on every older log. */
  readonly harnessEngineer?: import("@actspace/shared").HarnessEngineerSessionMarker;
  readonly space?: import("@actspace/shared").SessionSpaceRef;
  readonly createdWith: SessionCreatedWithV1;
};

export type CreateSessionHeaderInput = Omit<
  SessionHeaderV1,
  | "recordKind"
  | "format"
  | "formatVersion"
  | "backend"
  | "backendSchemaVersion"
  | "historyGeneration"
>;

export function createSessionHeader(input: CreateSessionHeaderInput): SessionHeaderV1 {
  const header: SessionHeaderV1 = {
    recordKind: "header",
    format: SESSION_FORMAT,
    formatVersion: SESSION_FORMAT_VERSION,
    backend: SESSION_BACKEND,
    backendSchemaVersion: SESSION_BACKEND_SCHEMA_VERSION,
    ...input,
    historyGeneration: 0,
  };
  validateSessionHeader(header);
  return snapshotSessionJson(header);
}

export function rewoundSessionHeader(header: SessionHeaderV1): SessionHeaderV1 {
  const next = { ...header, historyGeneration: header.historyGeneration + 1 };
  validateSessionHeader(next);
  return snapshotSessionJson(next);
}

export function validateSessionHeader(value: unknown, expectedSessionId?: string): asserts value is SessionHeaderV1 {
  if (!isRecord(value)) throw invalidHeader("Header must be a JSON object.");
  if (value.recordKind !== "header") throw invalidHeader("Header must be the first header record.");
  if (value.format !== SESSION_FORMAT || value.formatVersion !== SESSION_FORMAT_VERSION) {
    throw invalidHeader("Unsupported Session format.");
  }
  if (value.backend !== SESSION_BACKEND || value.backendSchemaVersion !== SESSION_BACKEND_SCHEMA_VERSION) {
    throw invalidHeader("Unsupported Session backend schema.");
  }
  requireString(value.sessionId, "sessionId");
  if (typeof value.historyGeneration !== "number" || !Number.isSafeInteger(value.historyGeneration) || value.historyGeneration < 0) {
    throw invalidHeader("historyGeneration must be a non-negative safe integer.");
  }
  if (expectedSessionId !== undefined && value.sessionId !== expectedSessionId) {
    throw invalidHeader("Header sessionId does not match the Session directory.");
  }
  requireTimestamp(value.createdAt, "createdAt");
  if (value.cwd !== undefined) requireString(value.cwd, "cwd");
  if (value.worktree !== undefined) {
    if (!isRecord(value.worktree) || value.worktree.kind !== "worktree") throw invalidHeader("Invalid worktree binding.");
    for (const key of ["sourceWorkspaceRoot", "workspaceRoot", "baseBranch", "branch", "baseCommit"]) requireString(value.worktree[key], `worktree.${key}`);
    requireTimestamp(value.worktree.createdAt, "worktree.createdAt");
    if (value.worktree.workspaceRoot !== value.cwd) throw invalidHeader("Worktree must match Session cwd.");
  }
  if (value.lineage !== null) validateLineage(value.lineage);
  if (value.harnessEngineer !== undefined) validateHarnessEngineerMarker(value.harnessEngineer);
  if (value.space !== undefined) validateSpace(value.space);
  if (!isRecord(value.createdWith)) throw invalidHeader("createdWith must be an object.");
  requireString(value.createdWith.profileId, "createdWith.profileId");
  if (value.createdWith.presetId !== undefined) requireString(value.createdWith.presetId, "createdWith.presetId");
  if (value.createdWith.agentFormId !== undefined && value.createdWith.agentFormId !== "actspace.main") throw invalidHeader("Unsupported agent form.");
  if (value.createdWith.agentFormVersion !== undefined && value.createdWith.agentFormVersion !== 1) throw invalidHeader("Unsupported agent form version.");
  if (value.createdWith.agentCompositionDigest !== undefined) requireString(value.createdWith.agentCompositionDigest, "createdWith.agentCompositionDigest");
  if (value.createdWith.agentMembers !== undefined) {
    if (!Array.isArray(value.createdWith.agentMembers)) throw invalidHeader("createdWith.agentMembers must be an array.");
    const memberIds = new Set<string>();
    for (const member of value.createdWith.agentMembers) {
      if (!isRecord(member)) throw invalidHeader("Agent member must be an object.");
      requireString(member.id, "createdWith.agentMembers[].id");
      if (!Number.isSafeInteger(member.version) || (member.version as number) < 1) throw invalidHeader("Agent member version must be positive.");
      if (memberIds.has(member.id)) throw invalidHeader(`Duplicate Agent member ${member.id}.`);
      memberIds.add(member.id);
    }
  }
  if (value.createdWith.initialAgentMode !== undefined && !["chat", "plan", "agent"].includes(String(value.createdWith.initialAgentMode))) throw invalidHeader("Unsupported initial Agent mode.");
  requireString(value.createdWith.runtimeContractVersion, "createdWith.runtimeContractVersion");
  requireString(value.createdWith.manifestDigest, "createdWith.manifestDigest");
  requireString(value.createdWith.codecSetDigest, "createdWith.codecSetDigest");
  if (!Array.isArray(value.createdWith.plugins)) throw invalidHeader("createdWith.plugins must be an array.");
  const pluginIds = new Set<string>();
  for (const plugin of value.createdWith.plugins) {
    if (!isRecord(plugin)) throw invalidHeader("Plugin provenance must be an object.");
    requireString(plugin.id, "createdWith.plugins[].id");
    requireString(plugin.version, "createdWith.plugins[].version");
    if (pluginIds.has(plugin.id)) throw invalidHeader(`Duplicate plugin provenance ${plugin.id}.`);
    pluginIds.add(plugin.id);
  }
  validateSessionJson(value);
}

function validateLineage(value: unknown): asserts value is SessionLineageV1 {
  if (!isRecord(value)) throw invalidHeader("lineage must be null or an object.");
  requireString(value.parentSessionId, "lineage.parentSessionId");
  if (!Number.isSafeInteger(value.parentBoundarySeq) || (value.parentBoundarySeq as number) < -1) {
    throw invalidHeader("lineage.parentBoundarySeq must be an integer >= -1.");
  }
  if (value.origin !== "fork" && value.origin !== "delegation" && value.origin !== "side-chat") {
    throw invalidHeader("lineage.origin must be fork, delegation or side-chat.");
  }
  if (!Number.isSafeInteger(value.delegationDepth) || (value.delegationDepth as number) < 0) {
    throw invalidHeader("lineage.delegationDepth must be a non-negative integer.");
  }
  if (value.parentCallId !== undefined) requireString(value.parentCallId, "lineage.parentCallId");
  if (value.seedDigest !== undefined) requireString(value.seedDigest, "lineage.seedDigest");
  if (value.inheritedThroughSeq !== undefined) {
    if (value.origin !== "delegation") throw invalidHeader("lineage.inheritedThroughSeq is only allowed for delegation.");
    if (!Number.isSafeInteger(value.inheritedThroughSeq) || (value.inheritedThroughSeq as number) < 0) throw invalidHeader("lineage.inheritedThroughSeq must be a non-negative integer.");
  }
}

function validateSpace(value: unknown): void {
  if (!isRecord(value)) throw invalidHeader("space must be an object.");
  requireString(value.spaceId, "space.spaceId");
  if (value.role !== "coordinator" && value.role !== "worker") throw invalidHeader("space.role must be coordinator or worker.");
  if (value.binding !== undefined) {
    const binding = value.binding;
    if (value.role !== "worker" || !isRecord(binding) || binding.spaceId !== value.spaceId)
      throw invalidHeader("space.binding must identify this worker's Space.");
    const fields = ["pairingId", "ownerHostId", "spaceId", "memberId", "hostId", "agentId"];
    for (const key of fields) requireString(binding[key], "space.binding." + key);
    if (Object.keys(binding).length !== fields.length) throw invalidHeader("Unexpected space.binding field.");
  }
  for (const key of Object.keys(value)) if (key !== "spaceId" && key !== "role" && key !== "binding") throw invalidHeader(`space.${key} is not allowed.`);
}

function validateHarnessEngineerMarker(value: unknown): void {
  if (!isRecord(value)) throw invalidHeader("harnessEngineer must be an object.");
  requireString(value.runId, "harnessEngineer.runId");
  for (const key of Object.keys(value)) if (key !== "runId") throw invalidHeader(`harnessEngineer.${key} is not allowed.`);
}

function requireString(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || value.length === 0) throw invalidHeader(`${field} must be a non-empty string.`);
}

function requireTimestamp(value: unknown, field: string): asserts value is string {
  requireString(value, field);
  if (!Number.isFinite(Date.parse(value))) throw invalidHeader(`${field} must be an RFC3339 timestamp.`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function invalidHeader(message: string): SessionError {
  return new SessionError("INVALID_HEADER", message);
}
