import type { NodePiAiProvider } from "./llm-adapter.js";

/** The CLI's model connection: `LLM_PROVIDER`, `LLM_API`, `<PROVIDER>_BASE_URL`, `<PROVIDER>_API_KEY`, `LLM_PROXY_URL`. */
export function resolveEnvModelProvider(env: NodeJS.ProcessEnv): NodePiAiProvider {
  const providerId = (env.LLM_PROVIDER ?? "deepseek").toLowerCase();
  const route = env.LLM_API === "openai-responses" || env.LLM_API === "anthropic-messages" ? env.LLM_API : "openai-completions";
  const prefix = providerId.toUpperCase();
  const baseUrl = env[`${prefix}_BASE_URL`] ?? (providerId === "kimi" ? "https://api.moonshot.cn/v1" : providerId === "openrouter" ? "https://openrouter.ai/api/v1" : "https://api.deepseek.com");
  return Object.freeze({ providerId, route, baseUrl, apiKey: env[`${prefix}_API_KEY`], ...(env.LLM_PROXY_URL === undefined ? {} : { proxyUrl: env.LLM_PROXY_URL }) });
}
