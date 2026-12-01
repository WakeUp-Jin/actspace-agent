import { expect, it } from "vitest";
import { createDesktopModelConnectionPort, type DesktopRuntimeModelResolution } from "../model-port";

it("评估默认模型沿用应用解析后的连接，并及时反映连接失效", async () => {
  let resolution: DesktopRuntimeModelResolution = { ok: true, model: { key: "custom:fixture", definition: { api: "openai-responses", provider: "custom", apiModel: "api-model", contextWindow: 10000 }, providerRuntime: { apiKey: "secret", baseUrl: "https://example.invalid", transport: { proxyUrl: "http://localhost:7897" } } } };
  const port = createDesktopModelConnectionPort({ resolveMainModel: () => resolution });
  expect(await port.resolveDefaultModel()).toEqual({ model: "api-model", provider: "custom", api: "openai-responses", apiKey: "secret", baseUrl: "https://example.invalid", proxyUrl: "http://localhost:7897" });
  resolution = { ok: true, model: { ...resolution.model, definition: { ...resolution.model.definition, api: "anthropic-messages" }, providerRuntime: { ...resolution.model.providerRuntime, authScheme: "bearer" } } };
  expect(await port.resolveDefaultModel()).toMatchObject({ api: "anthropic-messages", authScheme: "bearer", apiKey: "secret" });
  resolution = { ok: false, message: "没有可用连接" };
  expect(await port.resolveDefaultModel()).toBeUndefined();
});
