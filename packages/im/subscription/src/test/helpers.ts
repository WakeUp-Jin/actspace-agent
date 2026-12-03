import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import type { ExternalEvent, SourceAbortSignal, SourceConfigSchema, SourceHost, SourceRegistration, SpaceDeliverPort } from "@actspace/shared";
import { createSubscriptionService } from "../service.js";
import type { SubscriptionSecrets } from "../service-keys.js";

export function fakeSource(kind = "fake", schema: SourceConfigSchema = { account: [], filter: [] }) {
  const hosts: SourceHost[] = [];
  const signals: SourceAbortSignal[] = [];
  const send = vi.fn(async () => "sent" as const);
  const test = vi.fn(async () => ({ ok: true }));
  const start = vi.fn(async (host: SourceHost, signal: SourceAbortSignal) => {
    hosts.push(host); signals.push(signal); host.report({ state: "connected" });
  });
  const registration: SourceRegistration = {
    definition: { kind, displayName: kind, configSchema: schema, supportsReply: true },
    plugin: { kind, configSchema: schema, start, send, test },
  };
  return { registration, hosts, signals, send, test, start, get host() { return hosts.at(-1)!; } };
}

export async function fixture() {
  const dataRoot = await mkdtemp(join(tmpdir(), "space-subscription-"));
  const secretValues = new Map<string, string>();
  const secrets: SubscriptionSecrets = {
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
