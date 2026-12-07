import { expect, it, vi } from "vitest";
import { HostModelSources, buildHostModelSources, copyAuthScheme, modelSourceReason, providerIdFromBaseUrl, serverCanReach } from "../remote-hosts/model-sources";

type Row = { connectionId: string; templateId: string; label: string; protocol: string; baseUrl: string; hasApiKey: boolean; enabled: boolean; models: { apiModel: string; label: string; chat?: boolean }[] };
const row = (over: Partial<Row> = {}): Row => ({ connectionId: "c1", templateId: "deepseek", label: "DeepSeek", protocol: "openai-completions", baseUrl: "https://api.deepseek.com", hasApiKey: true, enabled: true, models: [{ apiModel: "deepseek-chat", label: "DeepSeek Chat", chat: true }, { apiModel: "deepseek-reasoner", label: "DeepSeek Reasoner" }], ...over });
const view = (...rows: Row[]) => ({
  purposes: {},
  connections: rows.map(item => ({ ...item, models: item.models.map(model => ({ apiModel: model.apiModel, effective: { label: model.label }, usedBy: model.chat ? ["chat"] : [] })) })),
}) as never;

it("judges which local connections the server can use: subscription, http, loopback and private addresses cannot be selected", () => {
  expect(modelSourceReason({ hasApiKey: false, baseUrl: "https://api.deepseek.com" })).toBe("subscription");
  expect(modelSourceReason({ hasApiKey: true, baseUrl: "http://relay.example.com" })).toBe("unreachable");
  for (const baseUrl of ["https://localhost:8080", "https://127.0.0.1", "https://10.0.0.8", "https://192.168.1.2/v1", "https://172.20.0.1", "https://100.64.1.1", "https://[fd00::1]"]) expect(modelSourceReason({ hasApiKey: true, baseUrl })).toBe("unreachable");
  expect(modelSourceReason({ hasApiKey: true, baseUrl: "https://api.deepseek.com" })).toBeNull();
  expect(serverCanReach("not a url")).toBe(false);
});

it("lists enabled connections only, with the chat model as the default and the reason for the unselectable ones", () => {
  const rows = buildHostModelSources(view(
    row(),
    row({ connectionId: "c2", label: "Off", enabled: false }),
    row({ connectionId: "c3", label: "Plan", hasApiKey: false }),
    row({ connectionId: "c4", label: "Lan", baseUrl: "http://192.168.1.8:8000" }),
    row({ connectionId: "c5", label: "Empty", models: [] }),
  ), () => "openrouter");
  expect(rows.map(item => [item.connectionId, item.selectable, item.reason])).toEqual([["c1", true, null], ["c3", false, "subscription"], ["c4", false, "unreachable"], ["c5", false, null]]);
  expect(rows[0]).toMatchObject({ defaultModel: "deepseek-chat", protocolLabel: expect.any(String), models: [{ id: "deepseek-chat", label: "DeepSeek Chat" }, { id: "deepseek-reasoner", label: "DeepSeek Reasoner" }] });
});

it("keeps a connection with a proxy selectable", () => {
  const rows = buildHostModelSources(view({ ...row(), proxy: { mode: "custom", url: "http://127.0.0.1:7897" } } as Row), () => "openrouter");
  expect(rows[0]).toMatchObject({ selectable: true, reason: null });
});

it("carries over the Anthropic auth scheme only when it is known", () => {
  expect(copyAuthScheme({ authMode: "bearer" } as never)).toBe("bearer");
  expect(copyAuthScheme({ authMode: "x-api-key" } as never)).toBe("x-api-key");
  expect(copyAuthScheme({ authMode: "auto", resolvedAuth: "bearer" } as never)).toBe("bearer");
  expect(copyAuthScheme({ authMode: "auto" } as never)).toBeUndefined();
});

it("derives the server provider id from the Base URL host name", () => {
  expect(providerIdFromBaseUrl("https://api.deepseek.com/v1")).toBe("deepseek");
  expect(providerIdFromBaseUrl("https://api.moonshot.cn")).toBe("moonshot");
  expect(providerIdFromBaseUrl("https://relay.example.co.uk")).toBe("example");
  expect(providerIdFromBaseUrl("https://api.openai.com")).toBe("openai");
  expect(providerIdFromBaseUrl("https://1.2.3.4:8080")).toBe("custom");
  expect(providerIdFromBaseUrl("http://localhost:11434")).toBe("custom");
  expect(providerIdFromBaseUrl("nonsense")).toBe("custom");
});

function sources(connection: Partial<Record<string, unknown>> = {}, runtime: unknown = { provider: "openrouter", protocol: "openai-completions", apiKey: "sk-local", baseUrl: "https://api.deepseek.com", pricingMultiplier: 1 }) {
  const settings = {
    getV4: () => ({ settings: { models: { connections: { c1: { providerId: "deepseek", authMode: "auto", ...connection } } } } }),
    getConnectionRuntimeConfig: vi.fn(() => runtime),
  };
  return { settings, service: new HostModelSources({ settings: settings as never, connections: { list: () => view(row()) } }) };
}

it("resolves a manual source: trimmed, provider id from the Base URL, auth scheme only for Anthropic", () => {
  const { service } = sources();
  expect(service.resolve(null)).toBeNull();
  expect(service.resolve({ kind: "manual", type: "openai-completions", baseUrl: " https://api.deepseek.com/v1 ", authScheme: "bearer", model: " deepseek-chat ", key: " sk-1 " })).toEqual({ providerId: "deepseek", type: "openai-completions", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", key: "sk-1" });
  expect(service.resolve({ kind: "manual", type: "anthropic-messages", baseUrl: "https://relay.example.com", authScheme: "bearer", model: "m", key: "k" })).toMatchObject({ type: "anthropic-messages", authScheme: "bearer" });
  expect(() => service.resolve({ kind: "manual", type: "openai-completions", baseUrl: "https://x.example.com", model: "", key: "k" })).toThrow("都要填");
});

it("resolves a local source in main with the runtime Key and the template id as provider id", () => {
  const { service, settings } = sources();
  expect(service.resolve({ kind: "local", providerId: "deepseek", connectionId: "c1", model: "deepseek-reasoner" })).toEqual({ providerId: "deepseek", type: "openai-completions", baseUrl: "https://api.deepseek.com", model: "deepseek-reasoner", key: "sk-local" });
  expect(settings.getConnectionRuntimeConfig).toHaveBeenCalledWith("deepseek", "c1");
});

it("refuses a local source for an unknown connection, a model that is not there, or an address the server cannot reach", () => {
  const { service } = sources();
  expect(() => service.resolve({ kind: "local", providerId: "deepseek", connectionId: "nope", model: "m" })).toThrow("本机没有这个连接");
  expect(() => service.resolve({ kind: "local", providerId: "deepseek", connectionId: "c1", model: "ghost" })).toThrow("没有这个模型");
  const lan = sources({}, { provider: "deepseek", apiKey: "k", baseUrl: "http://10.0.0.2", pricingMultiplier: 1 });
  expect(() => lan.service.resolve({ kind: "local", providerId: "deepseek", connectionId: "c1", model: "deepseek-chat" })).toThrow("连不到");
  const failed = sources({}, { code: "secret_unavailable", message: "没有 Key" });
  expect(() => failed.service.resolve({ kind: "local", providerId: "deepseek", connectionId: "c1", model: "deepseek-chat" })).toThrow("没有 Key");
});
