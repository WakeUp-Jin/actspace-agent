import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homePath, SpaceServiceError, type AgentRecord } from "@actspace/shared";
import type { PublishedInstance } from "@actspace/shared/host-protocol";

export const PEER_PREFIX = "agt_peer_";
export function peerAgentId(hostId: string, agentId: string) {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(hostId) || !/^agt_[A-Za-z0-9_-]{1,120}$/.test(agentId) || agentId.startsWith(PEER_PREFIX))
    throw new SpaceServiceError("INVALID_ARGUMENT", "Invalid instance address");
  return PEER_PREFIX + createHash("sha256").update(JSON.stringify([hostId, agentId])).digest("hex");
}

type Display = Pick<PublishedInstance, "agentId" | "name" | "avatar">;
export function imported(hostId: string, item: Display, live?: PublishedInstance): AgentRecord {
  const id = peerAgentId(hostId, item.agentId);
  if (typeof item.name !== "string" || !item.name.trim() || !Number.isSafeInteger(item.avatar) || item.avatar < 0)
    throw new SpaceServiceError("INVALID_ARGUMENT", "Invalid published Agent");
  return Object.freeze({
    schemaVersion: 1, id, origin: "server", scope: "global", name: item.name, avatar: item.avatar,
    description: live?.description ?? "", model: live?.model ? Object.freeze({ ...live.model }) : null,
    ...(live ? { runnable: live.runnable } : {}), createdAt: new Date(0).toISOString(),
    server: Object.freeze({ hostId, agentId: item.agentId, online: !!live }),
  });
}
export async function saveDisplay(root: string, hostId: string, items: readonly Display[]) {
  const dir = homePath(root, "peerRoster");
  await mkdir(dir, { recursive: true });
  const target = join(dir, hostId + ".json");
  const temp = target + "." + randomUUID();
  await writeFile(temp, JSON.stringify(items.map(({ agentId, name, avatar }) => ({ agentId, name, avatar }))), { mode: 0o600 });
  await rename(temp, target);
}
export async function loadDisplay(root: string, report?: (error: unknown) => void) {
  const dir = homePath(root, "peerRoster");
  const agents: AgentRecord[] = [];
  const files = await readdir(dir).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return []; throw e; });
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    try {
      const rows: Display[] = JSON.parse(await readFile(join(dir, file), "utf8"));
      agents.push(...rows.map(row => imported(file.slice(0, -5), row)));
    } catch (error) { report?.(error); }
  }
  return agents;
}
