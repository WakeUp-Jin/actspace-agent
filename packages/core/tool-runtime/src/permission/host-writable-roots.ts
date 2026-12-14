import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { serviceKey } from "@actspace/cordis-adapter";
import { isPathWithin } from "./file-resource.js";

/** Harness service id of {@link HostWritableRoots}. */
export const HOST_WRITABLE_ROOTS_SERVICE_ID = "actspace.host-writable-roots";

export type HostWritableRootOptions = {
  /** Deletes inside the root pass too. For roots the Agent owns outright, such as a plugin edit worktree. */
  readonly allowDelete?: boolean;
  /** Only this Session and its subagents get the exception. Unset: every Session. */
  readonly sessionId?: string;
};

/**
 * Directories outside the workspace that the Host created for agents, so reads and writes inside
 * them need no scope approval: the Bash scratch directory (the Host cleans it up, so deletes still
 * ask) and plugin edit worktrees (`allowDelete`, scoped to the editing Session). `.git` paths stay
 * denied by the file classification whatever is registered here. Only Host code adds roots here.
 */
export class HostWritableRoots {
  readonly #roots = new Map<string, HostWritableRootOptions>();
  /** Path as added → canonical key, so `remove` still finds a root whose directory is already gone. */
  readonly #keys = new Map<string, string>();
  readonly #leases = new Map<string, number>();
  /** Both shell plugins may use the same Host-owned root in one Harness. */
  acquire(root: string): () => void {
    const count = this.#leases.get(root) ?? 0;
    if (count === 0) this.add(root);
    this.#leases.set(root, count + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const remaining = (this.#leases.get(root) ?? 1) - 1;
      if (remaining) this.#leases.set(root, remaining);
      else { this.#leases.delete(root); this.remove(root); }
    };
  }
  add(root: string, options: HostWritableRootOptions = {}): void {
    const key = canonical(root);
    this.#keys.set(resolve(root), key);
    this.#roots.set(key, Object.freeze({ ...options }));
  }
  has(canonicalPath: string, access: "read" | "write" | "delete" = "write", sessionId?: string): boolean {
    for (const [root, options] of this.#roots) {
      if (!isPathWithin(root, canonicalPath)) continue;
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
  }
}

export const HOST_WRITABLE_ROOTS_SERVICE = serviceKey<HostWritableRoots>(HOST_WRITABLE_ROOTS_SERVICE_ID);

function canonical(path: string): string {
  try { return realpathSync(path); } catch { return resolve(path); }
}
