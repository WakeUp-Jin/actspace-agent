import { lstatSync } from "node:fs";
import { lstat, opendir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { canonicalScratchRoot, sessionScriptDirectory } from "@actspace/sandbox/node-ports";
import type { ProcessHostGrant } from "@actspace/tool-runtime";

const WEEK = 7 * 24 * 60 * 60 * 1000;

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
  // Only a missing entry in the persisted catalog indicates deletion. An unavailable
  // catalog or a Session absent from the live Harness says nothing about its lifetime.
  const catalog = await lstat(sessions).catch(() => undefined);
  for await (const entry of await opendir(scripts)) {
    if (!entry.isDirectory() || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(entry.name)) continue;
    const path = join(scripts, entry.name);
    try {
      const deleted = catalog?.isDirectory() && await lstat(join(sessions, entry.name))
        .then(() => false, (error: NodeJS.ErrnoException) => error.code === "ENOENT");
      if (!deleted && !await idle(path, now - WEEK)) continue;
      if (await realpath(path) !== path || !(await lstat(path)).isDirectory()) continue;
      await rm(path, { recursive: true, force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[shell] scratch cleanup failed", error);
    }
  }
}

/** Forks inherit the path already present in the parent prompt. Only the binding is process-local. */
export function createShellScratch(tmpRoot: string, sessions?: string) {
  const root = canonicalScratchRoot(tmpRoot);
  // Only the private home tmp is swept. A caller-owned temp base can be an OS alias (macOS /tmp).
  if (sessions && !lstatSync(tmpRoot).isDirectory()) throw new Error("Invalid scratch root");
  const owners = new Map<string, string>();
  const owner = (id: string) => owners.get(id) ?? id;
  const value: NonNullable<ProcessHostGrant["scratch"]> = {
    root,
    directory: sessionId => sessionScriptDirectory(root, owner(sessionId)),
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
    owners.clear();
    await pending;
  } };
}
