import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ServiceSettings } from "@actspace/settings";
import { ModelConnectionsService } from "../model-connections.js";
import { ProviderNetworkService } from "../provider-network.js";

it("records only the latest tested status, ignoring stale results and invalidating changes to the route", async () => {
  const root = await mkdtemp(join(tmpdir(), "model-probe-"));
  let store = await ServiceSettings.open(root, async () => {});
  let status = 200;
  const network = new ProviderNetworkService({
    directFetch: async () => Response.json({ data: [{ id: "relay" }], message: "fixture-private" }, { status }),
  });
  const service = () => new ModelConnectionsService(store, network, store.revision);
  try {
    const draft = { templateId: "custom", apiKey: "fixture-only", protocol: "openai-completions" as const, baseUrl: "https://fixture.invalid/v1" };
    const original = store.revision;
    const result = await service().probe({ kind: "draft", draft });
    expect(result.ok).toBe(true);
    expect(store.revision).toBe(original);
    const stamp = { ok: true, checkedAt: result.checkedAt };
    const created = await service().create({ ...draft, probe: stamp, models: [] });
    if (!created.ok || !created.connectionId) throw Error("missing connection");
    const { connectionId } = created;
    const state = () => service().list().connections.find(c => c.connectionId === connectionId)!.lastConnection;
    expect(state()).toEqual({ status: "available", checkedAt: stamp.checkedAt });
    await store.dispose();
    store = await ServiceSettings.open(root, async () => {});
    await service().update({ connectionId, label: "中转", multiplier: 2 });
    expect(state()).toEqual({ status: "available", checkedAt: stamp.checkedAt });
    const previous = service();
    status = 401;
    const failed = await previous.probe({ kind: "saved", connectionId });
    expect(failed.ok).toBe(false);
    expect(state().status).toBe("available");
    await previous.update({ connectionId, probe: failed });
    expect(state()).toEqual({ status: "unavailable", checkedAt: failed.checkedAt });
    const stale = service();
    await service().update({ connectionId, apiKey: "fixture-replaced", probe: stamp });
    await expect(stale.update({ connectionId, probe: stamp })).rejects.toThrow();
    expect(state()).toEqual({ status: "untested" });
    await service().update({ connectionId, probe: stamp });
    expect(state().status).toBe("available");
    await service().update({ connectionId, proxy: { enabled: true, url: "http://127.0.0.1:7001" } });
    expect(state()).toEqual({ status: "untested" });
    const manual = await service().create({ ...draft, models: [] });
    if (!manual.ok) throw new Error(manual.error.message);
    expect(manual.view.connections.find(c => c.connectionId === manual.connectionId)?.lastConnection).toEqual({ status: "untested" });
    expect((await service().update({ connectionId, probe: { ok: true, checkedAt: "not-a-date" } })).ok).toBe(false);
    await service().update({ connectionId, protocol: "anthropic-messages" });
    await service().update({ connectionId, probe: { ...stamp, resolvedAuth: "bearer" } });
    expect(store.current.models.connections[connectionId].resolvedAuth).toBe("bearer");
    await service().update({ connectionId, apiKey: "fixture-next" });
    expect(store.current.models.connections[connectionId].resolvedAuth).toBeUndefined();
  } finally {
    await network.dispose();
    await store.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it("keeps a relay model's Fast preference across a restart and drops it on reset", async () => {
  const root = await mkdtemp(join(tmpdir(), "model-speed-"));
  let store = await ServiceSettings.open(root, async () => {});
  const network = new ProviderNetworkService({ directFetch: async () => { throw new Error("No probe needed"); } });
  const service = () => new ModelConnectionsService(store, network, store.revision);
  try {
    const created = await service().create({
      templateId: "custom", apiKey: "fixture-only", protocol: "openai-completions", baseUrl: "https://fixture.invalid/v1",
      models: [{ apiModel: "gpt-6.3-astra" }, { apiModel: "relay-alias" }],
    });
    if (!created.ok) throw new Error(created.error.message);
    const models = () => service().list().connections.find(c => c.connectionId === created.connectionId)!.models;
    const gpt = () => models().find(m => m.apiModel === "gpt-6.3-astra")!;
    expect(gpt().effective.speed).toMatchObject({ fast: true, default: "default" });
    await service().updateModel({ key: gpt().key, overrides: { defaultSpeed: "fast" } });
    await store.dispose();
    store = await ServiceSettings.open(root, async () => {});
    expect(gpt().effective.speed?.default).toBe("fast");
    expect(models().find(m => m.apiModel === "relay-alias")!.effective.speed?.fast).toBe(false);
    await service().updateModel({ key: gpt().key, overrides: null });
    expect(gpt().effective.speed?.default).toBe("default");
  } finally {
    await network.dispose();
    await store.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it("offers a management key only on OpenRouter connections, not on relays stored under the same provider id", async () => {
  const root = await mkdtemp(join(tmpdir(), "model-management-key-"));
  const store = await ServiceSettings.open(root, async () => {});
  const network = new ProviderNetworkService({ directFetch: async () => { throw new Error("No probe needed"); } });
  const service = () => new ModelConnectionsService(store, network, store.revision);
  try {
    const relay = await service().create({ templateId: "custom", apiKey: "fixture-only", protocol: "openai-completions", baseUrl: "https://fixture.invalid/v1", models: [] });
    const openrouter = await service().create({ templateId: "openrouter", apiKey: "fixture-only", models: [] });
    if (!relay.ok || !openrouter.ok) throw new Error("missing connection");
    const view = (id: string | undefined) => service().list().connections.find(c => c.connectionId === id)!;
    expect(store.current.models.connections[relay.connectionId!].providerId).toBe("openrouter");
    expect(view(relay.connectionId)).not.toHaveProperty("hasManagementKey");
    expect(view(openrouter.connectionId).hasManagementKey).toBe(false);

    await service().update({ connectionId: relay.connectionId!, managementKey: "fixture-management" });
    await service().update({ connectionId: openrouter.connectionId!, managementKey: "fixture-management" });
    expect(service().settings.hasManagementKey(relay.connectionId!)).toBe(false);
    expect(view(openrouter.connectionId).hasManagementKey).toBe(true);
  } finally {
    await network.dispose();
    await store.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
