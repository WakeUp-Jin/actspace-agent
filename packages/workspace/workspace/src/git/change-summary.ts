import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import type { HostResult } from "@actspace/shared/host-protocol";
import { isPathInside } from "../workspace-access.js";
import { isGitRunSuccess, type GitRunner } from "./run-git.js";

type Changes = HostResult<"workspaces.getEnvironment">["git"]["changes"];
const MAX_NEW_FILES = 64;
const MAX_NEW_BYTES = 2 * 1024 * 1024;

// Only the environment popover requests this aggregate. Never load patches or Git objects.
export async function readChangeSummary(cwd: string, hasHead: boolean, run: GitRunner): Promise<Changes> {
  const options = { cwd, timeoutMs: 5_000, maxOutputChars: 256 * 1024 };
  const [tracked, files] = await Promise.all([
    hasHead ? run(["diff", "--no-ext-diff", "--no-textconv", "--numstat", "-z", "HEAD", "--", "."], options) : null,
    run(["ls-files", ...(hasHead ? [] : ["--cached"]), "--others", "--exclude-standard", "-z", "--", "."], options),
  ]);
  if (!isGitRunSuccess(files) || files.truncated || (tracked && (!isGitRunSuccess(tracked) || tracked.truncated))) {
    return undefined;
  }

  let additions = 0, deletions = 0;
  const entries = (tracked?.stdout ?? "").split("\0");
  for (let i = 0; i < entries.length - 1; i++) {
    const match = /^(\d+|-)\t(\d+|-)\t/.exec(entries[i]);
    if (!match) return undefined;
    if (match[1] !== "-") additions += Number(match[1]);
    if (match[2] !== "-") deletions += Number(match[2]);
    // With -z a rename has an empty path followed by two NUL-delimited names.
    if (entries[i].length === match[0].length) i += 2;
  }

  // New files don't appear in diff. Bound both file count and total bytes read.
  const paths = files.stdout.split("\0").filter(Boolean);
  // An unstaged edit can undo the staged diff. Keep staged-only commits available.
  let hasChanges = Boolean(tracked?.stdout || paths.length);
  if (!hasChanges && hasHead) {
    const staged = await run(["diff", "--cached", "--quiet", "--no-ext-diff", "--", "."], options);
    if (!isGitRunSuccess(staged) && staged.exitCode !== 1) return undefined;
    hasChanges = staged.exitCode === 1;
  }
  if (!paths.length) return { hasChanges, additions, deletions };
  const root = await realpath(cwd).catch(() => null);
  if (!root) return undefined;
  let partial = paths.length > MAX_NEW_FILES;
  let remaining = MAX_NEW_BYTES;
  for (const name of paths.slice(0, MAX_NEW_FILES)) {
    try {
      const path = resolve(root, name);
      if (!isPathInside(root, path)) return undefined;
      // Open once. Count only the regular file held by this handle, after checking
      // that its current directory entry still resolves inside the worktree.
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size > remaining || !isPathInside(root, await realpath(path))) {
          partial = true;
          continue;
        }
        const entry = await lstat(path);
        if (!entry.isFile() || entry.dev !== info.dev || entry.ino !== info.ino || entry.size !== info.size) {
          partial = true;
          continue;
        }
        if (!info.size) continue;
        remaining -= info.size;
        const buffer = Buffer.alloc(info.size);
        const { bytesRead } = await file.read(buffer);
        if (bytesRead !== info.size) partial = true;
        else if (!buffer.includes(0)) {
          for (const byte of buffer) if (byte === 10) additions++;
          if (buffer.at(-1) !== 10) additions++;
        }
      } finally {
        await file.close();
      }
    } catch {
      partial = true;
    }
  }
  return { hasChanges, additions, deletions, ...(partial ? { partial } : {}) };
}
