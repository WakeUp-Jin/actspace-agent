import { describe, expect, it } from "vitest";
import { HARNESS_ENGINEER_PROMPT_PLUGIN_ID } from "../engineer-prompt.js";
import { manifest, promptManifest } from "../manifest.js";
import { HARNESS_EVOLUTION_SERVICE_ID } from "../types.js";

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
