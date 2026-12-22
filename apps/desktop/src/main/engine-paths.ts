import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { desktopPath, type AgentEngine } from "@actspace/shared";
import type { EnginePathSelection } from "@actspace/shared/desktop-bridge";
import { checkEngineCommand, inspectEnginePath } from "@actspace/engine-driver";

/** Each engine has its own file. Even resetting to automatic must invalidate cached misses. */
async function save(root: string, engine: AgentEngine, command?: string) {
  const revision = randomUUID();
  const dir = desktopPath(root, "enginePaths");
  await mkdir(dir, { recursive: true });
  const file = desktopPath(root, "enginePaths", engine + ".json");
  const temp = file + "." + revision + ".tmp";
  try {
    await writeFile(temp, JSON.stringify({ revision, command }), { mode: 0o600, flag: "wx" });
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

export function enginePaths(root: string, pick: (engine: AgentEngine) => Promise<string | undefined>) {
  const get = (engine: AgentEngine) => inspectEnginePath(engine, root);
  return {
    get,
    async select(engine: AgentEngine): Promise<EnginePathSelection> {
      const command = await pick(engine);
      if (!command) return { canceled: true };
      const status = await checkEngineCommand(engine, command);
      if (!status.available) return { error: status.reason ?? "无法运行所选文件。" };
      await save(root, engine, command);
      return { state: { custom: true, path: command } };
    },
    async reset(engine: AgentEngine) {
      await save(root, engine);
      return get(engine);
    },
  };
}
