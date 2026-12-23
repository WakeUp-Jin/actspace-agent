import { watch } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { ACTSPACE_DESKTOP_DATA_ENV, desktopPath } from "@actspace/shared";
import type { EngineId } from "./types.js";

export type EnginePreference = { revision: string; command?: string; error?: string };

/** Only Desktop opts its local Host in. Never discover settings in a workspace or a remote Host. */
export async function readEnginePreference(engine: EngineId, root = process.env[ACTSPACE_DESKTOP_DATA_ENV]): Promise<EnginePreference> {
  if (!root || !isAbsolute(root)) return { revision: "" };
  try {
    const value = JSON.parse(await readFile(desktopPath(root, "enginePaths", engine + ".json"), "utf8"));
    if (typeof value?.revision === "string" && (value.command === undefined || typeof value.command === "string")) {
      return { revision: value.revision, command: value.command };
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { revision: "" };
  }
  return { revision: "", error: "无法读取指定路径，请重新选择或恢复自动查找。" };
}

/** Optional plugins register their tools only when the executable exists. Watch just this desktop's choices. */
export async function watchEnginePath(engine: EngineId, changed: () => void): Promise<() => void> {
  const root = process.env[ACTSPACE_DESKTOP_DATA_ENV];
  if (!root || !isAbsolute(root)) return () => {};
  const dir = desktopPath(root, "enginePaths");
  try {
    await mkdir(dir, { recursive: true });
    const watcher = watch(dir, { persistent: false }, (_event, file) => {
      if (!file || file === engine + ".json") changed();
    });
    watcher.on("error", () => watcher.close());
    return () => watcher.close();
  } catch {
    // A read-only desktop profile must still be able to use the installed CLI.
    return () => {};
  }
}
