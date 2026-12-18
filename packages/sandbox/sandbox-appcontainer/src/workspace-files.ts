import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath, unlink, type FileHandle } from "node:fs/promises";
import * as path from "node:path";
import { isLexicallyInside } from "@actspace/shared";

const MAX_FILE = 16 * 1024 * 1024;
const MAX_TOTAL = 128 * 1024 * 1024;
function exceeded(limit: string, actual: number | bigint, maximum: number): never {
  throw new Error(`AppContainer snapshot ${limit} exceeded (actual ${actual}, maximum ${maximum}). Request execution outside the sandbox with sandbox_permissions="require_escalated" and justification.`);
}

export class Budget {
  private entries = 0;
  private total = 0;
  entry(depth: number) {
    if (++this.entries > 8_192) exceeded("entry count", this.entries, 8_192);
    if (depth > 48) exceeded("depth", depth, 48);
  }
  file(size: bigint) {
    if (size > BigInt(MAX_FILE)) exceeded("file size in bytes", size, MAX_FILE);
    this.total += Number(size);
    if (this.total > MAX_TOTAL) exceeded("total size in bytes", this.total, MAX_TOTAL);
  }
}

export const inside = (root: string, target: string, includeRoot = true) => isLexicallyInside(path, root, target, { includeRoot });
export const key = (stat: BigIntStats) => [stat.dev, stat.ino, stat.birthtimeNs].join(":");
const stamp = (stat: BigIntStats) => [key(stat), stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const noFollow = constants.O_NOFOLLOW ?? 0;

const possibleShortName = /~[0-9]+(?:\.|$)/u;

// Directory enumeration gives the long spelling. Check both trees since a literal
// name in one may resolve to an automatically assigned 8.3 alias in the other.
export async function unambiguousName(name: string, file: string, destination?: string) {
  if (!possibleShortName.test(name)) return true;
  try {
    if (await realpath(file) !== file) return false;
    if (!destination) return true;
    try { await lstat(destination); }
    catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT"; }
    return await realpath(destination) === destination;
  } catch { return false; }
}

// Non-enumerated paths (policy roots and bundled runtime) remain strict.
export function checkName(name: string, enumerated = false) {
  if ((!enumerated && possibleShortName.test(name)) || /[<>:"/\\|?*\x00-\x1f]|[. ]$/u.test(name)
    || /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu.test(name)) {
    throw new Error("Unsafe AppContainer snapshot path.");
  }
}

export function localPath(value: string): string {
  if (!path.isAbsolute(value) || (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(value))) {
    throw new Error("AppContainer requires absolute local paths.");
  }
  const resolved = path.resolve(value);
  const root = path.parse(resolved).root;
  if (resolved === root) throw new Error("The filesystem root cannot be a snapshot.");
  for (const part of resolved.slice(root.length).split(path.sep)) {
    checkName(part);
    if (part.toLowerCase() === ".git") throw new Error("Git metadata cannot be a snapshot root.");
  }
  return resolved;
}

export async function inspect(file: string) {
  const info = await lstat(file, { bigint: true });
  if (info.isSymbolicLink() || (!info.isDirectory() && (!info.isFile() || info.nlink !== 1n)) || await realpath(file) !== file) {
    throw new Error("AppContainer refuses links, aliases and special files.");
  }
  return info;
}

export async function directory(file: string, expected?: string) {
  const entry = await inspect(file);
  if (!entry.isDirectory() || (expected !== undefined && key(entry) !== expected)) throw new Error("AppContainer directory changed.");
  return key(entry);
}

export type Original = { readonly stamp: string; readonly hash: string };

async function readChecked(handle: FileHandle, expected: string): Promise<Buffer> {
  const entry = await handle.stat({ bigint: true });
  if (!entry.isFile() || entry.nlink !== 1n || stamp(entry) !== expected || entry.size > BigInt(MAX_FILE)) {
    throw new Error("AppContainer file conflict.");
  }
  // A concurrent writer cannot make us allocate or read more than the checked length.
  const data = Buffer.alloc(Number(entry.size));
  for (let offset = 0; offset < data.length;) {
    const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
    if (!bytesRead) throw new Error("AppContainer file changed during reading.");
    offset += bytesRead;
  }
  if (stamp(await handle.stat({ bigint: true })) !== expected) throw new Error("AppContainer file changed during reading.");
  return data;
}

export async function readSnapshot(file: string, entry: BigIntStats, budget: Budget) {
  budget.file(entry.size);
  const id = stamp(entry);
  const handle = await open(file, constants.O_RDONLY | noFollow);
  try {
    const bytes = await readChecked(handle, id);
    return { bytes, original: { stamp: id, hash: digest(bytes) } };
  } finally { await handle.close(); }
}

export async function checkTarget(file: string, original?: Original) {
  if (!original) {
    try { await lstat(file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    throw new Error("AppContainer destination conflict.");
  }
  const entry = await inspect(file);
  if (!entry.isFile() || stamp(entry) !== original.stamp) throw new Error("AppContainer file conflict.");
  const handle = await open(file, constants.O_RDWR | noFollow);
  try {
    if (digest(await readChecked(handle, original.stamp)) !== original.hash) throw new Error("AppContainer file conflict.");
  } finally { await handle.close(); }
}

async function replaceContents(handle: FileHandle, bytes: Buffer) {
  for (let offset = 0; offset < bytes.length;) {
    const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset, offset);
    if (!bytesWritten) throw new Error("AppContainer could not write the file.");
    offset += bytesWritten;
  }
  await handle.truncate(bytes.length);
}

export type Undo = { path: string; restore: () => Promise<void> };

// Keep ownership and ACLs. Never truncate by name or silently overwrite a newly appeared file.
export async function writeChecked(file: string, bytes: Buffer, original: Original | undefined, record: (restore: Undo["restore"]) => void) {
  const flags = original ? constants.O_RDWR : constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL;
  const handle = await open(file, flags | noFollow, 0o600);
  let identity: string | undefined;
  let written: string | undefined;
  let complete = false;
  try {
    const before = original && await readChecked(handle, original.stamp);
    if (original && (!before || digest(before) !== original.hash)) throw new Error("AppContainer file conflict.");
    // Register before the first write so even a short write or failed close is covered.
    record(async () => {
      const current = await inspect(file);
      if (key(current) !== identity || stamp(current) !== written) throw new Error("AppContainer rollback conflict.");
      const target = await open(file, (before ? constants.O_RDWR : constants.O_RDONLY) | noFollow);
      try {
        const content = await readChecked(target, stamp(current));
        if (complete && !content.equals(bytes)) throw new Error("AppContainer rollback conflict.");
        if (before) await replaceContents(target, before);
      } finally { await target.close(); }
      if (!before) {
        if (stamp(await inspect(file)) !== written) throw new Error("AppContainer rollback conflict.");
        await unlink(file);
      }
    });
    identity = key(await handle.stat({ bigint: true }));
    const info = await inspect(file);
    if (!info.isFile() || key(info) !== identity) throw new Error("AppContainer destination changed.");
    await replaceContents(handle, bytes);
    complete = true;
  } finally {
    // Windows can finalize the modification time on close.
    try { await handle.close(); }
    finally { if (identity) written = stamp(await inspect(file)); }
  }
}
