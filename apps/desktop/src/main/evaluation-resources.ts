import { accessSync, constants, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/**
 * The Harbor install only uses the uv this app ships with: a packaged app takes `evaluation/bin/uv` inside its
 * resources; development builds take `ACTSPACE_UV_PATH` or the copy `pnpm evaluation:fetch-uv` put under the repo.
 * Undefined means Harbor cannot be installed here. PATH is never searched: a uv from some other install has an
 * unknown version and could have been replaced, and the pinned dependency lock was only checked against this one.
 */
export function resolveDesktopUvPath(input: { readonly packaged: boolean; readonly resourcesPath: string; readonly repoRoot: string; readonly env: NodeJS.ProcessEnv }): string | undefined {
  const name = process.platform === "win32" ? "uv.exe" : "uv";
  const candidates = input.packaged
    ? [join(input.resourcesPath, "app", "evaluation", "bin", name)]
    : [input.env.ACTSPACE_UV_PATH, join(input.repoRoot, "dist", "evaluation", "uv", `${process.platform}-${process.arch}`, name)];
  return candidates.find((candidate): candidate is string => candidate !== undefined && isAbsolute(candidate) && isExecutableFile(candidate));
}

function isExecutableFile(path: string): boolean {
  try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; }
}
