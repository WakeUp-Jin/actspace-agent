import { isProviderId, type ModelApi, type ModelKey } from "@actspace/shared";
import { HostRequestError, isRecord, type ServiceSettingsV4 } from "@actspace/shared/host-protocol";
import { type ServiceSettings, validateEndpoint } from "./store.js";

export type AddModels = { id: string; type: ModelApi; baseUrl: string; models: string[]; authScheme?: "bearer" | "x-api-key"; key?: string; makeDefault?: boolean };
export function validateModels(input: unknown): asserts input is AddModels {
  if (!isRecord(input) || typeof input.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(input.id)
    || !["openai-completions", "openai-responses", "anthropic-messages"].includes(String(input.type))
    || typeof input.baseUrl !== "string" || !Array.isArray(input.models) || !input.models.length
    || input.models.some(m => typeof m !== "string" || !m.trim() || m.length > 200 || m.trim() !== m || m.includes("\0"))
    || (input.makeDefault !== undefined && typeof input.makeDefault !== "boolean")) throw new HostRequestError("Invalid model connection");
  if (input.authScheme !== undefined && (input.type !== "anthropic-messages" || !["bearer", "x-api-key"].includes(String(input.authScheme)))) throw new HostRequestError("Invalid authScheme");
  if (input.key !== undefined && (typeof input.key !== "string" || !input.key.trim() || /[\r\n]/.test(input.key))) throw new HostRequestError("A key must be a single non-empty line");
  validateEndpoint(input.baseUrl);
}
/** The connection and API name, not a display label, identify an installation. */
export function installationKey(models: ServiceSettingsV4["models"], id: string, apiModel: string): ModelKey {
  for (const definition of Object.values(models.definitions)) {
    if (definition?.apiModel === apiModel && models.installed[definition.key]?.connectionId === id) return definition.key;
  }
  const provider = models.connections[id].providerId;
  return `${provider}:connection/${encodeURIComponent(id)}/${encodeURIComponent(apiModel)}`;
}

type Published = { id: string; models: readonly string[]; modelKeys?: readonly string[] };
export function resolvePublishedModel(providers: readonly Published[], model: string, connectionId?: string): string | undefined {
  for (const p of providers) {
    if (connectionId !== undefined && connectionId !== p.id) continue;
    for (const [i, name] of p.models.entries()) {
      const route = p.id + "/" + name;
      const key = p.modelKeys?.[i];
      if (model === key || model === route || (connectionId === p.id && model === name)) return key ?? route;
    }
  }
}

export function addModels(store: ServiceSettings, input: AddModels, revision: string) {
  validateModels(input);
  const { id, type, baseUrl, models, key } = input;
  return store.commit(revision, ["models"], ({ settings }) => {
    const target = settings.models;
    if (!key && !store.read("connection", id)) throw new HostRequestError("No key for " + id + ". Use --key-stdin.");
    const existing = target.connections[id];
    const provider = existing?.providerId ?? (isProviderId(id) ? id : "openrouter");
    const authMode = type === "anthropic-messages" ? input.authScheme ?? existing?.authMode : undefined;
    const changed = !existing || key !== undefined || existing.baseUrl !== baseUrl || existing.protocol !== type || existing.authMode !== authMode;
    target.connections[id] = {
      ...(existing ?? { proxy: { enabled: false, url: null }, defaultPricingMultiplier: 1 }),
      enabled: true, baseUrl, connectionId: id, providerId: provider, protocol: type, authMode,
      lastConnection: changed ? { status: "untested" } : existing.lastConnection,
      resolvedAuth: changed ? undefined : existing.resolvedAuth,
      defaultModel: input.makeDefault ? models[0] : existing?.defaultModel ?? models[0],
    };
    for (const model of models) {
      const name = installationKey(target, id, model);
      target.definitions[name] = {
        label: model, source: "custom", contextWindow: null, maxTokens: null, thinkingDefault: false,
        capabilities: { input: ["text"], toolUse: "unknown", reasoning: false, thinkingToggle: false },
        ...target.definitions[name], key: name, provider, api: type, apiModel: model,
      };
      target.installed[name] = { addedAt: new Date().toISOString(), ...target.installed[name], connectionId: id, enabled: true };
      if (!target.taskBindings.defaultChat || (input.makeDefault && model === models[0])) target.taskBindings.defaultChat = name;
    }
  }, key === undefined ? {} : { ["connection:" + id]: key });
}

/** Public routing metadata only. Credential values never enter this projection. */
export function modelConfig({ models }: ServiceSettingsV4) {
  const providers = [];
  let defaultModel: string | undefined;
  for (const connection of Object.values(models.connections)) {
    if (!connection.enabled || !connection.baseUrl) continue;
    const id = connection.connectionId, names: string[] = [], modelKeys: string[] = [];
    for (const definition of Object.values(models.definitions)) {
      if (!definition) continue;
      const instance = models.installed[definition.key];
      if (instance?.connectionId !== id || !instance.enabled) continue;
      if (!names.includes(definition.apiModel)) {
        names.push(definition.apiModel);
        modelKeys.push(definition.key);
      }
      if (models.taskBindings.defaultChat === definition.key) defaultModel = id + "/" + definition.apiModel;
    }
    const authScheme = connection.authMode === "auto" ? connection.resolvedAuth : connection.authMode;
    if (names.length) providers.push({ id, models: names, modelKeys, type: connection.protocol ?? "openai-completions", baseUrl: connection.baseUrl, ...(authScheme ? { authScheme } : {}) });
  }
  return { providers, defaultModel };
}
