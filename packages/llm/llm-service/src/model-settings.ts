import { applyEffectiveToDefinition, capabilityMatchesPurpose, providerFactsOf, resolveEffectiveModel, templateForConnection,
  type LlmProviderId, type ModelPurpose, type SettingsV4Models, type SettingsV4ModelsPatch } from "@actspace/shared";
import { BUILTIN_MODEL_CATALOG } from "@actspace/shared/model-catalog-data";
import { mergeModels, type ServiceSettings } from "@actspace/settings";

/** Definitions with the four-layer effective values (user override > provider facts > catalog) applied. Shared by the settings view and the Host request path. */
export function effectiveModelDefinitions(models: SettingsV4Models, catalog = BUILTIN_MODEL_CATALOG): SettingsV4Models["definitions"] {
  const definitions = { ...models.definitions };
  for (const def of Object.values(definitions)) {
    if (!def) continue;
    const id = models.installed[def.key]?.connectionId;
    const connection = id && models.connections[id];
    if (!connection) continue;
    const protocol = connection.protocol ?? def.api;
    const effective = resolveEffectiveModel({ apiModel: def.apiModel, protocol, catalog,
      catalogProvider: templateForConnection(connection).catalogProvider, providerFacts: providerFactsOf(def),
      overrides: models.overrides?.[def.key], multiplier: connection.defaultPricingMultiplier ?? 1 });
    definitions[def.key] = applyEffectiveToDefinition(def, effective, protocol);
  }
  return definitions;
}

export class ModelSettingsView {
  constructor(private readonly store: ServiceSettings, private readonly revision?: string) {}
  get models() { return this.store.current.models; }
  catalog() { return this.store.modelCatalog; }
  getModelSnapshot() { return { definitions: effectiveModelDefinitions(this.models, this.catalog()) }; }
  usable(purpose: ModelPurpose) {
    return Object.values(this.getModelSnapshot().definitions).flatMap(def => {
      if (!def) return [];
      // A manually added text endpoint has no catalogue proof of tool support.
      // Keep it selectable with its actual "unknown" flag, never an explicit "unsupported".
      const manual = purpose === "chat" && def.source === "custom" && def.capabilities.toolUse === "unknown"
        && def.capabilities.input.includes("text");
      if (!manual && !capabilityMatchesPurpose(def, purpose)) return [];
      const installed = this.models.installed[def.key];
      const connectionId = installed?.connectionId;
      if (!installed?.enabled || !connectionId || !this.hasConnectionKey(connectionId)) return [];
      const connection = this.models.connections[connectionId];
      if (!connection?.enabled || !connection.baseUrl) return [];
      const { key, label, provider, apiModel, contextWindow, thinkingDefault, capabilities, pricing } = def;
      return [{ key, label, provider, apiModel, connectionId, connectionLabel: connection.displayName ?? connectionId,
        contextWindow, thinkingDefault, capabilities, ...(pricing ? { pricing } : {}) }];
    });
  }
  hasConnectionKey(id: string, _provider?: LlmProviderId) { return !!this.store.read("connection", id); }
  hasManagementKey(id: string) { return !!this.store.read("management", id); }
  getConnectionRuntimeConfig(_provider: LlmProviderId, id: string, management = false) {
    const connection = this.models.connections[id];
    const apiKey = this.store.read(management ? "management" : "connection", id);
    if (!apiKey || !connection?.baseUrl) return { code: "api_key_missing", message: "未配置模型连接。" } as const;
    const proxy = connection.proxy;
    return { apiKey, baseUrl: connection.baseUrl, ...(proxy.enabled && proxy.url ? { transport: { proxyUrl: proxy.url } } : {}) } as const;
  }
  async applyModelsChange(change: (models: SettingsV4Models) => SettingsV4ModelsPatch,
    secret?: { connectionId: string; providerId: LlmProviderId; apiKey?: string | null; managementKey?: string | null }) {
    if (!this.revision) throw new Error("设置版本缺失。");
    const secrets: Record<string, string | null> = {};
    if (secret?.apiKey !== undefined) secrets["connection:" + secret.connectionId] = secret.apiKey;
    if (secret?.managementKey !== undefined || secret?.apiKey === null) secrets["management:" + secret.connectionId] = secret.managementKey ?? null;
    await this.store.commit(this.revision, ["models"], ({ settings }) => {
      const patch = change(settings.models);
      mergeModels(settings, patch);
      const models = settings.models;
      if (patch.installed && !models.taskBindings.defaultChat) {
        models.taskBindings.defaultChat = Object.values(models.definitions).find(d => d && models.installed[d.key]?.enabled)?.key ?? null;
      }
    }, secrets);
  }
}
