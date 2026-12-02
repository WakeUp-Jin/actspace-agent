import { describe, expect, it } from "vitest";
import { resolveEnvModelProvider } from "../node-ports/env-model-provider.js";

describe("resolveEnvModelProvider", () => {
  it("reads the provider, route, base URL, key and proxy from the environment", () => {
    expect(resolveEnvModelProvider({ LLM_PROVIDER: "OpenRouter", OPENROUTER_API_KEY: "sk-or", LLM_PROXY_URL: "http://127.0.0.1:7897" })).toEqual({
      providerId: "openrouter", route: "openai-completions", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or", proxyUrl: "http://127.0.0.1:7897",
    });
  });

  it("defaults to DeepSeek and honours an explicit route and base URL", () => {
    expect(resolveEnvModelProvider({})).toMatchObject({ providerId: "deepseek", route: "openai-completions", baseUrl: "https://api.deepseek.com" });
    expect(resolveEnvModelProvider({ LLM_PROVIDER: "kimi", LLM_API: "openai-responses", KIMI_BASE_URL: "http://localhost:1/v1" })).toMatchObject({ route: "openai-responses", baseUrl: "http://localhost:1/v1" });
  });
});
