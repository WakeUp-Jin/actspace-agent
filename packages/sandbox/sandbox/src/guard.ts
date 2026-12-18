import { chmod, lstat, mkdir, readFile, readdir, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { canonicalPath } from "./policy.js";
import type { SandboxGuardResult } from "./types.js";

type Node = { kind: "file"; bytes: Buffer; mode: number } | { kind: "link"; target: string } | { kind: "directory"; mode: number; children: Map<string, Node> };
type Snapshot = { path: string; node: Node | undefined };
const active = new Map<string, { snapshot: Snapshot; users: number }>();
let pending: Promise<void> = Promise.resolve();

// Only filesystem checks serialize. Long-running/background commands remain concurrent;
// overlapping commands share the earliest baseline so one cannot snapshot another's dirty hooks.
async function exclusive<T>(work: () => Promise<T>): Promise<T> {
  const previous = pending;
  let release!: () => void;
  pending = new Promise<void>(resolve => { release = resolve; });
  await previous;
  try { return await work(); } finally { release(); }
}
function releaseSnapshot(snapshot: Snapshot): void {
  const lease = active.get(snapshot.path);
  if (lease && --lease.users === 0) active.delete(snapshot.path);
}

/** Work is proportional to guarded files and their bytes, never Session history. Symlinks are not traversed. */
export function snapshotGuardedPaths(roots: readonly string[], paths: readonly string[]): Promise<readonly Snapshot[]> {
  return exclusive(() => snapshotPaths(roots, paths));
}
async function snapshotPaths(roots: readonly string[], paths: readonly string[]): Promise<readonly Snapshot[]> {
  const targets = new Set<string>();
  for (const root of roots) {
    const marker = join(root, ".git");
    const stat = await optionalStat(marker);
    let gitdir = marker;
    if (stat?.isFile()) {
      const pointer = /^gitdir:\s*(.+)\s*$/m.exec(await readFile(marker, "utf8"));
      if (!pointer) throw new Error(`Invalid gitdir pointer: ${marker}`);
      gitdir = resolve(root, pointer[1].trim());
      targets.add(marker);
    }
    const directories = [gitdir];
    const common = join(gitdir, "commondir");
    if (await optionalStat(common)) {
      directories.push(resolve(gitdir, (await readFile(common, "utf8")).trim()));
      targets.add(join(await canonicalPath(dirname(common)), "commondir"));
    }
    for (const directory of directories) {
      for (const path of paths) {
        const target = join(directory, relative(".git", path));
        // Resolve ancestors once, but retain the last component so replaced links can be removed safely.
        targets.add(join(await canonicalPath(dirname(target)), basename(target)));
      }
    }
  }
  const snapshots: Snapshot[] = [];
  try {
    for (const path of targets) {
      let lease = active.get(path);
      if (!lease) { lease = { snapshot: { path, node: await capture(path) }, users: 0 }; active.set(path, lease); }
      lease.users += 1;
      snapshots.push(lease.snapshot);
    }
  } catch (error) { for (const snapshot of snapshots) releaseSnapshot(snapshot); throw error; }
  return snapshots;
}

export function restoreGuardedPaths(snapshots: readonly Snapshot[]): Promise<SandboxGuardResult> {
  return exclusive(async () => {
    try { return await restorePaths(snapshots); }
    finally { for (const snapshot of snapshots) releaseSnapshot(snapshot); }
  });
}
async function restorePaths(snapshots: readonly Snapshot[]): Promise<SandboxGuardResult> {
  const restored: string[] = [];
  const failed: { path: string; reason: string }[] = [];
  for (const snapshot of snapshots) {
    try {
      if (await canonicalPath(dirname(snapshot.path)) !== dirname(snapshot.path)) throw new Error("Guard parent was redirected");
      const current = await capture(snapshot.path);
      const changed = differences(snapshot.path, snapshot.node, current);
      if (!changed.length) continue;
      await restore(snapshot.path, snapshot.node);
      if (differences(snapshot.path, snapshot.node, await capture(snapshot.path)).length) throw new Error("Restored content differs from snapshot");
      restored.push(...changed);
    } catch (error) {
      failed.push({ path: snapshot.path, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { restored, failed };
}

async function optionalStat(path: string) {
  try { return await lstat(path); }
  // ENOTDIR: an ancestor became a file, as when `git worktree add` fills an empty directory with a `.git` pointer file. Nothing exists at the path.
  catch (error) { if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return undefined; throw error; }
}
async function capture(path: string): Promise<Node | undefined> {
  const stat = await optionalStat(path);
  if (!stat) return undefined;
  if (stat.isSymbolicLink()) return { kind: "link", target: await readlink(path) };
  if (stat.isFile()) return { kind: "file", bytes: await readFile(path), mode: stat.mode & 0o7777 };
  if (!stat.isDirectory()) throw new Error(`Unsupported guarded file: ${path}`);
  const children = new Map<string, Node>();
  for (const name of (await readdir(path)).sort()) {
    const node = await capture(join(path, name));
    if (node) children.set(name, node);
  }
  return { kind: "directory", mode: stat.mode & 0o7777, children };
}
function differences(path: string, before: Node | undefined, after: Node | undefined): string[] {
  if (!before && !after) return [];
  if (before?.kind === "directory" && after?.kind === "directory") {
    return [
      ...before.mode === after.mode ? [] : [path],
      ...[...new Set([...before.children.keys(), ...after.children.keys()])].flatMap(name => differences(join(path, name), before.children.get(name), after.children.get(name))),
    ];
  }
  if (before?.kind === "file" && after?.kind === "file" && before.mode === after.mode && before.bytes.equals(after.bytes)) return [];
  if (before?.kind === "link" && after?.kind === "link" && before.target === after.target) return [];
  return [path];
}
async function restore(path: string, node: Node | undefined): Promise<void> {
  // Never write through a command-supplied leaf symlink.
  await rm(path, { recursive: true, force: true });
  if (!node) return;
  await mkdir(dirname(path), { recursive: true });
  if (node.kind === "link") { await symlink(node.target, path); return; }
  if (node.kind === "file") await writeFile(path, node.bytes, { flag: "wx", mode: node.mode });
  else {
    await mkdir(path);
    for (const [name, child] of node.children) await restore(join(path, name), child);
  }
  await chmod(path, node.mode);
}
