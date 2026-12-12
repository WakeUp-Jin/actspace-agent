import { join } from "node:path";
import { findBundledPythonRuntime, repoPythonRuntimePath, type PythonRuntime } from "@actspace/python-runtime";

/**
 * A packaged app only trusts the runtime it ships with; development builds take `ACTSPACE_PYTHON_RUNTIME` or what
 * `pnpm python-runtime:prepare` put under `dist/`. Undefined means no bundled Python (the prompt then falls back
 * to the system interpreter), never a lookup on PATH.
 */
export function resolveDesktopPythonRuntime(input: { readonly packaged: boolean; readonly resourcesPath: string; readonly repoRoot: string; readonly env: NodeJS.ProcessEnv }): PythonRuntime | undefined {
  return findBundledPythonRuntime(input.packaged
    ? [join(input.resourcesPath, "app", "runtime", "python")]
    : [input.env.ACTSPACE_PYTHON_RUNTIME, repoPythonRuntimePath(input.repoRoot)]);
}
