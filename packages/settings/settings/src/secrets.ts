import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isRecord } from "@actspace/shared/host-protocol";

export async function replaceJson(path: string, data: unknown) {
  const temp = path + "." + randomUUID();
  try {
    const file = await open(temp, "wx", 0o600);
    try { await file.writeFile(JSON.stringify(data)); await file.sync(); }
    finally { await file.close(); }
    const dir = process.platform === "win32" ? undefined : await open(dirname(path), "r");
    try {
      await rename(temp, path);
      // After publication a sync failure cannot unpublish the new references.
      return dir ? await dir.sync().then(() => true, () => false) : true;
    } finally { await dir?.close().catch(() => undefined); }
  } finally { await unlink(temp).catch(() => undefined); }
}
export type SecretPurpose = "connection" | "subscription" | "speech" | "image" | "search" | "remote" | "management" | "evaluation";
const valid = /^(connection|subscription|speech|image|search|remote|management|evaluation):[a-zA-Z0-9_.:-]{1,320}$/;
const unsafe = () => new Error("secrets.json 必须为本人所有的普通文件，请检查所有者并执行 chmod 600 secrets.json");
function verify(info: import("node:fs").Stats) {
  if (!info.isFile() || info.nlink !== 1 || (process.platform !== "win32" &&
    ((info.mode & 0o777) !== 0o600 || info.uid !== process.getuid?.()))) throw unsafe();
}
export async function checkSecrets(root: string) {
  try { verify(await lstat(join(root, "secrets.json"))); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}
export class Secrets {
  #values: Record<string, string> = {};
  readonly path: string;
  constructor(private readonly root: string) { this.path = join(root, "secrets.json"); }
  async load() {
    await checkSecrets(this.root);
    const file = await open(this.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!file) return;
    const invalid = new Error("secrets.json 格式错误，需要带用途前缀的第 2 版密钥文件");
    try {
      verify(await file.stat());
      let data: unknown;
      try { data = JSON.parse(await file.readFile("utf8")); } catch { throw invalid; }
      if (!isRecord(data) || data.version !== 2 || !isRecord(data.providerCredentials) || Object.keys(data).length !== 2) throw invalid;
      for (const [id, value] of Object.entries(data.providerCredentials)) {
        if (!valid.test(id) || typeof value !== "string" || !value) throw invalid;
        this.#values[id] = value;
      }
    } finally { await file.close(); }
  }
  read(id: string) { return this.#values[id]; }
  async stage(changes: Record<string, string | null>, refs: Record<string, string>) {
    const values = { ...this.#values };
    const retired: string[] = [];
    for (const [id, value] of Object.entries(changes)) {
      if (!valid.test(id) || (value !== null && (typeof value !== "string" || !value.trim()))) throw new Error("Invalid credential");
      const before = refs[id] ?? id;
      if (values[before] !== undefined) retired.push(before);
      if (value === null) refs[id] = "";
      else {
        const key = id + ":" + randomUUID();
        if (!valid.test(key)) throw new Error("Invalid credential id");
        refs[id] = key;
        values[key] = value;
      }
    }
    if (Object.keys(changes).length) await this.#save(values);
    return async () => {
      if (!retired.length) return;
      const next = { ...this.#values };
      for (const key of retired) delete next[key];
      await this.#save(next);
    };
  }
  async #save(values: Record<string, string>) {
    await checkSecrets(this.root);
    if (!await replaceJson(this.path, { version: 2, providerCredentials: values }))
      throw new Error("Credential directory sync failed");
    this.#values = values;
  }
  clear() { this.#values = {}; }
}
