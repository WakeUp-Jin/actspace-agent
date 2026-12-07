import { afterEach, expect, it, vi } from "vitest";
import type { LlmAdapterDispatchInput } from "@actspace/llm-service";
import { createEnvModelConnectionPort, createHostModelConnectionPort } from "../model-connection.js";
import { resolveEnvModelProvider } from "../env-model-provider.js";
import { NodeLlmAdapter, resolveAuthScheme } from "../llm-adapter.js";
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

it("takes the Anthropic auth scheme from the provider first, then LLM_AUTH_SCHEME, then the default", async () => {
  expect(resolveAuthScheme({ authScheme: "bearer" }, { LLM_AUTH_SCHEME: "x-api-key" })).toBe("bearer");
  expect(resolveAuthScheme({}, { LLM_AUTH_SCHEME: "bearer" })).toBe("bearer");
  expect(resolveAuthScheme({}, { LLM_AUTH_SCHEME: "nonsense" })).toBeUndefined();
  expect(resolveAuthScheme({}, {})).toBeUndefined();
  const env = { LLM_AUTH_SCHEME: "x-api-key", RELAY_API_KEY: "relay-secret" };
  const provider = (authScheme?: "bearer") => ({ id: "relay", type: "anthropic-messages" as const, baseUrl: "https://relay.example", keyEnv: "RELAY_API_KEY", models: ["m"], ...(authScheme ? { authScheme } : {}) });
  const connection = async (authScheme?: "bearer") => createHostModelConnectionPort({ providers: [provider(authScheme)], defaultModel: "relay/m" }, env).resolveDefaultModel();
  expect((await connection("bearer"))?.authScheme).toBe("bearer");
  expect((await connection())?.authScheme).toBe("x-api-key");
  // The request itself: the provider's bearer beats the process-level x-api-key.
  const seen: Headers[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
    seen.push(new Headers(init?.headers));
    return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "fixture" } }), { status: 400, headers: { "content-type": "application/json" } });
  }));
  const router = new HostModelRouter({ defaultModel: "relay/m", providers: [provider("bearer")] } as HostConfig, { env, readArtifact: async (): Promise<never> => { throw new Error("unused"); } });
  try {
    const input = { request: { requestId: "r", sessionId: "s", routeId: "relay", model: "default", messages: [{ role: "user", content: "hi" }], tools: [], options: { maxTokens: 16 } }, credential: { apiKey: "relay-secret" }, signal: new AbortController().signal } as unknown as LlmAdapterDispatchInput;
    for await (const _event of await router.dispatch(input)) { /* drain */ }
    expect(seen[0]!.get("authorization")).toBe("Bearer relay-secret");
    expect(seen[0]!.has("x-api-key")).toBe(false);
  } finally { await router.dispose(); }
});
