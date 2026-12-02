import { afterEach, expect, it, vi } from "vitest";
import type { LlmAdapterDispatchInput } from "@actspace/llm-service";
import { createEnvModelConnectionPort, createHostModelConnectionPort } from "../model-connection.js";
import { resolveEnvModelProvider } from "../env-model-provider.js";
import { NodeLlmAdapter } from "../llm-adapter.js";
import { HostModelRouter } from "../model-router.js";
import type { HostConfig } from "../../config.js";

afterEach(() => vi.unstubAllGlobals());

it.each([["bearer", false], ["x-api-key", false], ["bearer", true]] as const)("%s 鉴权同时用于连接端口和实际 Anthropic 请求（配置路由：%s）", async (authScheme, configured) => {
  const env = { LLM_PROVIDER: "custom", LLM_MODEL: "claude-sonnet-5", LLM_API: "anthropic-messages", LLM_AUTH_SCHEME: authScheme, CUSTOM_API_KEY: "relay-secret", CUSTOM_BASE_URL: "https://relay.example" };
  const config = { defaultModel: `custom/${env.LLM_MODEL}`, providers: [{ id: "custom", type: "anthropic-messages", baseUrl: env.CUSTOM_BASE_URL, keyEnv: "CUSTOM_API_KEY", models: [env.LLM_MODEL] }] } as HostConfig;
  const connection = await (configured ? createHostModelConnectionPort(config, env) : createEnvModelConnectionPort(env)).resolveDefaultModel();
  expect(connection?.authScheme).toBe(authScheme);
  const seen: Headers[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
    seen.push(new Headers(init?.headers));
    return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "fixture" } }), { status: 400, headers: { "content-type": "application/json" } });
  }));
  const readArtifact = async (): Promise<never> => { throw new Error("unused"); };
  const adapter = configured ? new HostModelRouter(config, { env, readArtifact }) : new NodeLlmAdapter({ mock: false, provider: resolveEnvModelProvider(env), readArtifact });
  try {
    const input = { request: { requestId: "r", sessionId: "s", routeId: "custom", model: configured ? "default" : env.LLM_MODEL, messages: [{ role: "user", content: "hi" }], tools: [], options: { maxTokens: 16 } }, credential: { apiKey: connection!.apiKey }, signal: new AbortController().signal } as LlmAdapterDispatchInput;
    for await (const _event of await adapter.dispatch(input)) { /* 消费真实 SDK 的流。 */ }
    expect(seen).toHaveLength(1);
    expect(seen[0]!.get(authScheme === "bearer" ? "authorization" : "x-api-key")).toBe(authScheme === "bearer" ? "Bearer relay-secret" : "relay-secret");
    expect(seen[0]!.has(authScheme === "bearer" ? "x-api-key" : "authorization")).toBe(false);
  } finally { await adapter.dispose(); }
});
