import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SUBSCRIPTION_SERVICE_ID, type SourceRegistration } from "@actspace/shared";
import { createSubscriptionService } from "@actspace/subscription";
import { apply } from "../plugin.js";
import { FeishuSource, type FeishuConnection, type FeishuMessage } from "../service.js";

/** The real subscription service with the real Feishu definition (registered through the plugin) and a fake connection. */
async function setup() {
  const dataRoot = await mkdtemp(join(tmpdir(), "feishu-channel-"));
  const secrets = new Map<string, string>();
  const deliver = vi.fn(async () => ({ messageId: "m", delivered: [{ kind: "coordinator" as const }], at: "2026-12-05T00:00:00Z" }));
  const service = createSubscriptionService({ dataRoot, secrets: { transact: <T>(write: () => Promise<T>) => write(), readConfig: async () => undefined, writeConfig: async () => {}, afterCommit: (fn: () => void) => fn(), onAbort: () => {}, get: async id => secrets.get(id), set: async (id, value) => { secrets.set(id, value); }, delete: async id => { secrets.delete(id); } }, space: { deliver } });
  let handler!: (event: FeishuMessage) => Promise<void>;
  const connection: FeishuConnection = {
    botId: async () => "bot", botName: async () => "助手", chats: async () => [],
    start: async (h, report) => { handler = h; report(true); }, close: () => {}, reply: async () => "sent",
  };
  const registered: SourceRegistration[] = [];
  const effects: (() => void)[] = [];
  const ctx = {
    effect: (fn: () => unknown) => { const cleanup = fn(); if (typeof cleanup === "function") effects.push(cleanup as () => void); },
    get: (id: string) => id === SUBSCRIPTION_SERVICE_ID ? { registerSource: (registration: SourceRegistration) => { registered.push(registration); return service.registerSource({ definition: registration.definition, plugin: new FeishuSource(() => connection) }); } } : undefined,
    provide: () => {},
  };
  apply(ctx as never);
  await service.open();
  return {
    dataRoot, service, deliver, registered,
    handler: () => handler,
    journal: (spaceId: string) => readFile(join(dataRoot, `spaces/${spaceId}/events.jsonl`), "utf8").catch(() => ""),
    cleanup: async () => { for (const off of effects) off(); await service.dispose(); await rm(dataRoot, { recursive: true, force: true }); },
  };
}
const message = (id: string, chat: string, type: "group" | "p2p"): FeishuMessage => ({
  sender: { sender_type: "user", sender_id: { open_id: "human" } },
  message: { message_id: id, chat_id: chat, chat_type: type, create_time: "1700000000000", message_type: "text", content: '{"text":"hello"}', mentions: type === "group" ? [{ id: { open_id: "bot" } }] : undefined },
});
let current: Awaited<ReturnType<typeof setup>> | undefined;
afterEach(async () => { await current?.cleanup(); current = undefined; });

describe("Feishu channel routing end to end", () => {
  it("registers the definition the channel page needs", async () => {
    current = await setup();
    const { definition } = current.registered[0]!;
    expect(definition.channel).toEqual({ nameFrom: "appId", route: { label: "群", field: "chats", targets: "source" } });
    expect(definition.configSchema.filter.map(field => field.key)).toEqual(["senders"]);
  });

  it("a group message lands in exactly one Space: the routed group in its Space, other groups and private chats in the default Space", async () => {
    const f = current = await setup();
    const channel = await f.service.saveChannel({ kind: "feishu", config: { appId: "cli_a1b2c3d4e5" }, secret: "s", spaceId: "spc_default", routes: { chat_vip: "spc_vip" } });
    expect(channel.name).toBe("飞书 · cli_a1b2");
    await vi.waitFor(() => expect(f.handler()).toBeTypeOf("function"));
    await f.handler()(message("m_vip", "chat_vip", "group"));
    await f.handler()(message("m_other", "chat_other", "group"));
    await f.handler()(message("m_private", "p2p_chat", "p2p"));
    await f.service.flushPending();
    const [vip, def] = [await f.journal("spc_vip"), await f.journal("spc_default")];
    expect(vip).toContain("m_vip"); expect(vip).not.toContain("m_other"); expect(vip).not.toContain("m_private");
    expect(def).toContain("m_other"); expect(def).toContain("m_private"); expect(def).not.toContain("m_vip");
    for (const id of ["m_vip", "m_other", "m_private"]) expect((vip + def).split(id).length - 1).toBeGreaterThan(0);
    // Each message was delivered once, to one Space.
    const deliveries = f.deliver.mock.calls.map(call => call as unknown as [{ spaceId: string; event: { id: string } }]).map(([request]) => `${request.event.id}@${request.spaceId}`).sort();
    expect(deliveries).toEqual(["m_other@spc_default", "m_private@spc_default", "m_vip@spc_vip"]);
  });

  it("takes the group back to the default Space when the route is removed", async () => {
    const f = current = await setup();
    const channel = await f.service.saveChannel({ kind: "feishu", config: { appId: "cli_a1b2c3d4e5" }, secret: "s", spaceId: "spc_default", routes: { chat_vip: "spc_vip" } });
    await vi.waitFor(() => expect(f.handler()).toBeTypeOf("function"));
    await f.service.saveChannel({ id: channel.id, kind: "feishu", config: { appId: "cli_a1b2c3d4e5" }, spaceId: "spc_default" });
    await f.handler()(message("m_vip", "chat_vip", "group"));
    await f.service.flushPending();
    expect(await f.journal("spc_default")).toContain("m_vip");
    expect(await f.journal("spc_vip")).toBe("");
  });
});
