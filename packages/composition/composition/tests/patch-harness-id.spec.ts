import { describe, expect, it } from "vitest";
import type { CompositionEntry } from "@actspace/bundle";
import { applyPatch } from "../src/patch.js";

const entry = (entryId: string, config: CompositionEntry["config"], extra: Partial<CompositionEntry> = {}): CompositionEntry => ({
  entryId, pluginId: `p.${entryId}`, pluginVersion: "1", module: "./m.js", required: false, enabled: true, config, requiredCapabilities: [], optionalCapabilities: [],
  provides: [], injects: [], frontendRequired: false, provenance: "test", state: "active", ...extra,
});
const replace = { id: "p", operations: [{ id: "o", kind: "replace" as const, target: "todo", artifactId: "a", manifestEntryId: "m" }] };

describe("applyPatch replace keeps the slot's Harness identity", () => {
  it("carries harnessId into a replacement that does not name one", () => {
    const out = applyPatch([entry("todo", { harnessId: "agt_1", other: 1 })], replace as never, () => entry("todo", { mine: true }));
    expect(out.entries[0]!.config).toEqual({ mine: true, harnessId: "agt_1" });
  });
  it("lets a replacement that names a harnessId keep its own, and leaves slots without one alone", () => {
    expect(applyPatch([entry("todo", { harnessId: "agt_1" })], replace as never, () => entry("todo", { harnessId: "agt_2" })).entries[0]!.config).toEqual({ harnessId: "agt_2" });
    expect(applyPatch([entry("todo", {})], replace as never, () => entry("todo", null)).entries[0]!.config).toBeNull();
  });
  it("keeps the identity on a slot that is switched off", () => {
    const out = applyPatch([entry("todo", { harnessId: "agt_1" }, { enabled: false, state: "skipped" })], replace as never, () => entry("todo", {}));
    expect(out.entries[0]).toMatchObject({ enabled: false, state: "skipped", config: { harnessId: "agt_1" } });
  });
});
