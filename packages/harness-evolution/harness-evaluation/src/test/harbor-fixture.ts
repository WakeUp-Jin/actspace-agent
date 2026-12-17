import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { homePath } from "@actspace/shared";

const MANIFEST = fileURLToPath(new URL("../../harbor/requirements.lock", import.meta.url));

/** 当前清单的摘要，和 `harbor-install.ts` 里的算法一致。 */
export const manifestDigest = async () => createHash("sha256").update(await readFile(MANIFEST)).digest("hex").slice(0, 16);

const script = async (path: string, body: string) => { await writeFile(path, body); await chmod(path, 0o755); };

/**
 * 在 `dataRoot` 下放一个「装好的」假 Harbor 环境：`bin/harbor`、`bin/python` 两个脚本加 `actspace-ready.json`。
 * `digest` 不传就用当前清单的摘要；传别的值就是一份旧环境。返回环境目录。
 */
export async function installFakeHarbor(dataRoot: string, options: { harbor: string; python?: string; digest?: string; version?: string }): Promise<string> {
  const digest = options.digest ?? await manifestDigest();
  const target = join(homePath(dataRoot, "harborRuntime"), digest);
  await mkdir(join(target, "bin"), { recursive: true });
  await script(join(target, "bin/harbor"), options.harbor);
  await script(join(target, "bin/python"), options.python ?? "#!/bin/sh\nexit 1\n");
  await writeFile(join(target, "actspace-ready.json"), JSON.stringify({ digest, harborVersion: options.version ?? "0.20.0", installedAt: "2026-12-17T00:00:00.000Z" }));
  return target;
}
