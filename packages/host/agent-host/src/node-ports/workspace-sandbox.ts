import * as nodePath from "node:path";
import { canonicalPath, createNodeSandboxHostPort, sandboxTemplate } from "@actspace/sandbox";
import { isLexicallyInside } from "@actspace/shared";

export interface WorkspaceSandboxConflict {
  readonly workspaceId: string;
  readonly workspacePath: string;
  /** The sandbox's unreadable paths that the workspace contains or sits inside. */
  readonly deniedPaths: readonly string[];
}

const contains = (root: string, candidate: string): boolean => isLexicallyInside(nodePath, root, candidate, { includeRoot: true });

/**
 * Workspaces the sandbox cannot make writable: the tool sandbox policy refuses a writable path that contains or sits inside
 * a path it keeps unreadable (credential directories, shell history, the Host's secrets file under the home directory). Linux
 * cannot carve a hole out of a writable directory, so a workspace such as the whole home directory would fail every command.
 * The unreadable list is the sandbox template's own; this only applies the same overlap rule.
 */
export async function findWorkspaceSandboxConflicts(config: { readonly dataRoot: string; readonly workspaces: readonly { readonly id: string; readonly path: string }[] }): Promise<readonly WorkspaceSandboxConflict[]> {
  const port = createNodeSandboxHostPort({ dataRoot: config.dataRoot });
  const template = sandboxTemplate("tool", port);
  if (template === undefined) return [];
  const denied = await Promise.all(template.denyRead.map(canonicalPath));
  const conflicts: WorkspaceSandboxConflict[] = [];
  for (const workspace of config.workspaces) {
    const root = await canonicalPath(workspace.path);
    const overlapping = denied.filter(path => contains(root, path) || contains(path, root));
    if (overlapping.length > 0) conflicts.push({ workspaceId: workspace.id, workspacePath: workspace.path, deniedPaths: [...new Set(overlapping)].sort() });
  }
  return conflicts;
}

/** Fails startup with a message that names the workspace, the paths it overlaps and what to change. */
export async function assertWorkspacesUsableInSandbox(config: { readonly dataRoot: string; readonly workspaces: readonly { readonly id: string; readonly path: string }[] }, options: { readonly configPath?: string } = {}): Promise<void> {
  const conflicts = await findWorkspaceSandboxConflicts(config);
  if (conflicts.length === 0) return;
  const where = options.configPath === undefined ? "`workspaces` in the configuration" : `\`workspaces\` in ${options.configPath}`;
  const lines = conflicts.map(conflict => {
    const shown = conflict.deniedPaths.slice(0, 3).join(", ");
    const more = conflict.deniedPaths.length > 3 ? ` and ${conflict.deniedPaths.length - 3} more` : "";
    return `- Workspace "${conflict.workspaceId}" (${conflict.workspacePath}) overlaps the sandbox's unreadable paths: ${shown}${more}.`;
  });
  throw new Error(`${lines.join("\n")}\nCommands in a workspace run in a sandbox that cannot make a directory writable while it contains or sits inside a path that must stay unreadable, so every command would fail. Change ${where} to a dedicated directory that holds none of them (for example ~/workspace), then start again.`);
}
