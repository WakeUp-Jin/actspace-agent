import { describe, expect, it } from "vitest";
import type { Patch } from "@actspace/bundle";
import { hostPatchFailures } from "../edits.js";

const builtin = { harness: ["context-texts", "side-chat"], host: ["context-texts", "english-learning"] } as never;
const host = (...operations: Patch["operations"][number][]): Patch => ({ id: "host", provenance: "harness-repo", operations });

describe("hostPatchFailures", () => {
  it("rejects a Host patch aimed at a row the Harness also carries, with the fix named", () => {
    const failures = hostPatchFailures(host({ id: "mine#1", kind: "disable", target: "side-chat" }, { id: "profile#2", kind: "replace-config", target: "context-texts", config: {} }), builtin);
    expect(failures).toHaveLength(2);
    expect(failures[0]).toMatchObject({ stage: "check", file: "bundles/mine/patch.yml" });
    expect(failures[0]).toMatchObject({ check: "host-entry", nextStep: "" });
    expect(failures[1]!.file).toBe("harness.yml");
  });
  it("leaves Host-only rows and inserts alone", () => {
    expect(hostPatchFailures(host({ id: "mine#1", kind: "replace", target: "english-learning", artifactId: "a", manifestEntryId: "m" }), builtin)).toEqual([]);
    expect(hostPatchFailures(host({ id: "mine#2", kind: "insert", entry: { entryId: "side-chat" } as never }), builtin)).toEqual([]);
  });
});
