import { join } from "node:path";
import { SessionError } from "@actspace/session-journal";
import { homePath } from "@actspace/shared";
export type SessionFileLayout = {
  readonly root: string;
  readonly sessionDir: string;
  readonly journalPath: string;
  readonly artifactsDir: string;
  readonly recoveryDir: string;
};

export function sessionFileLayout(dataRoot: string, sessionId: string): SessionFileLayout {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(sessionId) || sessionId === "." || sessionId === "..") {
    throw new SessionError("INVALID_HEADER", "Session id is not path-safe.");
  }
  const root = homePath(dataRoot, "sessions");
  const sessionDir = join(root, sessionId);
  return Object.freeze({ root, sessionDir, journalPath: join(sessionDir, "journal.jsonl"), artifactsDir: join(sessionDir, "artifacts"), recoveryDir: join(sessionDir, "recovery") });
}

/** Where a named piece of derived data is kept: `cache/<name>.json`. */
export function derivedPath(dataRoot: string, name: string): string {
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(name)) throw new TypeError("Derived data name must be a short lowercase id.");
  return homePath(dataRoot, "cache", `${name}.json`);
}
