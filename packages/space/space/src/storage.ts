import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { homePath, serverAgentAddress, SpaceServiceError, type SpaceRecord } from "@actspace/shared";
import { validBinding } from "@actspace/shared/host-protocol";

export type StoredSpace = SpaceRecord;
export function assertSpaceId(id: string): void {
  if (!/^spc_[A-Za-z0-9_-]{1,120}$/.test(id))
    throw new SpaceServiceError("INVALID_ARGUMENT", `Invalid Space id: ${id}`);
}
/**
 * Validates a workDir that arrives as input (create / update). Stored records are not checked here, so a legacy relative
 * workDir still loads; the UI shows a warning for it and the user re-picks a folder.
 */
export function assertWorkDirInput(workDir: string | null | undefined): void {
  if (workDir === undefined || workDir === null) return;
  if (!workDir.trim() || !(isAbsolute(workDir) || /^[A-Za-z]:[\\/]/.test(workDir)))
    throw new SpaceServiceError("INVALID_ARGUMENT", `Space workDir must be an absolute path: ${workDir}`);
}
export function freezeSpace(input: StoredSpace): StoredSpace {
  assertSpaceId(input.id);
  if (
    input.schemaVersion !== 1 ||
    !input.name?.trim() ||
    typeof input.instructions !== "string" ||
    !Number.isSafeInteger(input.avatar) ||
    input.avatar < 0 ||
    !["active", "archived"].includes(input.state) ||
    !input.coordinator?.sessionId ||
    !Array.isArray(input.members) ||
    input.members.some(m => {
      if (m.location !== "server") return !m.sessionId || !!m.binding || !!m.address;
      const target = serverAgentAddress(m.agentId);
      return m.sessionId !== "" || !validBinding(m.binding) || m.binding.spaceId !== input.id ||
        !target || m.binding.hostId !== target.hostId || m.binding.agentId !== target.agentId ||
        m.address?.hostId !== target.hostId || m.address.agentId !== target.agentId ||
        (m.serverMode !== "hand" && m.serverMode !== "agent");
    }) ||
    new Set(input.members.map((m) => m.agentId)).size !== input.members.length ||
    !Number.isFinite(Date.parse(input.createdAt)) ||
    (input.workDir !== undefined && !input.workDir.trim())
  ) {
    throw new SpaceServiceError("INVALID_ARGUMENT", "Invalid Space record.");
  }
  return Object.freeze({
    ...input,
    coordinator: Object.freeze({
      ...input.coordinator,
      model: input.coordinator.model ? Object.freeze({ ...input.coordinator.model }) : null,
    }),
    members: Object.freeze(input.members.map((m) => Object.freeze(m.binding
      ? { ...m, binding: Object.freeze({ ...m.binding }), address: Object.freeze({ ...m.address! }) }
      : { ...m }))),
    keepSuggested: Object.freeze([...(input.keepSuggested ?? [])]),
    keepDismissed: Object.freeze([...(input.keepDismissed ?? [])]),
    ...(input.removedMembers ? { removedMembers: Object.freeze(input.removedMembers.map((r) => Object.freeze({ ...r }))) } : {}),
  });
}
export async function writeSpace(dataRoot: string, record: StoredSpace): Promise<void> {
  const path = homePath(dataRoot, "spaces", record.id, "space.json");
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
/**
 * Per Space: the last finished Run of each session that the user has already looked at (`viewed.json`). "Has a result" is derived
 * from it (the latest Run ended normally and is not the viewed one), so it survives a restart and replaying a journal cannot
 * resurrect old results. A separate file, because changing it must not rewrite `space.json` or bump the Space context version.
 */
export async function loadViewed(dataRoot: string, spaceId: string, file: "viewed.json" | "results.json" = "viewed.json"): Promise<Map<string, string>> {
  const text = await readFile(homePath(dataRoot, "spaces", spaceId, file), "utf8").catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return null;
    throw e;
  });
  const viewed = new Map<string, string>();
  if (text === null) return viewed;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // A torn or hand-edited file only loses "already viewed" marks; it must never keep the Space from loading.
    return viewed;
  }
  const runs = (parsed as { runs?: unknown } | null)?.runs;
  if (runs && typeof runs === "object")
    for (const [sessionId, runId] of Object.entries(runs)) if (typeof runId === "string") viewed.set(sessionId, runId);
  return viewed;
}
export async function writeViewed(dataRoot: string, spaceId: string, viewed: ReadonlyMap<string, string>, file: "viewed.json" | "results.json" = "viewed.json"): Promise<void> {
  const path = homePath(dataRoot, "spaces", spaceId, file);
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify({ schemaVersion: 1, runs: Object.fromEntries(viewed) }, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
export async function loadSpaces(dataRoot: string): Promise<readonly StoredSpace[]> {
  const entries = await readdir(homePath(dataRoot, "spaces"), { withFileTypes: true }).catch(
    (e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return [];
      throw e;
    },
  );
  const records: StoredSpace[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith("spc_")) continue;
    assertSpaceId(entry.name);
    const text = await readFile(homePath(dataRoot, "spaces", entry.name, "space.json"), "utf8").catch(
      (e: NodeJS.ErrnoException) => {
        if (e.code === "ENOENT") return null;
        throw e;
      },
    );
    if (text === null) continue;
    const record = JSON.parse(text) as StoredSpace;
    if (record.id !== entry.name)
      throw new SpaceServiceError("INVALID_ARGUMENT", `Space directory differs from record: ${entry.name}`);
    records.push(freezeSpace(record));
  }
  return records;
}
