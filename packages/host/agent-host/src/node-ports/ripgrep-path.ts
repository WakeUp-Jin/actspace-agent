import { accessSync, constants, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

/** Resolve once while granting filesystem access; never read manifests on each search. */
export function resolveNodeHostRipgrepPath(env: NodeJS.ProcessEnv = process.env, entry = process.argv[1], platform = process.platform, arch = process.arch): string | undefined {
  return env.ACTSPACE_RG_PATH || platformRipgrepPath(entry, platform, arch);
}

/** Resolve optional platform packages from the installed CLI, including a replaced npm scope. */
export function platformRipgrepPath(entry = process.argv[1], platform = process.platform, arch = process.arch): string | undefined {
  if (platform !== "linux" || !["x64", "arm64"].includes(arch) || !entry) return undefined;
  let directory = dirname(resolve(entry));
  for (;;) {
    const manifestPath = join(directory, "package.json");
    let manifest: { optionalDependencies?: Record<string, string> } | undefined;
    try { manifest = JSON.parse(readFileSync(manifestPath, "utf8")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const name = Object.keys(manifest?.optionalDependencies ?? {}).find(name => name.endsWith(`/agent-cli-linux-${arch}`));
    if (name) {
      try {
        const binary = createRequire(manifestPath).resolve(`${name}/bin/rg`);
        accessSync(binary, constants.X_OK);
        return binary;
      } catch (error) {
        if (["MODULE_NOT_FOUND", "ENOENT", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) return undefined;
        throw error;
      }
    }
    const parent = dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}
