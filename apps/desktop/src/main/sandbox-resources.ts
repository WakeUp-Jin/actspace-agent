import { join } from "node:path";
// 只取 node-ports 这一个入口：包的主入口带着沙箱插件，会把插件框架加载进主进程的启动。
import { findBundledNono, repoNonoPath } from "@actspace/sandbox/node-ports";

/**
 * A packaged app only trusts the nono it ships with; development builds take `ACTSPACE_NONO_PATH` or the copy
 * `pnpm sandbox:fetch-nono` put under the repo. Undefined means no nono backend, never a lookup on PATH.
 */
export function resolveDesktopNonoPath(input: { readonly packaged: boolean; readonly resourcesPath: string; readonly repoRoot: string; readonly env: NodeJS.ProcessEnv }): string | undefined {
  return findBundledNono(input.packaged
    ? [join(input.resourcesPath, "app", "sandbox-components", "bin", "nono")]
    : [input.env.ACTSPACE_NONO_PATH, repoNonoPath(input.repoRoot)]);
}
