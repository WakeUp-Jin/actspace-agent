import { effectiveSessionEvents } from "@actspace/session-journal";
import { repairTornJsonlSession, inspectJsonlSession, sessionFileLayout } from "@actspace/session-persistence-jsonl";
import { JsonlSessionStorage } from "@actspace/session-persistence-jsonl";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import { createCompactionTransaction, createCoreCodecRegistry } from "@actspace/session-journal";
import type { SessionEventCandidateV1 } from "@actspace/session-journal";
import { applySessionRecovery, classifySessionRecoveryAccess, planSessionRecovery, settleOpenTurnWork } from "../recovery.js";
import { SessionStore } from "../session-store.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "actspace-recovery-v2-"));
  roots.push(root);
  return root;
}

function candidate(type: string, data: RuntimeJsonValue, extra: Partial<SessionEventCandidateV1> = {}): SessionEventCandidateV1 {
  return { type, eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, data, surface: null, ...extra };
}

function createdWith(registry: ReturnType<typeof createCoreCodecRegistry>) {
  return {
    profileId: "base",
    runtimeContractVersion: "1",
    manifestDigest: "manifest-sha256",
    plugins: [{ id: "@actspace/core", version: "2.0.0" }],
    codecSetDigest: registry.digest,
  } as const;
}

function headerInput(registry: ReturnType<typeof createCoreCodecRegistry>, sessionId: string) {
  return { sessionId, createdAt: "2026-08-22T12:00:00.000Z", lineage: null, createdWith: createdWith(registry) } as const;
}

describe("conservative Session recovery", () => {
  it.each([
    { accessState: "read-write", integrity: "complete", expected: "read-write" },
    { accessState: "degraded", integrity: "complete", expected: "read-only" },
    { accessState: "corrupt", integrity: "complete", expected: "forensic-required" },
    { accessState: "read-write", integrity: "repair-required", expected: "read-only" },
  ])("classifies $accessState Journal as $expected", ({ accessState, integrity, expected }) => {
    expect(classifySessionRecoveryAccess({ header: {} as never, events: [], accessState: accessState as never, validation: {} as never, integrity: integrity as never, revision: "test" })).toBe(expected);
  });

  it.each([
    { dispatched: false, expected: "not-started" },
    { dispatched: true, expected: "outcome-unknown" },
  ])("records $expected for an interrupted tool", async ({ dispatched, expected }) => {
    const dataRoot = await temporaryRoot();
    const registry = createCoreCodecRegistry();
    const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot, runtimeId: "runtime-1", registry }));
    const session = await store.create(headerInput(registry, `tool-${expected}`));
    await session.append(candidate("turn/start", { turnId: "turn-1" }));
    await session.append(candidate("step/start", { turnId: "turn-1", stepId: "step-1" }));
    await session.append(candidate("tool/call", { callId: "call-1", name: "write" }));
    if (dispatched) await session.append(candidate("tool-workflow/run-start", { callId: "call-1" }));
    else await session.append(candidate("permission/asked", {
      schemaVersion: 1, requestId: "old", callId: "call-1", agentRunId: "run", agentId: "main", sessionId: session.header.sessionId,
      pluginId: "write", toolName: "write", definitionDigest: "d", normalizedArgsDigest: "n",
      requestedAt: new Date().toISOString(), expiresAt: new Date().toISOString(), reasons: ["edit"],
      resources: [], grantSuggestions: [], supportedLifetimes: ["once"],
    }));
    await session.flush();

    const plan = await applySessionRecovery(session);
    expect(plan?.candidates.some((event) => event.type === "tool/recovery-outcome" && (event.data as { outcome?: string }).outcome === expected)).toBe(true);
    if (!dispatched) expect(session.journal.events.filter(e => e.type === "permission/decided")).toMatchObject([
      { data: {requestId: "old", kind: "deny", code: "aborted"} },
    ]);
    if (!dispatched) {
      const torn = planSessionRecovery(session.journal.events.slice(0, -1));
      expect(torn?.candidates.filter(e => e.type === "permission/decided")).toMatchObject([
        { data: { requestId: "old", kind: "deny", code: "aborted" } },
      ]);
    }
    expect(planSessionRecovery(session.journal.events)).toBeNull();
    expect(session.journal.validation.relations.openTurnId).toBeNull();
    expect(session.journal.surface.entries.at(-1)?.node).toMatchObject({ kind: "tool-result", callId: "call-1" });
    await session.close();
  });

  it("voids a standalone plugin edit approval exactly once on recovery", async () => {
    const dataRoot = await temporaryRoot();
    const registry = createCoreCodecRegistry();
    const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot, runtimeId: "runtime-1", registry }));
    const session = await store.create(headerInput(registry, "evolution-approval"));
    await session.append(candidate("permission/asked", {
      schemaVersion: 1, requestId: "edit", callId: "edit-1", agentRunId: "run", agentId: "main", sessionId: session.header.sessionId,
      pluginId: "actspace.plugin-manager", toolName: "plugin_edit_submit", definitionDigest: "plugin-edit-v1", normalizedArgsDigest: "n",
      requestedAt: new Date().toISOString(), expiresAt: new Date().toISOString(), reasons: ["edit"],
      resources: [], grantSuggestions: [], supportedLifetimes: ["once"],
    }));
    await session.flush();
    await applySessionRecovery(session);
    expect(await applySessionRecovery(session)).toBeNull();
    expect(session.journal.events.filter(event => event.type === "permission/decided")).toMatchObject([
      { data: { requestId: "edit", kind: "deny", code: "aborted" } },
    ]);
    await session.close();
  });

  it("settles a request whose context record was never written", async () => {
    const dataRoot = await temporaryRoot();
    const registry = createCoreCodecRegistry();
    const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot, runtimeId: "runtime-1", registry }));
    const session = await store.create(headerInput(registry, "header-only"));
    await session.append(candidate("turn/start", { turnId: "turn-1" }));
    await session.append(candidate("step/start", { turnId: "turn-1", stepId: "step-1" }));
    const header = await session.append(candidate("request/header", { requestId: "request-1", turnId: "turn-1", stepId: "step-1" }));
    await session.flush();

    const plan = await applySessionRecovery(session);
    expect(plan?.candidates.map((event) => event.type)).toEqual(["recovery/start", "request/context", "assistant/message", "step/end", "turn/end", "recovery/committed"]);
    expect(plan?.candidates[1]).toMatchObject({ data: { requestId: "request-1", turnId: "turn-1", stepId: "step-1", repairId: plan?.repairId }, provenance: { sourceEventSeqs: [header.seq] } });
    expect(session.journal.validation.relations).toMatchObject({ openTurnId: null, openStepId: null, openRequestIds: [], openToolCallIds: [] });
    expect(planSessionRecovery(session.journal.events)).toBeNull();
    await session.close();
  });

  it("settles open requests and tools of a running turn and leaves the turn to its caller", async () => {
    const dataRoot = await temporaryRoot();
    const registry = createCoreCodecRegistry();
    const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot, runtimeId: "runtime-1", registry }));
    const session = await store.create(headerInput(registry, "live-settlement"));
    await session.append(candidate("turn/start", { turnId: "turn-0" }));
    await session.append(candidate("turn/end", { turnId: "turn-0", reason: "completed" }));
    const turnStart = await session.append(candidate("turn/start", { turnId: "turn-1" }));
    await session.append(candidate("step/start", { turnId: "turn-1", stepId: "step-1" }));
    await session.append(candidate("tool/call", { callId: "call-1", name: "read" }));
    await session.append(candidate("tool-workflow/run-start", { callId: "call-1" }));
    await session.append(candidate("tool/call", { callId: "call-2", name: "read" }));
    await session.append(candidate("request/header", { requestId: "request-1", turnId: "turn-1", stepId: "step-1" }));
    const before = session.lastSeq;

    const plan = await settleOpenTurnWork(session, turnStart.seq);
    expect(plan?.sourceBoundarySeq).toBe(before);
    expect(plan?.candidates.map((event) => event.type)).toEqual(["recovery/start", "request/context", "assistant/message", "tool/recovery-outcome", "tool/recovery-outcome", "recovery/committed"]);
    expect(plan?.candidates.filter((event) => event.type === "tool/recovery-outcome").map((event) => (event.data as { outcome?: string }).outcome)).toEqual(["outcome-unknown", "not-started"]);
    expect(session.journal.validation.relations).toMatchObject({ openTurnId: "turn-1", openStepId: "step-1", openRequestIds: [], openToolCallIds: [] });

    await session.append(candidate("step/end", { turnId: "turn-1", stepId: "step-1", reason: "interrupted" }));
    await session.append(candidate("turn/end", { turnId: "turn-1", reason: "failed" }));
    expect(planSessionRecovery(session.journal.events)).toBeNull();
    await session.close();
  });

  it("writes nothing for a running turn that has no open request or tool", async () => {
    const dataRoot = await temporaryRoot();
    const registry = createCoreCodecRegistry();
    const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot, runtimeId: "runtime-1", registry }));
    const session = await store.create(headerInput(registry, "live-nothing-open"));
    const turnStart = await session.append(candidate("turn/start", { turnId: "turn-1" }));
    await session.append(candidate("step/start", { turnId: "turn-1", stepId: "step-1" }));
    const before = session.lastSeq;

    expect(await settleOpenTurnWork(session, turnStart.seq)).toBeNull();
    expect(session.lastSeq).toBe(before);
    expect(planSessionRecovery(session.journal.events, { closeTurn: false })).toBeNull();
    await session.close();
  });

  it("resumes an uncommitted repair transaction without duplicating its start", async () => {
    const dataRoot = await temporaryRoot();
    const registry = createCoreCodecRegistry();
    const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot, runtimeId: "runtime-1", registry }));
    const session = await store.create(headerInput(registry, "repair-resume"));
    await session.append(candidate("turn/start", { turnId: "turn-1" }));
    await session.append(candidate("recovery/start", { repairId: "repair-existing", sourceBoundarySeq: 0 }));
    const plan = planSessionRecovery(session.journal.events);
    expect(plan?.repairId).toBe("repair-existing");
    expect(plan?.resumedTransaction).toBe(true);
    expect(plan?.candidates.filter((event) => event.type === "recovery/start")).toHaveLength(0);
    const closer = plan?.candidates.find((event) => event.type === "turn/end");
    expect(closer).toBeDefined();
    await session.append(closer as SessionEventCandidateV1);
    expect(session.journal.validation.relations.openTurnId).toBe("turn-1");
    expect(effectiveSessionEvents(session.journal.events).length).toBe(1);
    await applySessionRecovery(session);
    expect(session.journal.events.filter((event) => event.type === "recovery/committed")).toHaveLength(1);
    await session.close();
  });

  it("preserves torn bytes before publishing a repaired complete Journal", async () => {
    const dataRoot = await temporaryRoot();
    const registry = createCoreCodecRegistry();
    const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot, runtimeId: "runtime-1", registry }));
    const session = await store.create(headerInput(registry, "torn-repair"));
    await session.close();
    const original = await readFile(sessionFileLayout(dataRoot, session.header.sessionId).journalPath);
    const torn = Buffer.concat([original, Buffer.from('{"partial":')]);
    await writeFile(sessionFileLayout(dataRoot, session.header.sessionId).journalPath, torn);
    const inspection = await inspectJsonlSession(sessionFileLayout(dataRoot, "torn-repair").journalPath, registry);

    const result = await repairTornJsonlSession({ inspection, registry, runtimeId: "repair-runtime" });
    expect(await readFile(result.forensicPath)).toEqual(torn);
    const repaired = await store.inspect("torn-repair");
    expect(repaired.accessState).toBe("read-write");
    expect(repaired.integrity).toBe("complete");
  });
});

describe("cold fork and compaction provenance", () => {
  it("forks a persisted balanced prefix and rejects an open boundary", async () => {
    const dataRoot = await temporaryRoot();
    const registry = createCoreCodecRegistry();
    const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot, runtimeId: "runtime-1", registry }));
    const parent = await store.create(headerInput(registry, "parent"));
    await parent.append(candidate("turn/start", { turnId: "turn-1" }));
    await parent.append(candidate("turn/end", { turnId: "turn-1", reason: "completed" }));
    await parent.flush();
    await expect(store.fork({ parentSessionId: "parent", boundarySeq: 0, newSessionId: "invalid-child", createdAt: "2026-08-22T12:01:00.000Z", createdWith: createdWith(registry) })).rejects.toThrow("balanced");
    await parent.close();

    const child = await store.fork({ parentSessionId: "parent", boundarySeq: 1, newSessionId: "child", createdAt: "2026-08-22T12:02:00.000Z", createdWith: createdWith(registry) });
    expect(child.header.lineage).toMatchObject({ parentSessionId: "parent", parentBoundarySeq: 1, origin: "fork" });
    expect(child.journal.events).toHaveLength(2);
    await child.close();

    const side = await store.fork({ parentSessionId: "parent", boundarySeq: 1, newSessionId: "side", createdAt: "2026-08-22T12:03:00.000Z", createdWith: createdWith(registry), origin: "side-chat" });
    expect(side.header.lineage).toMatchObject({ parentSessionId: "parent", origin: "side-chat" });
    await side.close();
    const reopened = await store.open("side");
    expect(reopened.header.lineage?.origin).toBe("side-chat");
    await reopened.close();
  });

  it("compacts Surface by appending one provenance-complete replacement", async () => {
    const dataRoot = await temporaryRoot();
    const registry = createCoreCodecRegistry();
    const store = new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot, runtimeId: "runtime-1", registry }));
    const session = await store.create(headerInput(registry, "compact"));
    await session.append(candidate("user/message", { messageId: "u1", content: "one" }, { surface: { kind: "append" } }));
    await session.append(candidate("assistant/message", { messageId: "a1", content: "two" }, { surface: { kind: "append" } }));
    const before = session.journal.events;
    const transaction = createCompactionTransaction({ surface: session.journal.surface, start: 0, end: 2, summary: { kind: "user", messageId: "summary", content: "condensed" }, compactionId: "compact-1", contributorIds: ["summary-provider"], summaryDigest: "sha256-summary", replacedTokens: { conversation: 0, summarizedConversation: 0 }, estimatorVersion: "test" });
    await session.append(transaction[0] as SessionEventCandidateV1);
    await session.append(transaction[1] as SessionEventCandidateV1);
    await session.append(transaction[2] as SessionEventCandidateV1);
    expect(session.journal.surface.entries).toHaveLength(2);
    await session.append(transaction[3] as SessionEventCandidateV1);
    expect(session.journal.events.slice(0, before.length)).toEqual(before);
    expect(session.journal.surface.entries).toHaveLength(1);
    expect(session.journal.surface.entries[0]?.sourceEventSeqs).toEqual([0, 1, 4]);
    await session.close();
  });
});
