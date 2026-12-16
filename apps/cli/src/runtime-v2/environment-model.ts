import { NodeLlmAdapter } from "@actspace/agent-host/node-ports";
import type { LlmHostPort } from "@actspace/runtime";
import type { ModelConnectionPort, ResolvedModelConnection } from "@actspace/shared";
import type { ServiceSettingsV4 } from "@actspace/shared/host-protocol";

function validEndpoint(value: string, proxy = false): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) return false;
    return url.protocol === "https:" || (url.protocol === "http:" &&
      (proxy || ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)));
  } catch {
    // URL 的解析错误带原始输入，不能交给命令行输出。
    return false;
  }
}

export function environmentModel(
  selected: string, env: NodeJS.ProcessEnv, connections: ServiceSettingsV4["models"]["connections"],
): ResolvedModelConnection | undefined {
  const provider = env.LLM_PROVIDER?.trim() || "deepseek";
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(provider) || Object.hasOwn(connections, provider)) return;
  const api = env.LLM_API?.trim();
  if (api !== "openai-completions" && api !== "openai-responses" && api !== "anthropic-messages") return;
  const prefix = provider.toUpperCase();
  const baseUrl = env[prefix + "_BASE_URL"]?.trim();
  const apiKey = env[prefix + "_API_KEY"]?.trim();
  const authScheme = env.LLM_AUTH_SCHEME?.trim() || undefined;
  const proxyUrl = env.LLM_PROXY_URL?.trim() || undefined;
  if (!baseUrl || !apiKey || !validEndpoint(baseUrl) || (proxyUrl && !validEndpoint(proxyUrl, true))) return;
  if (authScheme !== undefined && authScheme !== "bearer" && authScheme !== "x-api-key") return;
  // 接口模型名本身也可以带斜杠。
  const model = selected.startsWith(provider + "/") ? selected.slice(provider.length + 1) : selected;
  if (!model.trim()) return;
  return Object.freeze({ provider, api, baseUrl, model, apiKey, authScheme, proxyUrl });
}

export function environmentModelPort(entry: ResolvedModelConnection, stored: ModelConnectionPort): ModelConnectionPort {
  return Object.freeze({
    resolveDefaultModel: async () => entry,
    resolveModel: async (name: string, connectionId?: string) => {
      if (name === entry.model || name === entry.provider + "/" + entry.model) {
        return !connectionId || connectionId === entry.provider ? entry : undefined;
      }
      return stored.resolveModel?.(name, connectionId);
    },
  });
}

export function environmentLlmPort(
  entry: ResolvedModelConnection, readArtifact: ConstructorParameters<typeof NodeLlmAdapter>[0]["readArtifact"],
): LlmHostPort {
  const { model, provider, api, baseUrl, authScheme, proxyUrl } = entry;
  const adapter = new NodeLlmAdapter({
    mock: false, model, readArtifact, provider: { providerId: provider, route: api, baseUrl, authScheme, proxyUrl },
  });
  const routes = ["default", "utility", "auto-review"].map(routeId => ({
    routeId, providerId: provider, modelPattern: "*", credentialRef: "environment", defaults: {}, adapter,
  }));
  // 请求级凭据解析器让 LLM 服务在记录事件前就能脱敏。路由和适配器均不持有密钥。
  const credentials = { resolve: async (ref: string) => ref === "environment" ? { apiKey: entry.apiKey, baseUrl, proxyUrl } : {} };
  return Object.freeze({ routes: Object.freeze(routes), credentials });
}
