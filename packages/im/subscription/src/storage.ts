import type { SubscriptionSecrets } from "./service-keys.js";
import { mkdir, rm } from "node:fs/promises";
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
};

/** The settings store publishes these records with their credential references. */
export class SubscriptionStorage {
  constructor(readonly dataRoot: string, private readonly store: SubscriptionSecrets) {}
  async readGlobal(): Promise<GlobalSubscriptions> {
    const value = await this.store.readConfig("global");
    if (value === undefined) return { schemaVersion: 1, accounts: [], sourceState: {} };
    if (!record(value) || !Array.isArray(value.accounts) || !value.sourceState) throw new Error("Invalid subscriptions");
    return value as GlobalSubscriptions;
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
    await rm(homePath(this.dataRoot, "spaces", id, "events.jsonl"), { force: true });
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && "schemaVersion" in value && value.schemaVersion === 1;
}
