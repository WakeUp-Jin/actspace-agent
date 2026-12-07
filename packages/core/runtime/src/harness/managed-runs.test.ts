import { expect, it } from "vitest";
import { coreEvent } from "@actspace/shared/runtime-v2";
import { CONTEXT_ENGINE_SERVICE } from "@actspace/context-engine";
import { AgentScope } from "@actspace/scope";
import { taskCodecs, type RunFactory } from "@actspace/agent-service";
import { createCoreCodecRegistry } from "@actspace/session-journal";
import { SessionStore } from "@actspace/session-persistence";
import { MemorySessionStorage } from "@actspace/session-storage/testing";
import type { HarnessLease } from "@actspace/boot";
import { RuntimeSessionController } from "../session/session-controller.js";
import { ManagedRuns } from "./managed-runs.js";

it.each(["completed", "cancelled", "failed"] as const)("returns arbitrary %s Run values after disposal and lease release", async outcome => {
  const registry = createCoreCodecRegistry(); taskCodecs.forEach(codec => { registry.register(codec); });
  const storage = new MemorySessionStorage(registry);
  const sessions = new RuntimeSessionController({ dataRoot: "/unused", runtimeId: "test", registry, profileId: "test", manifestDigest: "test", plugins: [] }, new SessionStore({ registry }, storage));
  const order: string[] = [];
  const factory: RunFactory = { create: async () => ({ execute: async () => ({ outcome, value: ["custom", { count: 1 }] }), dispose: async () => { order.push("dispose"); } }) };
  const runs = new ManagedRuns(sessions, { acquire: async () => ({ harnessId: "main", generationId: "g1", revision: 1, scope: new AgentScope("run"), context: {}, getService: () => factory, release: async () => { order.push("release"); } }) as unknown as HarnessLease });
  try {
    const session = await sessions.createEphemeral("test");
    const result = await runs.run(session.header.sessionId, { content: "hello" });
    expect(result).toMatchObject({ outcome, value: ["custom", { count: 1 }], taskId: expect.any(String), agentRunId: expect.any(String) });
    expect(order).toEqual(["dispose", "release"]);
  } finally { await runs.dispose(); await sessions.closeAll(); await storage.close(); }
});

/** A Host with a recording Harness port: every acquire is logged with the id it asked for and returns a lease of that id. */
async function recordingHost() {
  const registry = createCoreCodecRegistry(); taskCodecs.forEach(codec => { registry.register(codec); });
  const storage = new MemorySessionStorage(registry);
  const sessions = new RuntimeSessionController({ dataRoot: "/unused", runtimeId: "test", registry, profileId: "test", manifestDigest: "test", plugins: [] }, new SessionStore({ registry }, storage));
  const acquired: string[] = [];
  const factory: RunFactory = { create: async () => ({ execute: async () => ({ outcome: "completed" as const }), dispose: async () => undefined }) };
  const compaction = { compaction: { compact: async () => ({ compacted: true }) } };
  const harnesses = { acquire: async (id: string) => { acquired.push(id); return { harnessId: id, generationId: `g-${id}`, revision: 1, scope: new AgentScope("run"), context: {}, getService: (key: unknown) => (key === CONTEXT_ENGINE_SERVICE || (key as { id?: string })?.id === (CONTEXT_ENGINE_SERVICE as { id?: string }).id ? compaction : factory), release: async () => undefined } as unknown as HarnessLease; } };
  const runs = new ManagedRuns(sessions, harnesses);
  const own = async (sessionId: string, ownerAgentId: string | null) => { const session = sessions.getOpen(sessionId)!; await session.append(coreEvent("session/agent-set", { ownerAgentId })); };
  const close = async () => { await runs.dispose(); await sessions.closeAll(); await storage.close(); };
  return { sessions, runs, acquired, own, close };
}

it("runs a Session without an owner Agent on the base Harness, as before", async () => {
  const host = await recordingHost();
  try {
    const session = await host.sessions.createEphemeral("plain");
    await host.runs.run(session.header.sessionId, { content: "hello" });
    expect(host.acquired).toEqual(["main"]);
  } finally { await host.close(); }
});

it("runs each Session on its owner Agent's Harness, and goes back to the base when the owner is cleared", async () => {
  const host = await recordingHost();
  try {
    for (const id of ["a", "b", "plain"]) await host.sessions.createEphemeral(id);
    await host.own("a", "agt_a"); await host.own("b", "agt_b");
    await Promise.all([host.runs.run("a", { content: "hi" }), host.runs.run("b", { content: "hi" }), host.runs.run("plain", { content: "hi" })]);
    expect([...host.acquired].sort()).toEqual(["agt_a", "agt_b", "main"]);
    host.acquired.length = 0;
    await host.own("a", null);
    await host.runs.run("a", { content: "again" });
    expect(host.acquired).toEqual(["main"]);
  } finally { await host.close(); }
});

it("keeps the base Harness fallback for ordinary capability reads of a missing Session", async () => {
  const host = await recordingHost();
  try {
    await expect(host.runs.inspectCapability({ id: "any" } as never, () => null, "missing-session")).resolves.toBeNull();
    expect(host.acquired).toEqual(["main"]);
  } finally { await host.close(); }
});

it("does not acquire the base Harness when a text read requires an existing Session", async () => {
  const host = await recordingHost();
  try {
    await expect(host.runs.inspectCapability({ id: "any" } as never, () => 1, "missing-session", { requireSession: true })).rejects.toThrow();
    expect(host.acquired).toEqual([]);
  } finally { await host.close(); }
});

it("takes the owner Agent's Harness for manual compaction and for capability reads without a running Run", async () => {
  const host = await recordingHost();
  try {
    await host.sessions.createEphemeral("a"); await host.own("a", "agt_a");
    await host.runs.run("a", { content: "/compact" });
    expect(host.acquired).toContain("agt_a"); expect(host.acquired).not.toContain("main");
    host.acquired.length = 0;
    await host.runs.inspectCapability({ id: "any" } as never, () => 1, "a");
    expect(host.acquired).toEqual(["agt_a"]);
    host.acquired.length = 0;
    await host.runs.inspectCapability({ id: "any" } as never, () => 1);
    expect(host.acquired).toEqual(["main"]);
  } finally { await host.close(); }
});

it("refuses manual compaction of an external engine Agent's Session with a clear sentence and never touches its Harness", async () => {
  const host = await recordingHost();
  try {
    await host.sessions.createEphemeral("e"); await host.own("e", "agt_codex");
    const result = await host.runs.run("e", { content: "/compact" });
    expect(result.outcome).toBe("failed");
    const task = (await host.runs.service.snapshot("e")).tasks.find(item => item.taskId === result.taskId);
    expect(JSON.stringify(task)).toContain("不能手动压缩");
    expect(host.acquired).toEqual([]);
  } finally { await host.close(); }
});
