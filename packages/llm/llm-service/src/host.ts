import { randomUUID } from "node:crypto";
import { getService, serviceView, type CordisContext } from "@actspace/cordis-adapter";
import { check, choice, install, METHODS, type Registry } from "@actspace/host-methods";
import { addModels, type ServiceSettings } from "@actspace/settings";
import type { HostModelApplyProgress, HostParams } from "@actspace/shared/host-protocol";
import { ModelConnectionsService } from "./model-connections.js";
import { ProviderNetworkService } from "./provider-network.js";

const protocol = choice("openai-completions", "openai-responses", "anthropic-messages");
const proxy = (value: unknown) => check(value, { enabled: "b", url: "nullable" });
const probe = (value: unknown) => check(value, { ok: "b", checkedAt: "s", "resolvedAuth?": choice("x-api-key", "bearer") });
const draft = { templateId: "s", apiKey: "s", "label?": "text", "protocol?": protocol, "baseUrl?": "s", "proxy?": proxy } as const;
const multiplier = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0;
const models = (value: unknown) => Array.isArray(value) && value.every(m => check(m, { apiModel: "s", "providerFacts?": "o", "overrides?": "o" }));
const binding = (v: unknown) => check(v, { model: "nullable", thinking: "nullable" });
const source = (v: unknown) => v === null ||
  check(v, { kind: choice("local"), providerId: "s", connectionId: "s", model: "s" }) ||
  check(v, { kind: choice("manual"), type: protocol, baseUrl: "s", model: "s", key: "s", "authScheme?": choice("bearer", "x-api-key") });

async function applyRemote(store: ServiceSettings, input: HostParams<"modelConnections.applyRemote">,
  publish: (progress: HostModelApplyProgress) => void): Promise<HostModelApplyProgress> {
  const { requestId, expectedRevision, source } = input;
  const start = Date.now();
  const progress = (state: HostModelApplyProgress["state"]): HostModelApplyProgress =>
    ({ requestId, stage: "write", state, elapsedMs: [Date.now() - start] });
  publish(progress("running"));
  let result: HostModelApplyProgress;
  try {
    if (source?.kind === "manual") {
      await addModels(store, { id: "remote-" + randomUUID(), type: source.type, baseUrl: source.baseUrl,
        key: source.key, authScheme: source.authScheme, models: [source.model], makeDefault: true }, expectedRevision);
    } else {
      await store.commit(expectedRevision, ["models"], ({ settings: { models } }) => {
        const match = source && Object.values(models.definitions).find(d => d && d.provider === source.providerId &&
          d.apiModel === source.model && models.installed[d.key]?.enabled && models.installed[d.key]?.connectionId === source.connectionId);
        if (source && (!match || !models.connections[source.connectionId]?.enabled || !store.read("connection", source.connectionId))) {
          throw new Error("模型连接不可用。");
        }
        models.taskBindings.defaultChat = match?.key ?? null;
      });
    }
    result = progress("completed");
  } catch {
    result = { ...progress("failed"), failure: { code: "rejected", message: "写入模型配置失败，请刷新后重试。" } };
  }
  publish(result);
  return result;
}

export const LLM_METHODS_VIEW = serviceView<Registry>(METHODS);

export function modelMethods(registry: Registry, store: ServiceSettings, network: ProviderNetworkService) {
  const service = (revision?: string) => new ModelConnectionsService(store, network, revision);
  return install(registry, on => {
    on("models.listUsable", { purpose: choice("chat", "utility", "vision") }, p => ({ models: service().settings.usable(p.purpose) }));
    on("modelConnections.list", {}, () => service().list());
    on("modelConnections.probe", { kind: choice("saved","draft"), "draft?": v => check(v,draft), "connectionId?": "s" }, p => service().probe(p));
    on("modelConnections.getBalance", { connectionId: "s" }, p => service().getBalance(p));
    on("modelConnections.preview", { apiModel: "s", "connectionId?": "s", "templateId?": "s", "protocol?": protocol,
      "multiplier?": multiplier, "overrides?": "o" }, p => service().preview(p));
    on("modelConnections.create", { ...draft, "multiplier?": multiplier, "resolvedAuth?": choice("x-api-key", "bearer"), "probe?": probe, models },
      ({ expectedRevision, ...p }) => service(expectedRevision).create(p));
    on("modelConnections.update", { connectionId: "s", "label?": "text", "protocol?": protocol, "baseUrl?": "s", "probe?": probe,
      "apiKey?": "text", "proxy?": proxy, "multiplier?": multiplier, "enabled?": "b", "promptCacheMode?": "s", "managementKey?": "nullable" },
      ({ expectedRevision, ...p }) => service(expectedRevision).update(p));
    on("modelConnections.remove", { connectionId: "s" }, p => service(p.expectedRevision).remove(p));
    on("modelConnections.addModels", { connectionId: "s", models }, p => service(p.expectedRevision).addModels(p));
    on("modelConnections.updateModel", { key: "s", overrides: v => v === null || check({ v }, { v: "o" }) }, p => service(p.expectedRevision).updateModel(p));
    on("modelConnections.removeModel", { key: "s" }, p => service(p.expectedRevision).removeModel(p));
    on("modelConnections.updatePurposes", { "chat?": binding, "utility?": binding, "autoReview?": binding, "vision?": binding, "subagent?": binding },
      ({ expectedRevision, ...p }) => service(expectedRevision).updatePurposes(p));
    on("modelConnections.applyRemote", { requestId: "s", hostId: "s", source }, (p, caller) =>
      applyRemote(store, p, payload => registry.publish({ kind: "hostModelProgress", payload }, caller.connectionId)));
  });
}
export function registerModelMethods(ctx: CordisContext, store: ServiceSettings) {
  const registry = getService(ctx, LLM_METHODS_VIEW);
  if (!registry) return;
  ctx.effect?.(() => {
    const network = new ProviderNetworkService();
    const remove = modelMethods(registry, store, network);
    return async () => { remove(); await network.dispose(); };
  }, "llm.methods");
}
