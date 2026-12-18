import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { ProcessHostGrant } from "@actspace/tool-runtime";

/** One process root per Host. Forks inherit the exact path already present in the parent prompt. */
export function createShellScratch(tmpRoot: string) {
  const path = join(tmpRoot, "bash", randomUUID());
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const root = realpathSync.native(path);
  const owners = new Map<string, string>();
  const owner = (id: string) => owners.get(id) ?? id;
  const value: NonNullable<ProcessHostGrant["scratch"]> = {
    root,
    directory(sessionId) {
      const id = owner(sessionId);
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) throw new Error("Invalid scratch Session id");
      return join(root, "scripts", id);
    },
    share(sessionId, ownerSessionId) {
      owners.set(sessionId, owner(ownerSessionId));
      return () => { owners.delete(sessionId); };
    },
  };
  return { value: Object.freeze(value), dispose: () => rm(root, { recursive: true, force: true, maxRetries: 3 }) };
}
