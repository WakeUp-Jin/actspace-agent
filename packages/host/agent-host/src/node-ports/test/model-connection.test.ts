import { expect, it } from "vitest";
import { createEnvModelConnectionPort, createHostModelConnectionPort } from "../model-connection.js";

it("独立 Host 每次读取默认模型、协议和当前凭据", async () => {
  const env = { LLM_MODEL: "fixture", LLM_PROVIDER: "custom", LLM_API: "anthropic-messages", LLM_AUTH_SCHEME: "bearer", CUSTOM_BASE_URL: "https://example.invalid", CUSTOM_API_KEY: "first", LLM_PROXY_URL: "http://localhost:7897" };
  const port = createEnvModelConnectionPort(env);
  expect(await port.resolveDefaultModel()).toEqual({ model: "fixture", provider: "custom", api: "anthropic-messages", authScheme: "bearer", baseUrl: env.CUSTOM_BASE_URL, apiKey: "first", proxyUrl: env.LLM_PROXY_URL });
  env.CUSTOM_API_KEY = "second";
  expect((await port.resolveDefaultModel())?.apiKey).toBe("second");
  env.CUSTOM_API_KEY = ""; expect(await port.resolveDefaultModel()).toBeUndefined();
  expect(await createEnvModelConnectionPort({}).resolveDefaultModel()).toBeUndefined();
});
it("配置型 Host 和模型路由选同一模型连接", async () => {
  const config = { defaultModel: "fixture/model", providers: [{ id: "fixture", type: "openai-responses" as const, baseUrl: "https://example.invalid", keyEnv: "FIXTURE_KEY", models: ["model"] }] };
  const env = { FIXTURE_KEY: "first" }; const port = createHostModelConnectionPort(config, env);
  expect(await port.resolveDefaultModel()).toEqual({ model: "model", provider: "fixture", api: "openai-responses", baseUrl: "https://example.invalid", apiKey: "first" });
  env.FIXTURE_KEY = ""; expect(await port.resolveDefaultModel()).toBeUndefined();
});

it("按原会话的 API 模型或供应商/模型取连接，不冒用默认连接", async () => {
  const env = { FIRST_KEY: "first", SECOND_KEY: "second" };
  const port = createHostModelConnectionPort({ defaultModel: "first/shared", providers: [
    { id: "second", type: "anthropic-messages", baseUrl: "https://second.invalid", keyEnv: "SECOND_KEY", models: ["shared", "original"] },
    { id: "first", type: "openai-responses", baseUrl: "https://first.invalid", keyEnv: "FIRST_KEY", models: ["shared"] },
  ] }, env);
  expect(await port.resolveModel?.("shared")).toMatchObject({ provider: "first" });
  expect(await port.resolveModel?.("original")).toMatchObject({ model: "original", provider: "second", apiKey: "second" });
  expect(await port.resolveModel?.("second/shared")).toMatchObject({ model: "shared", provider: "second" });
  expect(await port.resolveModel?.("unknown")).toBeUndefined();
  env.SECOND_KEY = ""; expect(await port.resolveModel?.("original")).toBeUndefined();
  const environment = createEnvModelConnectionPort({ LLM_MODEL: "configured", LLM_PROVIDER: "custom", CUSTOM_API_KEY: "key" });
  expect(await environment.resolveModel?.("configured")).toMatchObject({ model: "configured" });
  expect(await environment.resolveModel?.("other")).toBeUndefined();
});
