import { isRelayTemplate, templateForConnection, type ModelConnectionPort, type ResolvedModelConnection, type ModelCatalogSnapshot, type ModelPricingBinding } from "@actspace/shared";
import type { ServiceSettingsV4 } from "@actspace/shared/host-protocol";
import type { ServiceSettings } from "@actspace/settings";
import { effectiveModelDefinitions } from "@actspace/llm-service";
import type { PiAiModelFacts } from "@actspace/llm-pi-ai";

export type ModelSettings = Pick<ServiceSettings, "current" | "read" | "prepareModels" | "modelCatalog">;
/** Effective model facts (user override > provider facts > catalog) for one published model. Unknown stays null / undefined. */
export type HostModelFacts = {
  readonly defaultSpeed?: import("@actspace/shared").ModelSpeed;
  readonly modelFacts: PiAiModelFacts;
  readonly pricing: ModelPricingBinding;
};
export function connectionTable({ models }: ServiceSettingsV4, read: (id: string) => string | undefined, catalog?: ModelCatalogSnapshot) {
  const byKey = new Map<string, ResolvedModelConnection>();
  const facts = new Map<ResolvedModelConnection, HostModelFacts>();
  for (const def of Object.values(effectiveModelDefinitions(models, catalog))) {
    if (!def) continue;
    const installed = models.installed[def.key];
    if (!installed?.enabled || !installed.connectionId) continue;
    const id = installed.connectionId;
    const connection = models.connections[id];
    const apiKey = read(id);
    if (!apiKey || !connection?.enabled || !connection.baseUrl) continue;
    const authScheme = connection.authMode === "auto" ? connection.resolvedAuth : connection.authMode;
    const proxyUrl = connection.proxy.enabled ? connection.proxy.url : undefined;
    const entry = Object.freeze({ model: def.apiModel, provider: id, api: connection.protocol ?? def.api, baseUrl: connection.baseUrl,
      apiKey, ...(authScheme ? { authScheme } : {}), ...(proxyUrl ? { proxyUrl } : {}) });
    // 自定义连接的 definition.provider 可能只是旧模型键的兼容前缀。
    const template = templateForConnection(connection);
    facts.set(entry, {
      defaultSpeed: def.capabilities.defaultSpeed,
      pricing: {
        providerId: isRelayTemplate(template) ? id : template.id, connectionId: id, modelKey: def.key, multiplier: def.effective?.multiplier,
        configured: def.effective?.rates ?? undefined, configuredByUser: def.effective?.sources.rates === "user",
        unsupportedBilling: def.effective?.ratesUnsupported,
      },
      modelFacts: {
        contextWindow: def.contextWindow ?? null, maxTokens: def.maxTokens ?? null,
        ...(def.effective?.sources.input === "unknown" ? {} : { input: def.effective?.input ?? def.capabilities.input }),
        ...(def.effective?.thinking ? { reasoning: def.effective.thinking.levels.length > 0 } : {}),
      },
    });
    byKey.set(def.key, entry);
    byKey.set(id + "/" + def.apiModel, entry);
  }
  const bindings = models.taskBindings;
  const main = byKey.get(bindings.defaultChat ?? "");
  return {
    byKey, main,
    factsOf: (entry: ResolvedModelConnection) => facts.get(entry),
    resolve(model: string | undefined, routeId?: string) {
      if (routeId === "utility") return byKey.get(bindings.utility ?? "") ?? main;
      if (routeId === "auto-review") return byKey.get(bindings.autoReview ?? "") ?? main;
      if (!model || model === "default") return main;
      return byKey.get(model) ?? (main?.model === model ? main : [...byKey.values()].find(value => value.model === model));
    },
  };
}
export function createHostModelConnectionPort(store: ModelSettings): ModelConnectionPort {
  const current = () => connectionTable(store.current, id => store.read("connection", id), store.modelCatalog);
  return Object.freeze({ resolveDefaultModel: async () => current().main,
    resolveModel: async (model: string | undefined) => model ? current().resolve(model) : undefined });
}
