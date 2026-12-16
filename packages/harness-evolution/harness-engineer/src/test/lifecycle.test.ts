import { describe, expect, it, vi } from "vitest";
import { ContextTextRegistry } from "@actspace/context-texts";
import { ACTSPACE_SERVICE_IDS, requireService, type CordisContext } from "@actspace/cordis-adapter";
import { CONTEXT_TEXTS_SERVICE_ID } from "@actspace/shared";
import { HARNESS_ENGINEER_PROMPT_PLUGIN_ID } from "../engineer-prompt.js";
import { manifest, promptManifest } from "../manifest.js";
import { apply } from "../plugin.js";
import { HARNESS_INPUT_SOURCES_SERVICE } from "../sources.js";
import { HARNESS_EVOLUTION_SERVICE, HARNESS_EVOLUTION_SERVICE_ID } from "../types.js";
import { fakeEdits, tempRoot } from "./helpers.js";

it("工程师只登记三份输入，页面按需读取尚未加载的 Agent 的文字视图", async () => {
  const addition = "追加说明";
  const inspectContextTexts = vi.fn(async (agentId?: string) => {
    if (agentId !== "agt_unloaded") return undefined;
    const texts = new ContextTextRegistry();
    texts.register({ id: "system/test", text: "默认", variables: [], resident: true, owner: { kind: "builtin", pluginId: "test" } });
    return texts.preview([{ name: "fixture", order: 0, files: [{ entryId: "system/test", path: "context/system/test.md", mode: "append", text: addition }] }]);
  });
  const edits = { ...fakeEdits(), inspectContextTexts };
  const services = new Map<string, unknown>([
    [ACTSPACE_SERVICE_IDS.hostSession, { dataRoot: await tempRoot() }],
    [ACTSPACE_SERVICE_IDS.sessionRuntime, {}],
    [ACTSPACE_SERVICE_IDS.agentRuntime, { pluginEdits: async () => edits }],
    [CONTEXT_TEXTS_SERVICE_ID, new ContextTextRegistry()],
  ]);
  const disposers: (() => void | Promise<void>)[] = [];
  const ctx: CordisContext = {
    get: id => services.get(id),
    provide: (id, value) => services.set(id, value),
    effect: setup => { if (typeof setup === "function") disposers.push(setup()); },
  };
  try {
    await apply(ctx);
    const registry = requireService(ctx, HARNESS_INPUT_SOURCES_SERVICE, "test");
    expect(registry.list().map(source => source.id)).toEqual(["sessions", "metrics", "history"]);
    expect(inspectContextTexts).not.toHaveBeenCalled();
    const service = requireService(ctx, HARNESS_EVOLUTION_SERVICE, "test");
    expect(await service.overview({ agentId: "agt_unloaded" })).toMatchObject({ resident: { used: addition.length, limit: 8000 }, contextWarnings: [] });
    expect(await service.overview()).not.toHaveProperty("resident");
    expect(inspectContextTexts.mock.calls).toEqual([["agt_unloaded"], [undefined]]);
  } finally {
    for (const dispose of disposers.reverse()) await dispose();
  }
});

describe("harness-engineer manifests", () => {
  it("declares harness.evolution and the input source registry", () => {
    expect(HARNESS_EVOLUTION_SERVICE_ID).toBe("harness.evolution");
    expect(manifest.behaviors[0]?.provides).toEqual(expect.arrayContaining([HARNESS_EVOLUTION_SERVICE_ID, "harness.input-sources"]));
  });

  it("keeps the prompt in its own plugin so it can be edited on its own", () => {
    expect(promptManifest.pluginId).toBe(HARNESS_ENGINEER_PROMPT_PLUGIN_ID);
    expect(promptManifest.behaviors[0]?.module).toBe("./prompt-plugin.js");
    expect(promptManifest.contributions.contributions).toEqual(["harness-engineer/v1"]);
  });
});
