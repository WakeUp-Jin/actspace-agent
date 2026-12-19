import { IMAGE_GENERATION_HOST_PORT_ID, apply as applyImages } from "@actspace/tool-image-generation";
import { TOOL_POLICY_HOST_PORT_ID, ToolRegistry, ToolRuntime } from "@actspace/tool-runtime";
import { afterEach, expect, it, vi } from "vitest";
import { fixture } from "../node-ports/test/model-settings.js";
import { createNodeToolHostServices } from "../node-ports/tool-host-services.js";
import { HostMethodRegistry } from "../rpc.js";
import { registerSettings } from "../settings-methods.js";

afterEach(() => { vi.unstubAllGlobals(); });

it("applies settings updates to existing tool and image ports without reopening the Host", async () => {
  const settings = await fixture();
  const methods = new HostMethodRegistry(undefined, settings);
  registerSettings(methods, settings);
  const update = (method: "settings.update" | "settings.updateImageGeneration" | "providers.clearKey", params: object) =>
    methods.resolve(method)({ expectedRevision: settings.revision, ...params }, { deviceId: "test", connectionId: "test" } as never);
  const ports = createNodeToolHostServices({ settings, workspaceRoot: settings.root, tmpRoot: settings.root, readArtifact: vi.fn() });
  const policy = ports[TOOL_POLICY_HOST_PORT_ID];
  const registry = new ToolRegistry(undefined, policy);
  const runtime = new ToolRuntime({ registry });
  const host = ports[IMAGE_GENERATION_HOST_PORT_ID];
  await applyImages({ get: id => id === "tools.runtime" ? runtime : id === IMAGE_GENERATION_HOST_PORT_ID ? host : undefined });
  const names = () => registry.listDefinitions().map(item => item.name);
  expect(names()).toEqual(["generate_image"]);
  const request = vi.fn(async (_url: URL, _init: RequestInit) => new Response(null, { status: 400 }));
  vi.stubGlobal("fetch", request);
  for (const id of ["first", "second"]) {
    const baseUrl = `https://${id}.example/v1`;
    await update("settings.updateImageGeneration", { baseUrl, model: id, apiKey: `fixture-${id}` });
    expect(names()).toEqual(["generate_image"]);
    await registry.capture("generate_image").executor.execute({ prompt: "test" }, { signal: new AbortController().signal } as never);
    const [url, init] = request.mock.lastCall!;
    expect(url.href).toBe(`${baseUrl}/images/generations`);
    expect(init.headers).toMatchObject({ Authorization: `Bearer fixture-${id}` });
    expect(JSON.parse(String(init.body)).model).toBe(id);
  }
  await update("settings.update", { agent: { disabledTools: ["generate_image", "edit_file_diff"] } });
  expect(names()).toEqual([]);
  expect(policy.isDisabled("edit_file")).toBe(true);
  await update("settings.update", { agent: { disabledTools: [] } });
  expect(names()).toEqual(["generate_image"]);
  expect(policy.isDisabled("edit_file")).toBe(false);
  await update("providers.clearKey", { provider: "image-generation" });
  expect(names()).toEqual(["generate_image"]);
  expect(await registry.capture("generate_image").executor.execute({ prompt: "test" }, { signal: new AbortController().signal } as never))
    .toMatchObject({ status: "failed", failure: { code: "IMAGE_GENERATION_NOT_CONFIGURED" } });
  expect(request).toHaveBeenCalledTimes(2);
});
