import { realpath, stat } from "node:fs/promises";
import * as path from "node:path";
import { homePath, isLexicallyInside } from "@actspace/shared";
import { HostError } from "@actspace/shared/host-protocol";

function inside(parent: string, child: string) {
  return isLexicallyInside(path, parent, child, { includeRoot: true });
}

/** Always resolve both sides again. A persisted path (including the default)
 * may have become a symlink since registration. */
export async function publicWorkspace(dataRoot: string, root: string, session = false) {
  const [data, current] = await Promise.all([realpath(dataRoot), realpath(root)]);
  if (!(await stat(current)).isDirectory()) throw new HostError("FORBIDDEN", "Workspace is not a directory");
  if (!inside(current, data)) {
    if (!inside(data, current) || inside(path.join(data, "workspace"), current)) return current;
    const worktrees = homePath(data, "worktrees");
    const parts = path.relative(worktrees, current).split(path.sep);
    if (session && inside(worktrees, current) && parts.length === 2 && /^\d{8}$/.test(parts[0]!)) return current;
  }
  throw new HostError("FORBIDDEN", "Host data is not a workspace");
}
