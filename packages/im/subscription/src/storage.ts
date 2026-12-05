import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { homePath, type SourceAccount, type SpaceJsonValue, type SubscriptionProposal, type SubscriptionRecord } from "@actspace/shared";

export type SpaceSubscriptions = {
  schemaVersion: 1;
  archived: boolean;
  subscriptions: SubscriptionRecord[];
  proposals: SubscriptionProposal[];
};
export type GlobalSubscriptions = {
  schemaVersion: 1;
  accounts: SourceAccount[];
  sourceState: Record<string, Record<string, SpaceJsonValue>>;
  /**
   * V1-07 旧数据迁移做过了就记 `true`，只做一次。没有升 `schemaVersion`：新字段都是可选的（账号的 `routes`、`filter`、
   * `replyAllowed` 读出来时补默认值），旧文件原样可读，`readJson` 对版本号的严格检查不用动。
   */
  channelsMigrated?: true;
};

/** Small configuration files, read once at startup; event ingestion never rereads them. */
export class SubscriptionStorage {
  constructor(readonly dataRoot: string) {}
  spaceFile(id: string): string { return homePath(this.dataRoot, "spaces", id, "subscriptions.json"); }
  globalFile(): string { return homePath(this.dataRoot, "plugins", "subscription", "state.json"); }
  async readGlobal(): Promise<GlobalSubscriptions> {
    return readJson(this.globalFile(), { schemaVersion: 1, accounts: [], sourceState: {} });
  }
  async readSpace(id: string): Promise<SpaceSubscriptions> {
    return readJson(this.spaceFile(id), { schemaVersion: 1, archived: false, subscriptions: [], proposals: [] });
  }
  writeGlobal(value: GlobalSubscriptions): Promise<void> { return atomicJson(this.globalFile(), value); }
  writeSpace(id: string, value: SpaceSubscriptions): Promise<void> { return atomicJson(this.spaceFile(id), value); }
  async forgetSpace(id: string): Promise<void> {
    await rm(this.spaceFile(id), { force: true });
    await rm(homePath(this.dataRoot, "spaces", id, "events.jsonl"), { force: true });
  }
}

export async function readJson<T extends { schemaVersion: number }>(path: string, fallback: T): Promise<T> {
  let bytes: string;
  try { bytes = await readFile(path, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback; throw error; }
  const value = JSON.parse(bytes) as T;
  if (value.schemaVersion !== 1) throw new Error("Unsupported subscription storage version");
  return value;
}

export async function atomicJson(path: string, value: unknown): Promise<void> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const file = await open(temporary, "wx", 0o600);
    try { await file.writeFile(JSON.stringify(value)); await file.sync(); } finally { await file.close(); }
    await rename(temporary, path);
    const parent = await open(directory, "r");
    try { await parent.sync(); } finally { await parent.close(); }
  } finally { await rm(temporary, { force: true }); }
}
