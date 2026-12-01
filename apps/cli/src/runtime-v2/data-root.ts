import { homedir } from "node:os";
import { resolve } from "node:path";
import { resolveActSpaceHome } from "@actspace/shared";

/** The process's home directory: `--data-dir`, else `ACTSPACE_HOME`, else `~/.actspace`. Throws `ActSpaceLegacyPathEnvError` when a retired variable is set. */
export function resolveRuntimeDataRoot(explicit: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
  return resolveActSpaceHome({ explicit: explicit === undefined ? undefined : resolve(explicit), env, platform: process.platform === "darwin" || process.platform === "linux" || process.platform === "win32" ? process.platform : "other", homeDir: homedir() });
}
