import { afterEach, expect, it, vi } from "vitest";
import type { LlmAdapterDispatchInput } from "@actspace/llm-service";
import { createHostModelConnectionPort } from "../model-connection.js";
import { fixture } from "./model-settings.js";
import { HostModelRouter } from "../model-router.js";

afterEach(() => vi.unstubAllGlobals());

it.each(["bearer", "x-api-key"] as const)("%s 鉴权同时用于连接端口和实际 Anthropic 请求", async authScheme => {
  const config = await fixture({ id: "relay", type: "anthropic-messages", baseUrl: "https://relay.example",
    models: ["claude-sonnet-5"], authScheme, key: "relay-secret" });
  const connection = await createHostModelConnectionPort(config).resolveDefaultModel();
  expect(connection?.authScheme).toBe(authScheme);
  const seen: Headers[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
    seen.push(new Headers(init?.headers));
    return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "fixture" } }), { status: 400, headers: { "content-type": "application/json" } });
  }));
  const readArtifact = async (): Promise<never> => { throw new Error("unused"); };
  const adapter = new HostModelRouter(config, { readArtifact });
  try {
    const input = { request: { requestId: "r", sessionId: "s", routeId: "custom", model: "default", messages: [{ role: "user", content: "hi" }], tools: [], options: { maxTokens: 16 } }, credential: { apiKey: connection!.apiKey }, signal: new AbortController().signal } as LlmAdapterDispatchInput;
    for await (const _event of await adapter.dispatch(input)) { /* 消费真实 SDK 的流。 */ }
    expect(seen).toHaveLength(1);
    expect(seen[0]!.get(authScheme === "bearer" ? "authorization" : "x-api-key")).toBe(authScheme === "bearer" ? "Bearer relay-secret" : "relay-secret");
    expect(seen[0]!.has(authScheme === "bearer" ? "x-api-key" : "authorization")).toBe(false);
  } finally { await adapter.dispose(); }
});
