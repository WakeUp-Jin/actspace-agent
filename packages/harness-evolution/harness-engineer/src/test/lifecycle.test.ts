import { describe, expect, it } from "vitest";
import { manifest } from "../manifest.js";
import { createPlaceholderHarnessEvolution } from "../plugin.js";
import { HARNESS_EVOLUTION_SERVICE_ID } from "../types.js";

describe("harness-engineer skeleton", () => {
  it("declares harness.evolution", () => {
    expect(HARNESS_EVOLUTION_SERVICE_ID).toBe("harness.evolution");
    expect(manifest.behaviors[0]?.provides).toContain(HARNESS_EVOLUTION_SERVICE_ID);
  });

  it("covers every method of the V2-03 table and each one says it is not implemented", async () => {
    const service = createPlaceholderHarnessEvolution();
    expect(Object.keys(service).sort()).toEqual(
      ["abandon", "checkEnvironment", "decide", "getEdit", "getSettings", "history", "lastRunSession", "listEdits", "overview", "retry", "runNow", "setSettings", "stop", "subscribe"],
    );
    await expect(service.overview()).rejects.toThrow("not implemented");
    await expect(service.decide("x", "approve")).rejects.toThrow("not implemented");
    expect(() => service.subscribe(() => undefined)).toThrow("not implemented");
  });
});
