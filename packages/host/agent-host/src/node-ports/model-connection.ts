import type { ModelConnectionPort, ResolvedModelConnection } from "@actspace/shared";
import { resolveEnvModelProvider } from "./env-model-provider.js";
import { resolveAuthScheme } from "./llm-adapter.js";
import type { HostConfig } from "../config.js";

/** 独立 Host 的默认连接；每次评估时读取环境，不保存凭据。 */
export function createEnvModelConnectionPort(env: NodeJS.ProcessEnv = process.env): ModelConnectionPort {
  const resolveModel = async (model: string | undefined): Promise<ResolvedModelConnection | undefined> => {
    const provider = resolveEnvModelProvider(env);
    // Environment-only Hosts have no model catalogue; only claim the configured model.
    if (!model?.trim() || model !== env.LLM_MODEL || !provider.apiKey?.trim()) return undefined;
    return { model, provider: provider.providerId, api: provider.route, baseUrl: provider.baseUrl, apiKey: provider.apiKey, ...(provider.authScheme ? { authScheme: provider.authScheme } : {}), ...(provider.proxyUrl ? { proxyUrl: provider.proxyUrl } : {}) };
  };
  return Object.freeze({ resolveDefaultModel: () => resolveModel(env.LLM_MODEL), resolveModel });
}

/** 配置型 Host 和 HostModelRouter 共用默认模型、供应商配置及 Key 环境变量。 */
export function createHostModelConnectionPort(config: Pick<HostConfig, "providers" | "defaultModel">, env: NodeJS.ProcessEnv = process.env): ModelConnectionPort {
  const resolveModel = async (requested: string | undefined): Promise<ResolvedModelConnection | undefined> => {
    if (!requested) return undefined;
    const providers = [...config.providers].sort((a, b) => Number(config.defaultModel?.startsWith(`${b.id}/`) ?? false) - Number(config.defaultModel?.startsWith(`${a.id}/`) ?? false));
    for (const provider of providers) {
      const model = requested.startsWith(`${provider.id}/`) ? requested.slice(provider.id.length + 1) : requested;
      const apiKey = env[provider.keyEnv], authScheme = resolveAuthScheme(provider, env);
      if (!provider.models.includes(model) || !apiKey?.trim()) continue;
      return { model, provider: provider.id, api: provider.type, baseUrl: provider.baseUrl, apiKey, ...(authScheme === undefined ? {} : { authScheme }), ...(env.LLM_PROXY_URL ? { proxyUrl: env.LLM_PROXY_URL } : {}) };
    }
    return undefined;
  };
  return Object.freeze({ resolveDefaultModel: () => resolveModel(config.defaultModel), resolveModel });
}
