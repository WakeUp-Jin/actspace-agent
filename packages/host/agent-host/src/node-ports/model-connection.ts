import type { ModelConnectionPort, ResolvedModelConnection } from "@actspace/shared";
import { resolveEnvModelProvider } from "./env-model-provider.js";
import type { HostConfig } from "../config.js";

/** 独立 Host 的默认连接；每次评估时读取环境，不保存凭据。 */
export function createEnvModelConnectionPort(env: NodeJS.ProcessEnv = process.env): ModelConnectionPort {
  return Object.freeze({ resolveDefaultModel: async (): Promise<ResolvedModelConnection | undefined> => {
    const provider = resolveEnvModelProvider(env);
    const model = env.LLM_MODEL;
    if (!model?.trim() || !provider.apiKey?.trim()) return undefined;
    return { model, provider: provider.providerId, api: provider.route, baseUrl: provider.baseUrl, apiKey: provider.apiKey, ...(provider.authScheme ? { authScheme: provider.authScheme } : {}), ...(provider.proxyUrl ? { proxyUrl: provider.proxyUrl } : {}) };
  } });
}

/** 配置型 Host 和 HostModelRouter 共用默认模型、供应商配置及 Key 环境变量。 */
export function createHostModelConnectionPort(config: Pick<HostConfig, "providers" | "defaultModel">, env: NodeJS.ProcessEnv = process.env): ModelConnectionPort {
  return Object.freeze({ resolveDefaultModel: async (): Promise<ResolvedModelConnection | undefined> => {
    const defaultModel = config.defaultModel;
    if (defaultModel === undefined) return undefined;
    const provider = config.providers.find(item => defaultModel.startsWith(`${item.id}/`));
    if (!provider) return undefined;
    const model = defaultModel.slice(provider.id.length + 1);
    const apiKey = env[provider.keyEnv];
    if (!provider.models.includes(model) || !apiKey?.trim()) return undefined;
    return { model, provider: provider.id, api: provider.type, baseUrl: provider.baseUrl, apiKey, ...(env.LLM_AUTH_SCHEME === "bearer" || env.LLM_AUTH_SCHEME === "x-api-key" ? { authScheme: env.LLM_AUTH_SCHEME } : {}), ...(env.LLM_PROXY_URL ? { proxyUrl: env.LLM_PROXY_URL } : {}) };
  } });
}
