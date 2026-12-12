import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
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

export type Placement = { staging: string; target: string };

/** 只有本次暂存和目标指向同一个普通文件，才说明中断前完成了放置。同名同摘要的别次交付不算。 */
export async function linkedPlacement(workspaceRoot: string, { staging, target }: Placement) {
  const root = await realpath(workspaceRoot);
  const dir = nodePath.dirname(staging);
  if (nodePath.dirname(target) !== dir || nodePath.dirname(dir) !== join(root, RECEIVED_DIRECTORY)
      || !/^\.[a-f0-9-]{36}\.part$/.test(nodePath.basename(staging)) || await realpath(dir) !== dir)
    throw new HostError("FORBIDDEN", "Invalid placement directory");
  const inspect = (path: string) => lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  const [part, file] = await Promise.all([inspect(staging), inspect(target)]);
  return !!(part?.isFile() && file?.isFile() && part.dev === file.dev && part.ino === file.ino);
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
  let target = join(realDirectory, name);
  await input.prepare?.({ staging, target });
  const file = await open(staging, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
  let preserve = false;
  try {
    try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
    for (let index = 1; index <= 1000; index++) {
      if (index > 1) {
        target = join(realDirectory, numbered(name, index));
        await input.prepare?.({ staging, target });
      }
      preserve = true;
      try { await link(staging, target); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        preserve = false;
        continue;
      }
      if (!await linkedPlacement(root, { staging, target })) throw new HostError("FORBIDDEN", "Invalid received file");
      const directory = await open(realDirectory, "r");
      try { await directory.sync(); } finally { await directory.close(); }
      await input.commit?.(target);
      preserve = false;
      return target;
    }
    throw new HostRequestError("Too many files with this name");
  } finally {
    if (!preserve) await rm(staging, { force: true });
  }
}
