import { serviceKey } from "@actspace/cordis-adapter";
import { SUBSCRIPTION_SERVICE_ID, type SubscriptionService } from "@actspace/shared";

export const SUBSCRIPTION_SERVICE = serviceKey<SubscriptionService>(SUBSCRIPTION_SERVICE_ID);

/** Host owns secrets.json and serializes writes with its existing settings store. Never log returned values. */
export interface SubscriptionSecrets {
  transact<T>(write: () => Promise<T>): Promise<T>;
  readConfig(key: string): Promise<unknown>;
  writeConfig(key: string, value: unknown): Promise<void>;
  afterCommit(fn: () => void): void;
  onAbort(fn: () => void): void;
  get(id: string): Promise<string | undefined>;
  set(id: string, value: string): Promise<void>;
  delete(id: string): Promise<void>;
}
export interface SubscriptionHostPort {
  readonly dataRoot: string;
  readonly secrets: SubscriptionSecrets;
}
export const SUBSCRIPTION_HOST_PORT = serviceKey<SubscriptionHostPort>("actspace.host.subscription");
export function subscriptionSecretId(scope: "account" | "subscription", id: string): string {
  return `subscription:${scope}:${id}`;
}
