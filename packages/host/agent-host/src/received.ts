import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, type BigIntStats } from "node:fs";
import { link, lstat, mkdir, open, readFile, realpath, rm } from "node:fs/promises";
import * as nodePath from "node:path";
import { join } from "node:path";
import { isLexicallyInside } from "@actspace/shared";
import { HostError, HostRequestError } from "@actspace/shared/host-protocol";

/** 电脑发来的文件落在工作区的这个目录下：`actspace-received/<Space 名>/<文件名>`。 */
export const RECEIVED_DIRECTORY = "actspace-received";

/** 去掉 `/`、`\`、控制字符和 `..`；整段不能是空或点。 */
export function safePathSegment(value: string, fallback: string): string {
  const cleaned = value.replace(/[\\/\x00-\x1f]/g, "_").replace(/\.{2,}/g, ".").trim();
  return cleaned === "" || cleaned === "." ? fallback : cleaned.slice(0, 200);
}

/** 重名时在扩展名前加 ` (2)`、` (3)`。 */
function numbered(name: string, index: number): string {
  if (index === 1) return name;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)} (${index})${name.slice(dot)}` : `${name} (${index})`;
}

export type Placement = { staging: string; target: string; identity: string; ready: boolean };

function identity(s: BigIntStats) { return [s.dev, s.ino, s.birthtimeNs].join(":"); }
// 排他占名时从描述符取身份。落盘后才重新打开写内容，写入前再核对一次。
function reserve(staging: string) {
  const fd = openSync(staging, "wx", 0o644);
  try { return identity(fstatSync(fd, { bigint: true })); } finally { closeSync(fd); }
}
async function owned(path: string, expected: string) {
  const stat = await lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  return stat?.isFile() && identity(stat) === expected ? stat : undefined;
}
function uncertain() { return new HostError("CONFLICT", "Unable to confirm file delivery"); }
export async function cleanupPlacement({ staging, identity }: Placement) {
  if (await owned(staging, identity)) await rm(staging, { force: true });
}

/** 成品独立于暂存名核验。只有原暂存仍在且没有其他硬链接，才允许重新放置。 */
export async function recoverPlacement(workspaceRoot: string, placement: Placement, source: { size: number; sha256: string; path?: string }) {
  const { staging, target, identity: expected, ready } = placement;
  if (typeof ready !== "boolean" || typeof staging !== "string" || typeof target !== "string"
      || typeof expected !== "string" || !expected) throw uncertain();
  const root = await realpath(workspaceRoot);
  const dir = nodePath.dirname(staging);
  if (nodePath.dirname(target) !== dir || nodePath.dirname(dir) !== join(root, RECEIVED_DIRECTORY)
      || !/^\.[a-f0-9-]{36}\.part$/.test(nodePath.basename(staging)))
    throw new HostError("FORBIDDEN", "Invalid placement directory");
  if (await realpath(dir).catch(() => null) !== dir) throw uncertain();
  if (source.path) return true;
  if (!ready) return false;
  if (!await owned(target, expected)) {
    if ((await owned(staging, expected))?.nlink === 1n) return false;
    throw uncertain();
  }
  const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null);
  if (!file) throw uncertain();
  try {
    const stat = await file.stat({ bigint: true });
    if (identity(stat) !== expected || stat.size !== BigInt(source.size)) throw uncertain();
    const hash = createHash("sha256");
    for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
    if (hash.digest("hex") !== source.sha256 || !await owned(target, expected)) throw uncertain();
  } finally { await file.close(); }
  return true;
}

/** 先持久化占名意图，再写同目录的临时文件。收据落盘前保留临时硬链接作为恢复凭据。 */
export async function placeReceivedFile(input: {
  readonly workspaceRoot: string;
  readonly spaceName: string;
  readonly name: string;
  readonly source: { readonly path: string; readonly size: number; readonly sha256: string };
  readonly prepare?: (placement: Placement) => Promise<void>;
  readonly commit?: (path: string) => Promise<void>;
}): Promise<string> {
  const root = await realpath(input.workspaceRoot);
  const received = join(root, RECEIVED_DIRECTORY), directory = join(received, safePathSegment(input.spaceName, "Space"));
  // 符号链接先拦在创建目录之前，免得顺着它在工作区外建出目录。
  for (const part of [received, directory]) {
    const stat = await lstat(part).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return undefined; throw error; });
    if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) throw new HostError("FORBIDDEN", "Received directory is not a plain directory");
  }
  await mkdir(directory, { recursive: true });
  const realDirectory = await realpath(directory);
  if (!isLexicallyInside(nodePath, root, realDirectory, { includeRoot: false })) throw new HostError("FORBIDDEN", "Received directory is outside the Session workspace");
  const name = safePathSegment(input.name, "file");
  const bytes = await readFile(input.source.path);
  if (bytes.length !== input.source.size || createHash("sha256").update(bytes).digest("hex") !== input.source.sha256) throw new HostError("CONFLICT", "Upload digest mismatch");
  const staging = join(realDirectory, `.${randomUUID()}.part`);
  const placement = { staging, target: join(realDirectory, name), identity: reserve(staging), ready: false };
  await input.prepare?.(placement);
  let preserve = false;
  try {
    const file = await open(staging, constants.O_WRONLY | constants.O_NOFOLLOW);
    try {
      if (identity(await file.stat({ bigint: true })) !== placement.identity) throw uncertain();
      await file.writeFile(bytes);
      await file.sync();
    } finally { await file.close(); }
    for (let index = 1; index <= 1000; index++) {
      const target = join(realDirectory, numbered(name, index));
      preserve = true;
      await input.prepare?.({ ...placement, target, ready: true });
      if (!await owned(staging, placement.identity)) throw uncertain();
      try { await link(staging, target); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        continue;
      }
      if (!await owned(target, placement.identity)) throw uncertain();
      const directory = await open(realDirectory, "r");
      try { await directory.sync(); } finally { await directory.close(); }
      await input.commit?.(target);
      preserve = false;
      return target;
    }
    throw new HostRequestError("Too many files with this name");
  } finally {
    if (!preserve) await cleanupPlacement(placement);
  }
}
