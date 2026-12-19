import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, renameSync, rmdirSync } from "node:fs";
import { lstat, mkdir, opendir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { canonicalScratchRoot, sessionScriptDirectory } from "@actspace/sandbox/node-ports";
import type { ProcessHostGrant } from "@actspace/tool-runtime";

const WEEK = 7 * 24 * 60 * 60 * 1000;

// Multiple runtimes in one process can share a home. Each guard lives only for its Host lifetime.
const guards = new Map<string, Set<(id: string) => boolean>>();
const inUse = (root: string, id: string) => {
  for (const active of guards.get(root) ?? []) if (active(id)) return true;
  return false;
};

// Outside the writable scripts tree. A CLI session can have a log directory without a journal.
const marker = (root: string, id: string) => join(root, ".script-persisted-" + id);

async function statIfPresent(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
}

// A write to an existing file does not change its parent's mtime. Descend only into old
// directories, on the maintenance timer, never on the request path.
async function idle(path: string, cutoff: number): Promise<boolean> {
  const info = await lstat(path);
  if (info.mtimeMs > cutoff) return false;
  if (!info.isDirectory()) return true;
  for await (const child of await opendir(path)) {
    if (!await idle(join(path, child.name), cutoff)) return false;
  }
  return true;
}

export async function sweepShellScratch(root: string, sessions: string, now = Date.now()) {
  const scripts = join(root, "scripts");
  const info = await lstat(scripts).catch(() => undefined);
  if (!info?.isDirectory() || await realpath(scripts) !== scripts) return;
  const catalog = await statIfPresent(sessions);
  if (catalog && !catalog.isDirectory()) return;
  for await (const entry of await opendir(scripts)) {
    if (!entry.isDirectory() || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(entry.name)) continue;
    const id = entry.name;
    const path = join(scripts, id);
    const persisted = marker(root, id);
    try {
      if (inUse(root, id)) continue;
      let deleted = false;
      if (catalog) {
        const session = join(sessions, id);
        const directory = await statIfPresent(session);
        if (!directory) deleted = !!(await statIfPresent(persisted))?.isDirectory();
        else if (directory.isDirectory()) {
          const journal = await statIfPresent(join(session, "journal.jsonl"));
          if (journal?.isFile()) {
            if (!await statIfPresent(persisted)) await mkdir(persisted, { mode: 0o700 });
            if (journal.mtimeMs > now - WEEK) continue;
          }
        }
      }
      if (!deleted && !await idle(path, now - WEEK)) continue;
      if (await realpath(path) !== path || !(await lstat(path)).isDirectory()) continue;
      // Recheck after async traversal and detach synchronously so a reopen cannot race recursive rm.
      const detached = join(root, ".script-trash-" + randomUUID());
      if (inUse(root, id)) continue;
      renameSync(path, detached);
      try {
        if (lstatSync(persisted, { throwIfNoEntry: false })?.isDirectory()) rmdirSync(persisted);
      } finally {
        await rm(detached, { recursive: true, force: true });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[shell] scratch cleanup failed", error);
    }
  }
}

/** Forks inherit the path already present in the parent prompt. Only the binding is process-local. */
export function createShellScratch(tmpRoot: string, sessions?: string, isActive?: (id: string) => boolean) {
  const root = canonicalScratchRoot(tmpRoot);
  // Only the private home tmp is swept. A caller-owned temp base can be an OS alias (macOS /tmp).
  if (sessions && !lstatSync(tmpRoot).isDirectory()) throw new Error("Invalid scratch root");
  const owners = new Map<string, string>();
  const owner = (id: string) => owners.get(id) ?? id;
  const active = (id: string) => {
    if (isActive?.(id)) return true;
    for (const parent of owners.values()) if (parent === id) return true;
    return false;
  };
  const group = guards.get(root) ?? new Set<(id: string) => boolean>();
  group.add(active);
  guards.set(root, group);
  const value: NonNullable<ProcessHostGrant["scratch"]> = {
    root,
    directory(sessionId) {
      const id = owner(sessionId);
      const path = sessionScriptDirectory(root, id);
      // Constant work on first use, even if deletion precedes the first hourly sweep.
      if (sessions && !lstatSync(marker(root, id), { throwIfNoEntry: false })
        && lstatSync(sessions, { throwIfNoEntry: false })?.isDirectory()
        && lstatSync(join(sessions, id), { throwIfNoEntry: false })?.isDirectory()
        && lstatSync(join(sessions, id, "journal.jsonl"), { throwIfNoEntry: false })?.isFile()) {
        mkdirSync(marker(root, id), { recursive: true, mode: 0o700 });
      }
      return path;
    },
    share(sessionId, ownerSessionId) {
      owners.set(sessionId, owner(ownerSessionId));
      return () => { owners.delete(sessionId); };
    },
  };
  let pending: Promise<void> | undefined;
  const sweep = () => {
    if (sessions && !pending) pending = sweepShellScratch(root, sessions)
      .catch(error => console.warn("[shell] scratch sweep failed", error))
      .finally(() => { pending = undefined; });
  };
  sweep();
  const timer = sessions ? setInterval(sweep, 60 * 60 * 1000).unref() : undefined;
  return { value: Object.freeze(value), dispose: async () => {
    clearInterval(timer);
    await pending;
    group.delete(active);
    if (!group.size) guards.delete(root);
    owners.clear();
  } };
}
