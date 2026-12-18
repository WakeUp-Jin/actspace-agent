import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

// Harbor 自己写的日志、异常、逐题产物不经过 runCommand。按字节处理，保留二进制内容和跨块的匹配。
async function* masked(path: string, values: Buffer[]) {
  const overlap = Math.max(...values.map(value => value.length)) - 1;
  let tail = Buffer.alloc(0);
  for await (const chunk of createReadStream(path)) {
    const data = Buffer.concat([tail, chunk]);
    for (const value of values) {
      for (let at = data.indexOf(value); at !== -1; at = data.indexOf(value, at + value.length)) {
        data.fill(0x2a, at, at + value.length);
      }
    }
    const end = Math.max(0, data.length - overlap);
    yield data.subarray(0, end);
    tail = data.subarray(end);
  }
  yield tail;
}

/** 只处理本次新建的任务目录。子进程退出后执行，即使取消也必须等到清理结束。 */
export async function redactEvaluationArtifacts(root: string, secrets: readonly string[]) {
  const values = secrets.filter(Boolean).map(value => Buffer.from(value)).sort((a, b) => b.length - a.length);
  if (!values.length) return;
  async function visit(directory: string) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) {
        const temp = join(directory, `.${randomUUID()}.tmp`);
        await pipeline(masked(path, values), createWriteStream(temp, { flags: "wx", mode: 0o600 }));
        await rename(temp, path);
      } else if (entry.isSymbolicLink()) {
        // 不跟随产物里的链接读写其他目录。
        await rm(path);
      }
    }
  }
  try {
    await visit(root);
  } catch {
    // 不保留无法完成脱敏的本次输出。
    await rm(root, { recursive: true, force: true });
    throw new Error("评估产物脱敏失败，本次输出未保留。");
  }
}
