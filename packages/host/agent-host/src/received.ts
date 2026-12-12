import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, realpath, unlink } from "node:fs/promises";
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

/**
 * 把上传暂存的内容复制进工作区的 `actspace-received/<Space 名>/`。
 * 目录和文件都先 `realpath` 再复查仍在工作区里；文件用 `O_EXCL | O_NOFOLLOW` 创建，同名就换下一个序号，不覆盖、不跟符号链接；
 * 内容摘要对不上或写完后路径跑到工作区外，删掉刚写的文件再报错。返回文件的真实路径。
 */
export async function placeReceivedFile(input: { readonly workspaceRoot: string; readonly spaceName: string; readonly name: string; readonly source: { readonly path: string; readonly size: number; readonly sha256: string } }): Promise<string> {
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
  for (let index = 1; index <= 1000; index++) {
    const target = join(realDirectory, numbered(name, index));
    let file;
    try { file = await open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST" || (error as NodeJS.ErrnoException).code === "ELOOP") continue; throw error; }
    try {
      try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
      const real = await realpath(target);
      if (!isLexicallyInside(nodePath, root, real, { includeRoot: false }) || !(await lstat(real)).isFile()) throw new HostError("FORBIDDEN", "Received file is outside the Session workspace");
      return real;
    } catch (error) { await unlink(target).catch(() => undefined); throw error; }
  }
  throw new HostRequestError("Too many files with this name");
}
