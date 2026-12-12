import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import type { ExternalEvent, RouteTarget, SourceAbortSignal, SourceConfigSchema, SourceDefinition, SourceHost, SourcePlugin, SourceRegistration, SpaceDeliverPort } from "@actspace/shared";
import { createSubscriptionService } from "../service.js";
import type { SubscriptionSecrets } from "../service-keys.js";

export type FakeSourceExtras = { readonly channel?: SourceDefinition["channel"]; readonly accountPresets?: SourceDefinition["accountPresets"]; readonly routeTargets?: SourcePlugin["routeTargets"]; readonly displayName?: string };
export function fakeSource(kind = "fake", schema: SourceConfigSchema = { account: [], filter: [] }, extras: FakeSourceExtras = {}) {
  const hosts: SourceHost[] = [];
  const signals: SourceAbortSignal[] = [];
  const send = vi.fn(async () => "sent" as const);
  const test = vi.fn(async () => ({ ok: true }));
  const start = vi.fn(async (host: SourceHost, signal: SourceAbortSignal) => {
    hosts.push(host); signals.push(signal); host.report({ state: "connected" });
  });
  const registration: SourceRegistration = {
    definition: { kind, displayName: extras.displayName ?? kind, configSchema: schema, supportsReply: true, ...(extras.channel ? { channel: extras.channel } : {}), ...(extras.accountPresets ? { accountPresets: extras.accountPresets } : {}) },
    plugin: { kind, configSchema: schema, start, send, test, ...(extras.routeTargets ? { routeTargets: extras.routeTargets } : {}) },
  };
  return { registration, hosts, signals, send, test, start, get host() { return hosts.at(-1)!; } };
}

/** 一个飞书形状的渠道来源：账号 appId + secret，按群分流（`chats` / `excludeChats`，可选项问来源要）。 */
export const FEISHU_LIKE: { schema: SourceConfigSchema; extras: FakeSourceExtras } = {
  schema: { account: [{ key: "appId", label: "App ID", type: "text", required: true }, { key: "secret", label: "App Secret", type: "secret", required: true }], filter: [{ key: "senders", label: "Senders", type: "list", advanced: true }] },
  extras: { displayName: "飞书", channel: { nameFrom: "appId", route: { label: "群", field: "chats", targets: "source" } } },
};
/** 一个 GitHub 形状的渠道来源：按仓库分流，可选项取表单里 `repositories` 列表的值。 */
export const GITHUB_LIKE: { schema: SourceConfigSchema; extras: FakeSourceExtras } = {
  schema: { account: [{ key: "login", label: "Login", type: "text", required: true }, { key: "token", label: "Token", type: "secret", required: true }], filter: [{ key: "repositories", label: "Repos", type: "list", required: true }, { key: "mentionsOnly", label: "Mentions", type: "boolean", advanced: true }] },
  extras: { displayName: "GitHub", channel: { nameFrom: "login", route: { label: "仓库", field: "repositories", targets: "field" } } },
};
/** 一个邮件形状的渠道来源：没有 `route`，只有默认 Space。 */
export const EMAIL_LIKE: { schema: SourceConfigSchema; extras: FakeSourceExtras } = {
  schema: { account: [{ key: "email", label: "Email", type: "text", required: true }, { key: "secret", label: "Secret", type: "secret", required: true }], filter: [{ key: "senders", label: "Senders", type: "list", required: true }] },
  extras: { displayName: "邮件", channel: { nameFrom: "email" } },
};
export type { RouteTarget };

export async function fixture() {
  const dataRoot = await mkdtemp(join(tmpdir(), "space-subscription-"));
  const secretValues = new Map<string, string>();
  const configs = new Map<string, unknown>();
  const secrets: SubscriptionSecrets = {
    transact: write => write(), afterCommit: fn => fn(), onAbort: () => {},
    readConfig: async key => structuredClone(configs.get(key)),
    writeConfig: async (key, value) => { configs.set(key, structuredClone(value)); },
    get: async id => secretValues.get(id),
    set: async (id, value) => { secretValues.set(id, value); },
    delete: async id => { secretValues.delete(id); },
  };
  const deliver = vi.fn<SpaceDeliverPort["deliver"]>(async () => ({ messageId: "msg", delivered: [{ kind: "coordinator" }], at: "2026-12-04T00:00:00Z" }));
  const options = { dataRoot, secrets, space: { deliver } };
  const service = createSubscriptionService(options);
  await service.open();
  return { dataRoot, options, service, deliver, secrets, secretValues, cleanup: async () => { await service.dispose(); await rm(dataRoot, { recursive: true, force: true }); } };
}
export function event(subscriptionIds: readonly string[], patch: Partial<ExternalEvent> = {}): ExternalEvent {
  return { id: "evt-1", subscriptionIds, conversation: "room", sender: { id: "sender", name: "Somebody", human: true }, addressed: true, at: "2026-12-04T00:00:00Z", text: "hello", replyAddress: { room: "room" }, ...patch };
}
