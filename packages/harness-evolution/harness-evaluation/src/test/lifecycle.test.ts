import { describe, expect, it } from "vitest";
import { manifest } from "../manifest.js";
import { createPlaceholderHarnessEvaluation } from "../plugin.js";
import { HARNESS_EVALUATION_SERVICE_ID, MODEL_CONNECTION_HOST_PORT_ID } from "../types.js";

describe("harness-evaluation skeleton", () => {
  it("declares harness.evaluation and the optional model connection port", () => {
    expect(HARNESS_EVALUATION_SERVICE_ID).toBe("harness.evaluation");
    expect(manifest.behaviors[0]?.provides).toContain(HARNESS_EVALUATION_SERVICE_ID);
    expect(manifest.behaviors[0]?.optionalInjects).toContain(MODEL_CONNECTION_HOST_PORT_ID);
  });

  it("every service method says it is not implemented", async () => {
    const service = createPlaceholderHarnessEvaluation();
    expect(Object.keys(service).sort()).toEqual(["adoptBaseline", "checkEnvironment", "evaluate"]);
    await expect(service.evaluate({} as never)).rejects.toThrow("not implemented");
    await expect(service.checkEnvironment()).rejects.toThrow("not implemented");
    await expect(service.adoptBaseline({ editName: "x", version: "v" })).rejects.toThrow("not implemented");
  });
});
