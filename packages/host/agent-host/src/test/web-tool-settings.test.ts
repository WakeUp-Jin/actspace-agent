import { DEEP_SEARCH_HOST_PORT_ID } from "@actspace/tool-deep-search";
import { TOOL_POLICY_HOST_PORT_ID, ToolRegistry, ToolRuntime } from "@actspace/tool-runtime";
import { apply as applyWeb, WEB_TOOLS_HOST_PORT_ID } from "@actspace/tool-web";
import type { ServiceSettingsV4 } from "@actspace/shared/host-protocol";
import { afterEach, expect, it, vi } from "vitest";
import { fixture } from "../node-ports/test/model-settings.js";
import { createNodeToolHostServices } from "../node-ports/tool-host-services.js";
import { HostMethodRegistry } from "../rpc.js";
import { registerSettings } from "../settings-methods.js";

afterEach(() => { vi.unstubAllGlobals(); });

async function setup() {
  const settings = await fixture();
  const methods = new HostMethodRegistry(undefined, settings);
  registerSettings(methods, settings);
  const key = (provider: string, apiKey?: string) => methods.resolve(apiKey ? "providers.setKey" : "providers.clearKey")(
    { expectedRevision: settings.revision, provider, ...(apiKey ? { apiKey } : {}) }, { deviceId: "test", connectionId: "test" } as never);
  const update = async (patch: Partial<ServiceSettingsV4["tools"]>) => {
    expect(await settings.update({ namespace: "tools", patch, expectedRevision: settings.revision })).toMatchObject({ ok: true });
  };
  const request = vi.fn(async (_url: string, _init: RequestInit) => Response.json({
    results: [{ title: "test", url: "https://example.com/page", summary: "test" }],
    title: "test", content: "test page",
  }));
  vi.stubGlobal("fetch", request);
  const ports = createNodeToolHostServices({ settings, workspaceRoot: settings.root, tmpRoot: settings.root, readArtifact: vi.fn() });
  const registry = new ToolRegistry(undefined, ports[TOOL_POLICY_HOST_PORT_ID]);
  const runtime = new ToolRuntime({ registry });
  const start = () => applyWeb({ get: id => id === "tools.runtime" ? runtime : id === WEB_TOOLS_HOST_PORT_ID ? ports[id] : undefined });
  const names = () => registry.listDefinitions().map(item => item.name);
  const invoke = (name: string, input: Record<string, string>) =>
    registry.capture(name).executor.execute(input, { signal: new AbortController().signal } as never);
  return { start, key, update, names, invoke, request, deep: ports[DEEP_SEARCH_HOST_PORT_ID] };
}

it("picks up the first search source, rotation and removal without remounting", async () => {
  const web = await setup();
  await web.start();
  await web.key("deepseek", "fixture-first");
  expect(web.names()).toContain("web_search");
  await web.update({ searchProviders: { deepseek: { enabled: true } } });
  expect(web.names()).toContain("web_search");
  expect(await web.invoke("web_search", { query: "test" })).toMatchObject({ status: "completed" });
  await web.key("deepseek", "fixture-second");
  expect(await web.invoke("web", { action: "search", query: "test" })).toMatchObject({ status: "completed" });
  expect(web.request.mock.calls.map(([, init]) => new Headers(init.headers).get("authorization")))
    .toEqual(["Bearer fixture-first", "Bearer fixture-second"]);
  await web.key("deepseek");
  expect(await web.invoke("web_search", { query: "test" })).toMatchObject({ status: "failed", failure: { code: "WEB_SEARCH_NOT_CONFIGURED" } });
  expect(web.names()).toContain("web_search");
  expect(await web.invoke("web", { action: "search", query: "test" })).toMatchObject({ status: "failed" });
  expect(web.request).toHaveBeenCalledTimes(2);
});

it("turning off search stops Chat and deep search, but keeps separately enabled page reading", async () => {
  const web = await setup();
  await web.key("deepseek", "fixture");
  await web.update({ searchProviders: { deepseek: { enabled: true } }, deepseekDeepSearchEnabled: true, deepseekFetchEnabled: true });
  await web.start();
  await web.update({ disabledTools: ["web_search"] });
  expect(web.names()).not.toContain("web_search");
  expect(await web.invoke("web", { action: "search", query: "test" })).toMatchObject({ status: "failed" });
  // The independent deep search switch still lists the tool. Network policy blocks its execution.
  expect(web.deep.available()).toBe(true);
  const deep = await web.deep.createPorts(() => "");
  expect(await deep.deep_search!({ question: "test" }, { signal: new AbortController().signal } as never))
    .toMatchObject({ status: "failed", failure: { code: "DEEP_SEARCH_UNAVAILABLE" } });
  expect(web.request).not.toHaveBeenCalled();
  expect(await web.invoke("web", { action: "open", url: "https://93.184.216.34/test" })).toMatchObject({ status: "completed" });
  expect(web.request.mock.calls.map(([url]) => url)).toEqual(["https://api.deepseek.com/v1/tools/fetch"]);
  await web.update({ disabledTools: [] });
  expect(web.deep.available()).toBe(true);
  expect(web.names()).toContain("web_search");
});

it.each(["deepseek", "zhipu", "tavily", "tinyfish", "exa"])("honors the %s search switch independently", async provider => {
  const web = await setup();
  await web.key(provider, "fixture");
  await web.update({ searchProviders: Object.fromEntries(["deepseek", "zhipu", "tavily", "tinyfish", "exa"].map(id => [id, { enabled: id === provider }])) });
  await web.start();
  expect(web.names()).toContain("web_search");
  await web.update({ searchProviders: { [provider]: { enabled: false } } });
  expect(web.names()).not.toContain("web_search");
  expect(await web.invoke("web", { action: "search", query: "test" })).toMatchObject({ status: "failed" });
  expect(web.request).not.toHaveBeenCalled();
});

it("reads the current page provider setting for each call on the same port", async () => {
  // Inject both page transports. No public DNS or network requests.
  vi.stubEnv("NODE_USE_ENV_PROXY", "1");
  try {
    const web = await setup();
    await web.key("deepseek", "fixture");
    await web.start();
    const url = "https://93.184.216.34/page";
    await web.update({ deepseekFetchEnabled: true });
    expect(await web.invoke("web_fetch", { url })).toMatchObject({ summary: expect.stringContaining("via DeepSeek") });
    await web.update({ deepseekFetchEnabled: false });
    expect(await web.invoke("web_fetch", { url })).toMatchObject({ summary: expect.stringContaining("locally") });
    expect(web.request.mock.calls.map(([target]) => String(target))).toEqual(["https://api.deepseek.com/v1/tools/fetch", url]);
  } finally { vi.unstubAllEnvs(); }
});
