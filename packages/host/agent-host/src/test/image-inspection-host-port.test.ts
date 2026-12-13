import { LlmRouteRegistry, LlmService } from "@actspace/llm-service";
import { IMAGE_INSPECTION_HOST_PORT_ID } from "@actspace/tool-image-inspection";
import { expect, it, vi } from "vitest";
import { createHostModelRoutes, createNodeToolHostServices } from "../node-ports/index.js";
import { fixture } from "../node-ports/test/model-settings.js";

it("keeps an open image inspection port on the current default route", async () => {
  const settings = await fixture({
    id: "fixture", type: "openai-completions", baseUrl: "https://fixture.invalid", key: "fixture", models: ["first", "next"],
  });
  const readArtifact = async () => ({ bytes: Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), mediaType: "image/png" });
  const llm = new LlmService(new LlmRouteRegistry(), { resolve: async () => ({}) });
  const route = llm.register(createHostModelRoutes(settings, { mock: true, readArtifact })[0]!);
  const seen: string[] = [];
  try {
    const ports = createNodeToolHostServices({ settings, workspaceRoot: "/fixture", tmpRoot: "/fixture/tmp", readArtifact });
    const { inspect_image } = ports[IMAGE_INSPECTION_HOST_PORT_ID].createPorts(llm, {
      start: async request => { seen.push(request.model); return { finish: async () => {} }; },
    }, () => "Inspect.");
    const inspect = () => inspect_image!({ artifact_id: "image", question: "What?" }, {
      name: "inspect_image", pluginId: "image-inspection", workspaceRoot: "/fixture", callId: "c", sessionId: "s",
      agentRunId: "r", turnId: "t", stepId: "p", signal: new AbortController().signal, reportProgress: vi.fn(),
      capabilities: { ids: [], has: () => false, get: () => { throw new Error("unused"); } },
      createArtifact: vi.fn(), defer: vi.fn(),
    });
    expect(await inspect()).toMatchObject({ status: "completed" });
    await settings.commit(settings.revision, ["models"], ({ settings: { models } }) => {
      const next = Object.values(models.definitions).find(def => def?.apiModel === "next")!;
      models.taskBindings.defaultChat = next.key;
    });
    expect(await inspect()).toMatchObject({ status: "completed" });
    expect(seen).toEqual(["first", "next"]);
  } finally { await route.dispose(); }
});
