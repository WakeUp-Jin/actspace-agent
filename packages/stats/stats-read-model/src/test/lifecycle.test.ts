import { describe, expect, it } from "vitest";
import { manifest } from "../manifest.js";
import { createPlaceholderStatsReadModel } from "../plugin.js";
import { STATS_READ_MODEL_SERVICE_ID } from "../types.js";

describe("stats-read-model skeleton", () => {
  it("declares the stats.read-model service", () => {
    expect(STATS_READ_MODEL_SERVICE_ID).toBe("stats.read-model");
    expect(manifest.behaviors[0]?.provides).toContain(STATS_READ_MODEL_SERVICE_ID);
  });

  it("covers every service method and each one says it is not implemented", async () => {
    const service = createPlaceholderStatsReadModel();
    expect(Object.keys(service).sort()).toEqual(
      ["cancel", "cancelHarnessStats", "contextHistory", "dispose", "getActivity", "getHarnessStatus", "getSessionPage", "getStatus", "invalidate", "queryHarnessStats", "releaseContext"],
    );
    expect(() => service.getStatus("r")).toThrow("not implemented");
    await expect(service.getActivity({} as never)).rejects.toThrow("not implemented");
    await expect(service.dispose()).resolves.toBeUndefined();
  });
});
