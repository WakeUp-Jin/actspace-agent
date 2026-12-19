import { lstat, mkdir, mkdtemp, opendir, realpath, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import type { SandboxPolicy, SkippedPath } from "@actspace/sandbox/types";
import {
  Budget, checkName, checkTarget, directory, inside, inspect, key, localPath, type Original, readSnapshot, type Undo, unambiguousName, writeChecked,
} from "./workspace-files.js";

type Tree = {
  root: string;
  source?: string;
  directories: Map<string, string>;
  originals: Map<string, Original>;
  excluded: readonly string[];
  checkGit: () => Promise<void>;
  identity: string;
  skipped: SkippedPath[];
};
type Writeback = {
  changes: Change[];
  skipped: SkippedPath[];
  missing: Set<string>;
  renames: Map<string, string>;
};
type Change = { tree: Tree; name: string; bytes: Buffer; original?: Original };

function chooseRoots(policy: SandboxPolicy, temp: string) {
  const cwd = localPath(policy.cwd);
  const scratchBase = localPath(policy.scratchDir);
  const fs = policy.filesystem;
  const workspace = fs.readWrite.map(root => localPath(root)).filter(root =>
    inside(root, cwd) && !inside(root, temp) && root !== scratchBase,
  ).sort((a, b) => b.length - a.length)[0];
  if (!workspace || (scratchBase !== temp && inside(scratchBase, workspace))) throw new Error("No independent workspace root for AppContainer.");
  const session = policy.env.ACTSPACE_SCRATCH;
  const scratch = session && inside(scratchBase, session) && !inside(session, temp) && fs.readWrite.some(root => inside(root, session))
    ? localPath(session) : undefined;
  if (scratch && (inside(scratch, temp) || inside(scratch, workspace))) throw new Error("AppContainer scratch overlaps an unsafe root.");
  const excluded = [...fs.denyRead, ...fs.denyWrite];
  for (const root of [workspace, scratch]) {
    if (!root) continue;
    if (excluded.some(deny => inside(deny, root)) || (fs.read.mode === "only" && !fs.read.paths.some(allowed => inside(allowed, root)))) {
      throw new Error("AppContainer snapshot root is denied.");
    }
    for (const name of fs.guardedWithinWritable ?? []) excluded.push(join(root, name));
  }
  return { workspace, cwd, scratch, scratchBase, excluded };
}

async function assertNames(folder: string, required: string[]) {
  const pending = new Set(required);
  for await (const item of await opendir(folder)) {
    if (!pending.delete(item.name)) throw new Error("AppContainer Git placeholder changed.");
  }
  if (pending.size) throw new Error("AppContainer Git placeholder changed.");
}

// The native launcher protects only these empty placeholders. Never copy actual Git metadata.
async function placeholder(root: string) {
  const git = join(root, ".git");
  const hooks = join(git, "hooks");
  const config = join(git, "config");
  await mkdir(git);
  await mkdir(hooks);
  await writeFile(config, "", { flag: "wx" });
  const identities = [await directory(git), await directory(hooks), key(await inspect(config))];
  return async () => {
    await directory(git, identities[0]);
    await directory(hooks, identities[1]);
    await assertNames(git, ["config", "hooks"]);
    await assertNames(hooks, []);
    const file = await inspect(config);
    if (!file.isFile() || key(file) !== identities[2] || file.size) {
      throw new Error("AppContainer Git placeholder changed.");
    }
  };
}

function denied(tree: Tree, name: string) {
  if (!tree.source) return false;
  const file = join(tree.source, name);
  return tree.excluded.some(root => inside(root, file));
}

// Exclude generated trees on both passes. A typical pnpm workspace contains junctions
// and many thousands of installed files. These paths must not become writeback targets.
const generated = new Set(["node_modules", ".pnpm-store", "dist", "dist-electron", ".cache", "coverage"]);

// Snapshot and writeback both scan bounded trees. Only changed bytes are retained for
// preflight, so validation of both trees finishes before touching either original.
async function scan(tree: Tree, budget: Budget, copies: Map<string, string>, writeback?: Writeback) {
  const from = writeback ? tree.root : tree.source!;
  async function visit(parent: string, depth: number, movedParent = false) {
    const entries = new Set<string>();
    for await (const item of await opendir(join(from, parent))) {
      if (writeback && !parent && item.name === ".git") continue; // checked separately
      checkName(item.name, true);
      const folded = item.name.normalize("NFC").toLowerCase();
      if (entries.has(folded)) throw new Error("AppContainer snapshot path collision.");
      entries.add(folded);
      const name = join(parent, item.name);
      const path = join(basename(tree.root), name);
      if (generated.has(folded)) {
        writeback?.skipped.push({ path, reason: "generated" });
        continue;
      }
      if (folded === ".git" || denied(tree, name)) {
        if (writeback) throw new Error("AppContainer write to a denied path.");
        continue;
      }
      if (!item.isDirectory() && !item.isFile()) throw new Error("AppContainer refuses links and special files.");
      const file = join(from, name);
      // A package manager can hard-link project manifests into deployment folders.
      // Never read these bytes or overwrite a link. A newly staged file with that name
      // will fail checkTarget because it already exists in the original tree.
      if (!writeback && item.isFile() && (await lstat(file)).nlink !== 1) continue;
      const destination = writeback ? tree.source : tree.root;
      if (!await unambiguousName(item.name, file, destination && join(destination, name))) {
        tree.skipped.push({ path, reason: "possible short-name alias" });
        writeback?.missing.delete(path);
        continue;
      }
      budget.entry(depth);
      const info = await inspect(file);
      // Match by copy identity, never content. An independent new file can have the
      // same bytes as a deleted file. Both trees share the bounded snapshot index.
      const previous = writeback && copies.get(key(info));
      const moved = previous !== undefined && previous !== path;
      writeback?.missing.delete(path);
      if (moved) writeback?.renames.set(previous, path);
      if (info.isDirectory()) {
        if (tree.originals.has(name)) throw new Error("AppContainer file replaced by a directory.");
        if (!writeback) {
          tree.directories.set(name, key(info));
          const copy = join(tree.root, name);
          await mkdir(copy, { mode: 0o700 });
          copies.set(await directory(copy), path);
        }
        // Still validate every entry below a moved directory, but never recreate it.
        await visit(name, depth + 1, movedParent || moved);
        continue;
      }
      if (tree.directories.has(name)) throw new Error("AppContainer directory replaced by a file.");
      if (!tree.source) { budget.file(info.size); continue; }
      const { original, bytes } = await readSnapshot(file, info, budget);
      if (!writeback) {
        tree.originals.set(name, original);
        const copy = join(tree.root, name);
        await writeFile(copy, bytes, { flag: "wx", mode: 0o600 });
        copies.set(key(await inspect(copy)), path);
      } else if (!moved && !movedParent) {
        const before = tree.originals.get(name);
        if (before?.hash !== original.hash) writeback.changes.push({ tree, name, original: before, bytes });
      }
    }
  }
  await visit("", 1);
}

async function snapshot(root: string, source: string | undefined, excluded: readonly string[], budget: Budget, copies: Map<string, string>): Promise<Tree> {
  await mkdir(root, { mode: 0o700 });
  const tree: Tree = {
    root, source, excluded: source ? excluded.filter(file => inside(source, file)) : [],
    skipped: [], identity: await directory(root), originals: new Map(), directories: new Map(),
    checkGit: await placeholder(root),
  };
  if (source) {
    tree.directories.set("", await directory(source));
    await scan(tree, budget, copies);
  }
  return tree;
}

async function target(change: Change, undo?: Undo[]) {
  const { tree, name } = change;
  const root = tree.source!;
  const file = join(root, name);
  if (!inside(root, file, false)) throw new Error("AppContainer destination is outside its root.");
  // Require every existing directory to be the original one. Missing components can
  // only be new directories from the snapshot, created one at a time without recursion.
  const parents = [];
  for (let parent = dirname(file); parent !== root; parent = dirname(parent)) parents.unshift(parent);
  await directory(root, tree.directories.get(""));
  for (const parent of parents) {
    const part = relative(root, parent);
    const original = tree.directories.get(part);
    if (original) await directory(parent, original);
    else {
      await checkTarget(parent);
      if (!undo) break;
      await mkdir(parent, { mode: 0o700 });
      undo.push({ path: join(basename(tree.root), part), async restore() {
        const expected = tree.directories.get(part);
        if (!expected) throw new Error("Unverified directory.");
        await directory(parent, expected);
        await rmdir(parent); // Never remove unrelated contents.
      } });
      tree.directories.set(part, await directory(parent));
    }
  }
  return file;
}

async function synchronize(trees: Tree[], copies: Map<string, string>): Promise<SkippedPath[]> {
  const budget = new Budget();
  const writeback: Writeback = { changes: [], skipped: [], missing: new Set(copies.values()), renames: new Map() };
  const { changes, missing, renames, skipped } = writeback;
  for (const tree of trees) {
    await directory(tree.root, tree.identity);
    await tree.checkGit();
    await scan(tree, budget, copies, writeback);
    for (const item of tree.skipped) skipped.push(item);
  }
  for (const change of changes) await checkTarget(await target(change), change.original);
  // Only changed originals are retained, bounded by the initial snapshot budget.
  const undo: Undo[] = [];
  try {
    for (const change of changes) {
      const file = await target(change, undo);
      await writeChecked(file, change.bytes, change.original, restore => {
        undo.push({ path: join(basename(change.tree.root), change.name), async restore() {
          await target(change);
          await restore();
        } });
      });
    }
  } catch (error) {
    const inconsistent: string[] = [];
    for (const item of undo.reverse()) {
      try { await item.restore(); }
      catch { inconsistent.push(item.path); }
    }
    if (inconsistent.length) throw new Error(`${error}. Rollback failed, potentially inconsistent paths: ${inconsistent.join(", ")}`, { cause: error });
    throw error;
  }
  for (const [path, renamedTo] of renames) skipped.push({ path, renamedTo });
  for (const path of missing) if (!renames.has(path)) skipped.push({ path });
  return skipped;
}

/** Commit only after the backend confirms that the child and its descendants have exited. */
export async function prepareWorkspace(policy: SandboxPolicy) {
  const temp = await realpath(tmpdir());
  const roots = chooseRoots(policy, temp);
  const base = await mkdtemp(join(temp, "actspace-appcontainer-"));
  const identity = await directory(base);
  let commit: Promise<SkippedPath[]> | undefined;
  let cleanup: Promise<void> | undefined;
  function dispose() {
    return cleanup ??= (async () => {
      await commit?.catch(() => {});
      await directory(base, identity);
      await rm(base, { recursive: true, force: true, maxRetries: 3 });
    })();
  }
  try {
    const budget = new Budget();
    const copies = new Map<string, string>();
    const privateScratch = inside(roots.workspace, roots.scratchBase) ? roots.scratchBase : roots.scratch;
    const workspace = await snapshot(join(base, "workspace"), roots.workspace,
      privateScratch ? [...roots.excluded, privateScratch] : roots.excluded, budget, copies);
    const scratch = await snapshot(join(base, "scratch"), roots.scratch, roots.excluded, budget, copies);
    const cwd = join(workspace.root, relative(roots.workspace, roots.cwd));
    await directory(cwd);
    return {
      root: workspace.root, cwd, scratch: scratch.root,
      commit() {
        if (cleanup) return Promise.reject(new Error("AppContainer snapshot was disposed."));
        return commit ??= synchronize([workspace, scratch], copies);
      },
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
