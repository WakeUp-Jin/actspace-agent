import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { Registry } from "@actspace/host-methods";
import { ServiceSettings } from "@actspace/settings";
import { modelMethods } from "../host.js";
import { ProviderNetworkService } from "../provider-network.js";

it("registers model operations, rejects stale writes, and reports only the write stage without secrets", async () => {
  const root = await mkdtemp(join(tmpdir(), "model-plugin-"));
  const store = await ServiceSettings.open(root, async () => {});
  const network = new ProviderNetworkService({ directFetch: vi.fn(() => Promise.reject(new Error("unexpected network"))) });
  const operations = new Map<string, Parameters<Registry["add"]>[2]>();
  const publish = vi.fn();
  const remove = modelMethods({ add(name, _, run) { operations.set(name,run); return () => { operations.delete(name); }; }, publish }, store, network);
  const call = (name: string, input: Record<string,unknown>) => operations.get("modelConnections." + name)!(input,
    { connectionId:"test", deviceId:"device", onClose:vi.fn(), afterReply:vi.fn() });
  try {
    expect(operations.size).toBe(13);
    const draft = { templateId:"custom", apiKey:"relay-fixture", protocol:"anthropic-messages", baseUrl:"https://fixture.invalid", resolvedAuth:"x-api-key", models:[{apiModel:"a"}] };
    const revision = store.revision;
    const created = await call("create",{ ...draft, expectedRevision: revision });
    expect(created).toMatchObject({ok:true,view:{connections:[{hasApiKey:true,models:[{apiModel:"a"}]}]}});
    expect(JSON.stringify(created)).not.toContain("relay-fixture");
    const id = Object.keys(store.current.models.connections)[0];
    expect(store.read("connection", id)).toBe("relay-fixture");
    await expect(call("update", { connectionId:id, enabled:false, expectedRevision:revision })).rejects.toMatchObject({kind:"CONFLICT"});
    expect(await call("addModels", { connectionId:id, models:[{apiModel:"b"}], expectedRevision:store.revision })).toMatchObject({ok:true});
    const first = store.current.models.taskBindings.defaultChat;
    expect(first).toBeTruthy();
    expect(await call("updatePurposes", { utility:{model:first,thinking:null}, expectedRevision:store.revision })).toMatchObject({ok:true});
    expect(store.current.models.taskBindings.utility).toBe(first);
    expect(await call("applyRemote", { hostId:"target",requestId:"write",expectedRevision:store.revision,
      source:{ kind:"manual",type:"openai-completions",baseUrl:"https://fixture.invalid",model:"remote",key:"manual-fixture" } }))
      .toMatchObject({state:"completed",stage:"write"});
    expect(publish.mock.calls.map(([event]) => event.payload.state)).toEqual(["running","completed"]);
    expect(JSON.stringify(publish.mock.calls)).not.toContain("manual-fixture");
    expect(await call("remove",{connectionId:id,expectedRevision:store.revision})).toMatchObject({ok:true});
    expect(store.read("connection",id)).toBeUndefined();
    expect(Object.keys(store.current.models.connections)).toHaveLength(1);
  } finally {
    remove(); await network.dispose(); await store.dispose(); await rm(root,{recursive:true,force:true});
  }
  expect(operations.size).toBe(0);
});
