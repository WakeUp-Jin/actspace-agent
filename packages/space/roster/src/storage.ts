import { PEER_PREFIX } from "./peer-roster.js";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { homePath, isThinkingLevel, SpaceServiceError, type AgentEngineModel, type AgentRecord, type AgentScope } from "@actspace/shared";

export function assertAgentId(id: string): void {
  if (!/^agt_[A-Za-z0-9_-]{1,120}$/.test(id)) throw new SpaceServiceError("INVALID_ARGUMENT", `Agent id is not path-safe: ${id}`);
}

export function validScope(scope: unknown): scope is AgentScope {
  if (scope === "global") return true;
  if (!scope || typeof scope !== "object" || Array.isArray(scope)) return false;
  const entries = Object.entries(scope);
  return entries.length === 1 && ["space", "session"].includes(entries[0][0]) && typeof entries[0][1] === "string" && entries[0][1].trim().length > 0;
}

export function validateRecord(value: AgentRecord): void {
  assertAgentId(value.id);
  if (value.schemaVersion !== 1 || typeof value.name !== "string" || !value.name.trim()
    || typeof value.description !== "string" || !Number.isSafeInteger(value.avatar) || value.avatar < 0
    || !validScope(value.scope) || !["user", "coordinator", "evolved", "migrated", "builtin", "server"].includes(value.origin)
    || !validDate(value.createdAt) || (value.promotedAt !== undefined && !validDate(value.promotedAt))) {
    throw new SpaceServiceError("INVALID_ARGUMENT", `Invalid Agent record: ${value.id}`);
  }
  const model = value.model;
  if (model !== null && (!model || typeof model.model !== "string" || !/^[^:]+:.+$/.test(model.model)
    || (model.thinking !== null && !isThinkingLevel(model.thinking))
    || (model.connectionId !== undefined && (typeof model.connectionId !== "string" || !model.connectionId.trim())))) {
    throw new SpaceServiceError("INVALID_ARGUMENT", `Invalid model for Agent ${value.id}`);
  }
  validateEngineFields(value);
  validateServerFields(value);
}

function validateServerFields(value: AgentRecord): void {
  if (value.server || value.origin === "server" || value.id.startsWith(PEER_PREFIX))
    throw new SpaceServiceError("INVALID_ARGUMENT", "Imported Agents cannot own local configuration.");
}

function validateEngineFields(value: AgentRecord): void {
  if (value.engine !== undefined && value.engine !== "claude-code" && value.engine !== "codex") {
    throw new SpaceServiceError("INVALID_ARGUMENT", `Invalid engine for Agent ${value.id}`);
  }
  if (value.engineModel !== undefined) normalizeEngineModel(value.engineModel);
}

export function normalizeEngineModel(value: AgentEngineModel): AgentEngineModel {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || (value.model !== undefined && typeof value.model !== "string")
    || (value.effort !== undefined && typeof value.effort !== "string")) {
    throw new SpaceServiceError("INVALID_ARGUMENT", "Engine model and effort must be strings or omitted.");
  }
  return Object.freeze({ ...(value.model ? { model: value.model } : {}), ...(value.effort ? { effort: value.effort } : {}) });
}

function validDate(value: unknown): value is string { return typeof value === "string" && Number.isFinite(Date.parse(value)); }

/** Copies caller-owned input once at the persistence boundary; readers share the frozen record. */
export function immutableRecord(record: AgentRecord): AgentRecord {
  validateRecord(record);
  return Object.freeze({ ...record, scope: typeof record.scope === "object" ? Object.freeze({ ...record.scope }) : record.scope,
    model: record.model === null ? null : Object.freeze({ ...record.model }),
    ...(record.engineModel !== undefined ? { engineModel: normalizeEngineModel(record.engineModel) } : {}),
    ...(record.server !== undefined ? { server: Object.freeze({ hostId: record.server.hostId }) } : {}) });
}

export async function loadAgents(dataRoot: string, onInvalidEngine?: (error: unknown) => void): Promise<readonly AgentRecord[]> {
  const entries = await readdir(homePath(dataRoot, "agents"), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const records: AgentRecord[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith("agt_")) continue;
    assertAgentId(entry.name);
    const path = homePath(dataRoot, "agents", entry.name, "agent.json");
    const text = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return null; throw error; });
    if (text === null) continue; // An interrupted first write may leave only a temporary file.
    try {
      const record = JSON.parse(text) as AgentRecord;
      if (!record || record.id !== entry.name) throw new Error("Directory and record id differ.");
      if (record.origin === "server" || record.server || record.id.startsWith(PEER_PREFIX)) {
        onInvalidEngine?.(new Error("Remote identity in local roster")); continue;
      }
      // New engine fields are recoverable; retain the existing startup failure for other corrupt records.
      validateRecord({ ...record, engine: undefined, engineModel: undefined });
      // A broken server record (bad `server`, id that does not match its host) is skipped with a log line: the roster must still start.
      try { validateEngineFields(record); validateServerFields(record); }
      catch (error) { onInvalidEngine?.(new SpaceServiceError("INVALID_ARGUMENT", `Skipping Agent record ${path}`, { cause: error })); continue; }
      records.push(immutableRecord(record));
    } catch (cause) { throw new SpaceServiceError("INVALID_ARGUMENT", `Cannot load Agent record ${path}`, { cause }); }
  }
  return records;
}

/** Same temporary-file/rename protocol as approved-state; failed writes never replace the old file. */
export async function writeAgent(dataRoot: string, record: AgentRecord): Promise<void> {
  const path = homePath(dataRoot, "agents", record.id, "agent.json");
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
