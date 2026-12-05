import { readFile } from "node:fs/promises";
import { homePath, type AgentOrigin, type AgentRecord } from "@actspace/shared";
import { immutableRecord, writeAgent } from "./storage.js";

/**
 * Writes a global Agent's `agent.json` without the running roster: the upgrade migration (plan D2) makes 「我的 Agent」 before the
 * Host and the roster service exist. The roster loads the file when it starts. Writing it again for an id that already has one
 * changes nothing (a migration that stopped half way repeats its steps).
 * 头像号这里写 0：名册服务启动时按创建时间给 0 号补上真正的号（这里没有名册，取不到已用的号）。
 */
export async function writeAgentRecord(dataRoot: string, input: { readonly id: string; readonly name: string; readonly description: string; readonly origin: AgentOrigin }): Promise<AgentRecord> {
  const existing = await readFile(homePath(dataRoot, "agents", input.id, "agent.json"), "utf8").then(text => JSON.parse(text) as AgentRecord, (error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return undefined; throw error; });
  if (existing !== undefined) return immutableRecord(existing);
  const record = immutableRecord({ schemaVersion: 1, id: input.id, name: input.name.trim(), description: input.description, avatar: 0, model: null, scope: "global", origin: input.origin, createdAt: new Date().toISOString() });
  await writeAgent(dataRoot, record);
  return record;
}
