import type { NodePiAiProvider } from "./llm-adapter.js";

/** CLI 模型连接：`LLM_PROVIDER`、`LLM_API`、`LLM_AUTH_SCHEME`、供应商地址/Key 和 `LLM_PROXY_URL`。 */
export function resolveEnvModelProvider(env: NodeJS.ProcessEnv): NodePiAiProvider {
  const providerId = (env.LLM_PROVIDER ?? "deepseek").toLowerCase();
  const route = env.LLM_API === "openai-responses" || env.LLM_API === "anthropic-messages" ? env.LLM_API : "openai-completions";
  const prefix = providerId.toUpperCase();
  const baseUrl = env[`${prefix}_BASE_URL`] ?? (providerId === "kimi" ? "https://api.moonshot.cn/v1" : providerId === "openrouter" ? "https://openrouter.ai/api/v1" : "https://api.deepseek.com");
  return Object.freeze({ providerId, route, baseUrl, apiKey: env[`${prefix}_API_KEY`], ...(env.LLM_AUTH_SCHEME === "bearer" || env.LLM_AUTH_SCHEME === "x-api-key" ? { authScheme: env.LLM_AUTH_SCHEME } : {}), ...(env.LLM_PROXY_URL === undefined ? {} : { proxyUrl: env.LLM_PROXY_URL }) });
}
