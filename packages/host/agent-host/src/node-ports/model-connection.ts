import type { ModelConnectionPort, ResolvedModelConnection } from "@actspace/shared";
import type { ServiceSettingsV4 } from "@actspace/shared/host-protocol";
import type { ServiceSettings } from "@actspace/settings";

export type ModelSettings = Pick<ServiceSettings, "current" | "read" | "prepareModels">;
export function connectionTable({ models }: ServiceSettingsV4, read: (id: string) => string | undefined) {
  const byKey = new Map<string, ResolvedModelConnection>();
  for (const def of Object.values(models.definitions)) {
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
    byKey.set(def.key, entry);
    byKey.set(id + "/" + def.apiModel, entry);
  }
  const bindings = models.taskBindings;
  const main = byKey.get(bindings.defaultChat ?? "");
  return {
    byKey, main,
    resolve(model: string | undefined, routeId?: string) {
      if (routeId === "utility") return byKey.get(bindings.utility ?? "") ?? main;
      if (routeId === "auto-review") return byKey.get(bindings.autoReview ?? "") ?? main;
      if (!model || model === "default") return main;
      return byKey.get(model) ?? (main?.model === model ? main : [...byKey.values()].find(value => value.model === model));
    },
  };
}
export function createHostModelConnectionPort(store: ModelSettings): ModelConnectionPort {
  const current = () => connectionTable(store.current, id => store.read("connection", id));
  return Object.freeze({ resolveDefaultModel: async () => current().main,
    resolveModel: async (model: string | undefined) => model ? current().resolve(model) : undefined });
}
