import type { HostWritableRootOptions } from "@actspace/tool-runtime";

/** What the plugin edit flow opens to the Agent: read-only directories, and each open edit's worktree for its Session. */
export type PluginEditRootsSnapshot = {
  readonly readable: readonly string[];
  readonly writable: readonly { readonly root: string; readonly options: HostWritableRootOptions }[];
};

/**
 * The roots `PluginEdits` registers, kept on the Host. The file access checks that read them (`HostWritableRoots`,
 * `HostReadableFiles`) live inside each Harness generation, so a generation made after a swap starts empty: the
 * plugin-manager entry of every generation copies this list in and follows its changes (`subscribe`).
 */
export class PluginEditRoots {
  readonly #readable = new Set<string>();
  readonly #writable = new Map<string, HostWritableRootOptions>();
  readonly #listeners = new Set<(snapshot: PluginEditRootsSnapshot) => void>();

  add(root: string, options: HostWritableRootOptions = {}): void { this.#writable.set(root, Object.freeze({ ...options })); this.#changed(); }
  remove(root: string): void { if (this.#writable.delete(root)) this.#changed(); }
  addDirectory(root: string): void { this.#readable.add(root); this.#changed(); }
  removeDirectory(root: string): void { if (this.#readable.delete(root)) this.#changed(); }

  snapshot(): PluginEditRootsSnapshot {
    return Object.freeze({ readable: [...this.#readable], writable: [...this.#writable].map(([root, options]) => Object.freeze({ root, options })) });
  }

  /** Calls `listener` with the whole list now and after every change; returns the unsubscribe. */
  subscribe(listener: (snapshot: PluginEditRootsSnapshot) => void): () => void {
    this.#listeners.add(listener);
    listener(this.snapshot());
    return () => { this.#listeners.delete(listener); };
  }

  #changed(): void {
    const snapshot = this.snapshot();
    for (const listener of this.#listeners) { try { listener(snapshot); } catch { /* a generation that is closing; it unsubscribes itself */ } }
  }
}
