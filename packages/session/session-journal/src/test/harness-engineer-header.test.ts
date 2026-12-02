import { describe, expect, it } from "vitest";
import { createSessionHeader, validateSessionHeader } from "../header.js";
import { createCoreCodecRegistry } from "../core-codecs.js";
import { createSessionForkSeed } from "../fork.js";

describe("optional Harness engineer marker", () => {
  const registry = createCoreCodecRegistry();
  const base = { sessionId: "run-session", createdAt: "2026-12-02T03:00:00Z", cwd: "/work", lineage: null, createdWith: { profileId: "test", runtimeContractVersion: "2", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } };

  it("reads an old header that has no marker, and the marker stays absent", () => {
    const header = createSessionHeader(base);
    expect("harnessEngineer" in header).toBe(false);
    const parsed: unknown = JSON.parse(JSON.stringify(header));
    expect(() => validateSessionHeader(parsed)).not.toThrow();
  });

  it("keeps a marker through a JSON round trip, next to lineage", () => {
    const header = createSessionHeader({ ...base, harnessEngineer: { runId: "run-20261202-0300" } });
    expect(header.harnessEngineer).toEqual({ runId: "run-20261202-0300" });
    expect(header.lineage).toBeNull();
    const parsed: unknown = JSON.parse(JSON.stringify(header));
    expect(() => validateSessionHeader(parsed)).not.toThrow();
    expect((parsed as { harnessEngineer: unknown }).harnessEngineer).toEqual({ runId: "run-20261202-0300" });
  });

  it("names a bad marker", () => {
    expect(() => createSessionHeader({ ...base, harnessEngineer: { runId: "" } })).toThrow("harnessEngineer.runId");
    expect(() => createSessionHeader({ ...base, harnessEngineer: "run" as never })).toThrow("harnessEngineer must be an object");
    expect(() => createSessionHeader({ ...base, harnessEngineer: { runId: "r", extra: 1 } as never })).toThrow("harnessEngineer.extra");
  });

  it("is not inherited by a fork", () => {
    const header = createSessionHeader({ ...base, harnessEngineer: { runId: "r1" } });
    const seed = createSessionForkSeed({ newSessionId: "fork", createdAt: base.createdAt, parentHeader: header, parentEvents: [], boundarySeq: -1, createdWith: base.createdWith, registry });
    expect(seed.header.harnessEngineer).toBeUndefined();
  });
});
