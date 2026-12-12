import type { SubscriptionSecrets } from "./service-keys.js";
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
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
};
export type SourceCursors = Record<string, Record<string, SpaceJsonValue>>;

/** The settings store publishes these records with their credential references. */
export class SubscriptionStorage {
  constructor(readonly dataRoot: string, private readonly store: SubscriptionSecrets) {}
  async readGlobal(): Promise<GlobalSubscriptions> {
    const value = await this.store.readConfig("global");
    if (value === undefined) return { schemaVersion: 1, accounts: [] };
    if (!record(value) || !Array.isArray(value.accounts)) throw new Error("Invalid subscriptions");
    return value as GlobalSubscriptions;
  }
  async readCursors(): Promise<SourceCursors> {
    try { return JSON.parse(await readFile(homePath(this.dataRoot, "plugins", "subscription", "cursors.json"), "utf8")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
  }
  async writeCursors(value: SourceCursors) {
    await mkdir(homePath(this.dataRoot, "plugins", "subscription"), { recursive: true });
    const path = homePath(this.dataRoot, "plugins", "subscription", "cursors.json");
    const temp = path + "." + randomUUID();
    const file = await open(temp, "wx", 0o600);
    try {
      try { await file.writeFile(JSON.stringify(value)); await file.sync(); } finally { await file.close(); }
      await rename(temp, path);
    } finally { await rm(temp, { force: true }); }
  }
  async readSpace(id: string): Promise<SpaceSubscriptions> {
    const value = await this.store.readConfig(id);
    if (value === undefined) return { schemaVersion: 1, archived: false, subscriptions: [], proposals: [] };
    if (!record(value) || !Array.isArray(value.subscriptions) || !Array.isArray(value.proposals)) throw new Error("Invalid Space subscriptions");
    return value as SpaceSubscriptions;
  }
  writeGlobal(value: GlobalSubscriptions) { return this.store.writeConfig("global", value); }
  async writeSpace(id: string, value: SpaceSubscriptions) {
    await mkdir(homePath(this.dataRoot, "spaces", id), { recursive: true });
    await this.store.writeConfig(id, value);
  }
  async forgetSpace(id: string): Promise<void> {
    await this.store.writeConfig(id, undefined);
  }
  async removeEvents(id: string): Promise<void> {
    await rm(homePath(this.dataRoot, "spaces", id, "events.jsonl"), { force: true });
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && "schemaVersion" in value && value.schemaVersion === 1;
}
