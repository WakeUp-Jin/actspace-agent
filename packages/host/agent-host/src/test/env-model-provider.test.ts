import { expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { ServiceSettings, addModels, modelConfig } from "@actspace/settings";
it("resolves only the selected connection and ignores environment credentials", async () => {
  const root = await mkdtemp(tmpdir() + "/model-");
  vi.stubEnv("OPENROUTER_API_KEY", "ignored");
  const settings = await ServiceSettings.open(root, async () => {});
  try {
    const input = { id: "openrouter", type: "anthropic-messages" as const, baseUrl: "http://127.0.0.1:1/v1", models: ["a", "b"] };
    await expect(addModels(settings, input, "0")).rejects.toThrow("No key");
    expect(settings.read("connection", input.id)).toBeUndefined();
    await addModels(settings, { ...input, authScheme: "bearer", key: "fixture" }, "0");
    expect(modelConfig(settings.current).providers).toEqual([{
      ...input, authScheme: "bearer",
      modelKeys: ["openrouter:connection/openrouter/a", "openrouter:connection/openrouter/b"],
    }]);
    expect(settings.read("connection", input.id)).toBe("fixture");
  } finally { vi.unstubAllEnvs(); await settings.dispose(); await rm(root, { recursive: true }); }
});
