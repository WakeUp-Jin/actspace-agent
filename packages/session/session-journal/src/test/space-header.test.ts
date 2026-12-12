import { expect, it } from "vitest";
import { createSessionHeader, validateSessionHeader } from "../header.js";
import { createCoreCodecRegistry } from "../core-codecs.js";
import { SessionJournal } from "../journal.js";

const base = { sessionId: "space-session", createdAt: "2026-12-04T00:00:00Z", lineage: null, createdWith: { profileId: "test", runtimeContractVersion: "2", manifestDigest: "test", plugins: [], codecSetDigest: "test" } };

it.each(["coordinator", "worker"] as const)("round trips a %s Space header without changing the format", role => {
  const header = createSessionHeader({ ...base, space: { spaceId: "spc_test", role } });
  const parsed = JSON.parse(JSON.stringify(header));
  expect(() => validateSessionHeader(parsed)).not.toThrow();
  expect(parsed).toMatchObject({ formatVersion: 1, backendSchemaVersion: 1, space: { spaceId: "spc_test", role } });
  expect(createSessionHeader(base).space).toBeUndefined();
});

it.each([null, [], "spc_test", {}, { spaceId: "", role: "worker" }, { spaceId: "s", role: "other" }, { spaceId: "s", role: "worker", extra: true }])("strictly rejects malformed Space references: %j", space => {
  expect(() => createSessionHeader({ ...base, space: space as never })).toThrow(/space/);
});

it("persists the full visiting worker assignment and rejects other or partial bindings", () => {
  const binding = { pairingId: "pair", ownerHostId: "mac", spaceId: "spc", memberId: "m", hostId: "server", agentId: "agt_main" };
  const space = { spaceId: binding.spaceId, role: "worker" as const, binding };
  expect(JSON.parse(JSON.stringify(createSessionHeader({ ...base, space }))).space).toEqual(space);
  for (const invalid of [{ ...space, role: "coordinator" as const }, { ...space, spaceId: "other" },
    { ...space, binding: { ...binding, pairingId: "" } }, { ...space, binding: { ...binding, sender: "wrong" } }]) {
    expect(() => createSessionHeader({ ...base, space: invalid })).toThrow(/space/);
  }
});

it("validates the nullable owner event before it enters the journal", () => {
  const journal = new SessionJournal({ registry: createCoreCodecRegistry() });
  const append = (data: unknown) => journal.append({ type: "session/agent-set", eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data: data as never, surface: null });
  expect(() => append({ ownerAgentId: "agt_one" })).not.toThrow();
  expect(() => append({ ownerAgentId: null })).not.toThrow();
  for (const data of [{}, { ownerAgentId: "" }, { ownerAgentId: 1 }]) expect(() => append(data)).toThrow(/ownerAgentId/);
});
