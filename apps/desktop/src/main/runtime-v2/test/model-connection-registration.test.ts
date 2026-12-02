import { expect, it, vi } from "vitest";
import { createRuntimeHostServices } from "@actspace/runtime";
import { MODEL_CONNECTION_HOST_PORT_ID, type ModelConnectionPort } from "@actspace/shared";
import { bootDesktopRuntime, type DesktopRuntimeBootOptions } from "../desktop-host-adapter";

vi.mock("../tool-host-services", () => ({ createDesktopToolHostServices: () => ({}) }));
vi.mock("@actspace/desktop-app", () => ({ DESKTOP_APP_BUNDLE: {} }));

it("桌面启动把当前模型连接挂进真实 Host 服务表", async () => {
  const resolveMainModel = vi.fn(() => ({ ok: true, model: { key: "custom:fixture", definition: { api: "anthropic-messages", provider: "custom", apiModel: "fixture" }, providerRuntime: { apiKey: "secret", baseUrl: "https://example.invalid", authScheme: "bearer" } } }));
  let connection: ModelConnectionPort | undefined;
  const module = {
    PLUGIN_CATALOG: [], RUNTIME_PROFILE_IDS: { desktop: "desktop" }, LLM_HOST_PORT_ID: "host.llm", PROMPT_HOST_PORT_ID: "host.prompt",
    createProfileComposition: vi.fn(() => ({})), createRuntimeHostServices,
    runtimeCordisConfigPath: () => "unused", inspectCordisAdmission: async () => ({}),
    bootProfileRuntime: async (input: { hostServices: ReturnType<typeof createRuntimeHostServices> }) => {
      connection = input.hostServices.services[MODEL_CONNECTION_HOST_PORT_ID] as ModelConnectionPort;
      return { recordDiagnostic: vi.fn() };
    },
  };
  await bootDesktopRuntime({ module, roots: { dataRoot: "/unused", workspaceRoot: "/unused", tmpRoot: "/unused/tmp" }, models: { resolveMainModel }, approvals: {}, chatCompactionTriggerRatio: () => 0.8, invocationId: "test" } as unknown as DesktopRuntimeBootOptions);
  expect(resolveMainModel).not.toHaveBeenCalled();
  expect(await connection?.resolveDefaultModel()).toMatchObject({ model: "fixture", api: "anthropic-messages", authScheme: "bearer", apiKey: "secret" });
  expect(resolveMainModel).toHaveBeenCalledOnce();
});
