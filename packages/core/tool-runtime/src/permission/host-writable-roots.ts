import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import * as nodePath from "node:path";
import { isLexicallyInside } from "@actspace/shared";
import { serviceKey } from "@actspace/cordis-adapter";

/** Harness service id of {@link HostWritableRoots}. */
export const HOST_WRITABLE_ROOTS_SERVICE_ID = "actspace.host-writable-roots";

export type HostWritableRootOptions = {
  /** Deletes inside the root pass too. For roots the Agent owns outright, such as a plugin edit worktree. */
  readonly allowDelete?: boolean;
  /** Only this Session and its subagents get the exception. Unset: every Session. */
  readonly sessionId?: string;
  /** A linked plugin worktree. Only the registering Session can run Bash here and in the common repository. */
  readonly pluginRepo?: string;
};

/**
 * Directories outside the workspace that the Host created for agents, so reads and writes inside
 * them need no scope approval: the Bash scratch directory (the Host cleans it up, so deletes still
 * ask) and plugin edit worktrees (`allowDelete`, scoped to the editing Session). `.git` paths stay
 * denied by the file classification whatever is registered here. Only Host code adds roots here.
 */
export class HostWritableRoots {
  readonly #leases = new Map<string, AbortController>();
  readonly #roots = new Map<string, HostWritableRootOptions>();
  /** Path as added → canonical key, so `remove` still finds a root whose directory is already gone. */
  readonly #keys = new Map<string, string>();
  readonly #scratchRefs = new Map<string, number>();
  /** Both shell plugins may use the same Host-owned root in one Harness. */
  acquire(root: string): () => void {
    const count = this.#scratchRefs.get(root) ?? 0;
    if (count === 0) this.add(root);
    this.#scratchRefs.set(root, count + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const remaining = (this.#scratchRefs.get(root) ?? 1) - 1;
      if (remaining) this.#scratchRefs.set(root, remaining);
      else { this.#scratchRefs.delete(root); this.remove(root); }
    };
  }
  add(root: string, options: HostWritableRootOptions = {}): void {
    // The directory may not exist until git worktree add. Pin its parent, never a link at the leaf.
    let key = canonical(root);
    if (options.pluginRepo !== undefined) {
      const repo = realpathSync(options.pluginRepo);
      key = join(realpathSync(dirname(root)), basename(root));
      if (!options.sessionId || basename(repo) !== "repo" || dirname(key) !== join(dirname(repo), "worktrees") ||
          (existsSync(key) && realpathSync(key) !== key)) throw new Error("Invalid plugin worktree registration.");
      options = { ...options, pluginRepo: repo };
    }
    const prior = this.#roots.get(key);
    if (prior?.sessionId !== options.sessionId || prior?.pluginRepo !== options.pluginRepo) {
      this.#leases.get(key)?.abort();
      this.#leases.delete(key);
    }
    if (options.pluginRepo && !this.#leases.has(key)) this.#leases.set(key, new AbortController());
    this.#keys.set(resolve(root), key);
    this.#roots.set(key, Object.freeze({ ...options }));
  }
  pluginEdits(sessionId: string): readonly { repo: string; worktree: string; revoked: AbortSignal }[] {
    const edits = [];
    for (const [worktree, options] of this.#roots) {
      if (options.pluginRepo && options.sessionId === sessionId) edits.push({ repo: options.pluginRepo, worktree, revoked: this.#leases.get(worktree)!.signal });
    }
    return edits;
  }
  has(canonicalPath: string, access: "read" | "write" | "delete" = "write", sessionId?: string): boolean {
    for (const [root, options] of this.#roots) {
      if (!isLexicallyInside(nodePath, root, canonicalPath, { includeRoot: true })) continue;
      if (access === "delete" && options.allowDelete !== true) continue;
      if (options.sessionId !== undefined && options.sessionId !== sessionId) continue;
      return true;
    }
    return false;
  }
  remove(root: string): void {
    const key = this.#keys.get(resolve(root)) ?? canonical(root);
    this.#keys.delete(resolve(root));
    this.#roots.delete(key);
    this.#leases.get(key)?.abort();
    this.#leases.delete(key);
  }
}

export const HOST_WRITABLE_ROOTS_SERVICE = serviceKey<HostWritableRoots>(HOST_WRITABLE_ROOTS_SERVICE_ID);

function canonical(path: string): string {
  try { return realpathSync(path); } catch { return resolve(path); }
}
