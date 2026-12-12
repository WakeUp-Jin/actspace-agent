import { expect, it } from "vitest";
import { coreEvent } from "@actspace/shared/runtime-v2";
import { CONTEXT_ENGINE_SERVICE } from "@actspace/context-engine";
import { AgentScope } from "@actspace/scope";
import { MainAgentInbox } from "@actspace/agent";
import { addModels, ServiceSettings } from "@actspace/settings";
import { mkdtemp,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { taskCodecs, TaskLedger, type RunFactory } from "@actspace/agent-service";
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
async function recordingHost(policy?: import("./model-selection.js").ModelPolicy) {
  const registry = createCoreCodecRegistry(); taskCodecs.forEach(codec => { registry.register(codec); });
  const storage = new MemorySessionStorage(registry);
  const sessions = new RuntimeSessionController({ dataRoot: "/unused", runtimeId: "test", registry, profileId: "test", manifestDigest: "test", plugins: [] }, new SessionStore({ registry }, storage));
  const acquired: string[] = [];
  const parentConfigs: ReturnType<ManagedRuns["configuration"]>[] = [];
  const factory: RunFactory = { create: async input => ({ execute: async () => {
    parentConfigs.push(runs.configuration(input.session.header.sessionId));
    await new MainAgentInbox(input.session).claim({opensTurn:true});
    return { outcome:"completed" as const };
  }, dispose: async () => undefined }) };
  const compaction = { compaction: { compact: async () => ({ compacted: true }) } };
  const harnesses = { acquire: async (id: string) => { acquired.push(id); return { harnessId: id, generationId: `g-${id}`, revision: 1, scope: new AgentScope("run"), context: {}, getService: (key: unknown) => (key === CONTEXT_ENGINE_SERVICE || (key as { id?: string })?.id === (CONTEXT_ENGINE_SERVICE as { id?: string }).id ? compaction : factory), release: async () => undefined } as unknown as HarnessLease; } };
  const runs = new ManagedRuns(sessions, harnesses, undefined, undefined, undefined, policy);
  const own = async (sessionId: string, ownerAgentId: string | null) => { const session = sessions.getOpen(sessionId)!; await session.append(coreEvent("session/agent-set", { ownerAgentId })); };
  const close = async () => { await runs.dispose(); await sessions.closeAll(); await storage.close(); };
  return { sessions, runs, acquired, parentConfigs, own, close };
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

it("saves an explicit session model before a request, retains omissions and clears to the owner", async () => {
  const host = await recordingHost({ owner: async () => undefined, models: () => undefined });
  try {
    const session = await host.sessions.createEphemeral("personal");
    const id = session.header.sessionId;
    await host.own(id, "agt_main");
    await host.runs.configure(id, { model: "one/a", connectionId: "one", thinkingEnabled: true });
    expect(host.sessions.snapshot(session)).toMatchObject({ ownerAgentId: "agt_main",
      modelSelection: { model: "one/a", connectionId: "one", thinkingEnabled: true } });
    await host.runs.configure(id, {});
    await host.runs.run(id, { content: "first" });
    expect((await host.runs.service.snapshot(id)).runs[0].configuration).toMatchObject({ model: "one/a", connectionId: "one" });
    await host.runs.configure(id, { model: null });
    expect(host.sessions.snapshot(session).modelSelection).toBeNull();
    expect(session.journal.events.filter(e => e.type === "session/model-set")).toHaveLength(2);
    await host.runs.run(id, { content: "second" });
    expect((await host.runs.service.snapshot(id)).runs[1].configuration).not.toHaveProperty("model");
    expect(host.acquired).toEqual(["main", "main"]);
  } finally { await host.close(); }
});

it.each([true,false])("resumes with the original connection if still usable (%s), a stricter permission, then the new default", async keep => {
  const root = await mkdtemp(join(tmpdir(),"model-owner-"));
  const settings = await ServiceSettings.open(root,async () => {});
  const host = await recordingHost({ owner:async () => undefined, models:() => settings.current.models });
  try {
    for (const id of ["one","two"]) await addModels(settings, { id, type:"openai-completions", models:["a"],
      baseUrl:"https://fixture.invalid", key:"fixture", makeDefault:true }, settings.revision);
    const [oldKey,newKey] = Object.values(settings.current.models.definitions).map(d => d!.key);
    if (!keep) await settings.commit(settings.revision,["models"],({settings:{models}}) => { models.connections.one.enabled = false; });
    const session = await host.sessions.createEphemeral("restart");
    const ledger = await TaskLedger.open(session);
    const first = await ledger.submit("old","original");
    await ledger.start(first.task.taskId,"previous",{harnessId:"main",generationId:"g",revision:1},{
      model:oldKey,connectionId:"one",thinkingEnabled:true,permissionMode:"full-access",mode:"agent",
    });
    await ledger.finish("previous","interrupted");
    // Crash again after the notification is durable. No new scheduling write is needed to find the original config.
    await ledger.restart();
    const id = session.header.sessionId;
    await host.runs.service.recoverSession(id);
    await host.runs.service.waitForIdle(id);
    const resumed = (await host.runs.service.snapshot(id)).runs;
    expect(resumed).toHaveLength(2);
    expect(resumed[1]).toMatchObject({state:"completed",configuration:{model:keep ? oldKey : newKey,
      connectionId:keep ? "one" : "two",thinkingEnabled:keep,permissionMode:"default"}});
    expect(session.journal.events.filter(e => e.type === "user/message")).toMatchObject([{data:{agentRunId:"previous",content:"original"}}]);
    await host.runs.run(id,{content:"next"});
    expect(host.parentConfigs.at(-1)).toMatchObject({ model: newKey, connectionId: "two", thinkingEnabled: false });
    expect((await host.runs.service.snapshot(id)).runs[2].configuration).toMatchObject({model:newKey,connectionId:"two"});
  } finally { await host.close(); await settings.dispose(); await rm(root,{recursive:true,force:true}); }
});
