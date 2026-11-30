import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { serviceKey } from "@actspace/cordis-adapter";
import { isPathWithin } from "./file-resource.js";

/** Harness service id of {@link HostReadableFiles}. */
export const HOST_READABLE_FILES_SERVICE_ID = "actspace.host-readable-files";

/**
 * Files outside the workspace that agents may read without a scope approval: exact files (e.g. an
 * external subagent's native session record) added with `add`, and whole read-only directories the
 * Host owns (the Harness repository, the built-in plugin sources) added with `addDirectory`. A
 * directory added with `add` does not open the files inside it.
 */
export class HostReadableFiles {
  readonly #paths = new Set<string>();
  readonly #directories = new Set<string>();
  /** Path as added → canonical key, so `remove` still finds an entry whose file is already gone. */
  readonly #keys = new Map<string, string>();
  add(path: string): void { this.#paths.add(this.#key(path)); }
  addDirectory(root: string): void { this.#directories.add(this.#key(root)); }
  has(canonicalPath: string): boolean {
    if (this.#paths.has(resolve(canonicalPath))) return true;
    for (const root of this.#directories) if (isPathWithin(root, canonicalPath)) return true;
    return false;
  }
  remove(path: string): void { this.#paths.delete(this.#forget(path)); }
  removeDirectory(root: string): void { this.#directories.delete(this.#forget(root)); }
  #key(path: string): string { const key = canonical(path); this.#keys.set(resolve(path), key); return key; }
  #forget(path: string): string { const key = this.#keys.get(resolve(path)) ?? canonical(path); this.#keys.delete(resolve(path)); return key; }
}

export const HOST_READABLE_FILES_SERVICE = serviceKey<HostReadableFiles>(HOST_READABLE_FILES_SERVICE_ID);

function canonical(path: string): string {
  try { return realpathSync(path); } catch { return resolve(path); }
}
