import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homePath, type ResolvedModelConnection } from "@actspace/shared";
import type { VersionResults } from "./results.js";
import { assertAgentId, assertEditName, EDIT_KEY_MAX } from "@actspace/harness-repo";

export type Baseline = { schemaVersion: 2; version: string; datasets: string[]; model: Pick<ResolvedModelConnection, "model" | "provider" | "api" | "baseUrl" | "authScheme">; trials: number; results: VersionResults };
export function baselineFile(dataRoot: string, baseline: Omit<Baseline, "schemaVersion" | "results">): string {
  return join(homePath(dataRoot, "harnessEvolutionBaselines"), `${createHash("sha256").update(JSON.stringify(baseline)).digest("hex")}.json`);
}
export async function readBaseline(path: string): Promise<Baseline | undefined> {
  try { const value = JSON.parse(await readFile(path, "utf8")) as Baseline; return value.schemaVersion === 2 && value.results?.summary?.totalTrials > 0 && Object.keys(value.results.tasks).length > 0 ? value : undefined; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) return undefined; throw error; }
}
export async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, path);
}
export function editDirectory(dataRoot: string, name: string, agentId?: string): string {
  assertEditName(name, agentId === undefined ? undefined : EDIT_KEY_MAX);
  if (agentId === undefined) return homePath(dataRoot, "harnessEvolutionEval", name);
  assertAgentId(agentId);
  return homePath(dataRoot, "harnessEvolutionEval", "agents", agentId, name);
}
