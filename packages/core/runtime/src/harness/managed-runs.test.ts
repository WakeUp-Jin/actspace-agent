import { expect, it } from "vitest";
import { coreEvent } from "@actspace/shared/runtime-v2";
import { CONTEXT_ENGINE_SERVICE } from "@actspace/context-engine";
import { AgentRoster } from "@actspace/roster";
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
import { JsonlSessionStorage } from "@actspace/session-persistence-jsonl";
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
async function recordingHost(policy?: import("./model-selection.js").ModelPolicy, gate?: Promise<void>,
  admission?: import("@actspace/agent-service").AgentServicePorts["admission"], dataRoot?: string) {
  const registry = createCoreCodecRegistry(); taskCodecs.forEach(codec => { registry.register(codec); });
  const storage = dataRoot ? new JsonlSessionStorage({ dataRoot, registry, runtimeId: "test" }) : new MemorySessionStorage(registry);
  const sessions = new RuntimeSessionController({ dataRoot: "/unused", runtimeId: "test", registry, profileId: "test", manifestDigest: "test", plugins: [] }, new SessionStore({ registry }, storage));
  const acquired: string[] = [];
  type DuringRun = (run: Parameters<RunFactory["create"]>[0]) => Promise<void>;
  let duringRun: DuringRun | undefined;
  const parentConfigs: ReturnType<ManagedRuns["configuration"]>[] = [];
  const factory: RunFactory = { create: async input => ({ execute: async () => {
    parentConfigs.push(runs.configuration(input.session.header.sessionId));
    await duringRun?.(input);
    await new MainAgentInbox(input.session).claim({opensTurn:true});
    return { outcome:"completed" as const, value: null };
  }, dispose: async () => undefined }) };
  const compaction = { compaction: { compact: async () => ({ compacted: true }) } };
  const harnesses = { acquire: async (id: string) => { acquired.push(id); await gate; return { harnessId: id, generationId: `g-${id}`, revision: 1, scope: new AgentScope("run"), context: {}, getService: (key: unknown) => (key === CONTEXT_ENGINE_SERVICE || (key as { id?: string })?.id === (CONTEXT_ENGINE_SERVICE as { id?: string }).id ? compaction : factory), release: async () => undefined } as unknown as HarnessLease; } };
  const runs = new ManagedRuns(sessions, harnesses, undefined, undefined, admission, policy);
  const own = async (sessionId: string, ownerAgentId: string | null) => { const session = sessions.getOpen(sessionId)!; await session.append(coreEvent("session/agent-set", { ownerAgentId })); };
  const close = async () => { await runs.dispose(); await sessions.closeAll(); await storage.close(); };
  return { sessions, runs, acquired, parentConfigs, own, close, onRun: (callback: DuringRun) => { duringRun = callback; } };
}

it("only recovers a visitor whose binding is active on this executor", async () => {
  const host = await recordingHost();
  host.sessions.memberPolicy = () => ({
    admit: (b, id, callId) => b.memberId === "member" && id === "active" && callId === "first",
    ceiling: () => "default",
  });
  try {
    for (const id of ["active", "disabled"]) {
      const session = await host.sessions.create(id, undefined, "agent", undefined, undefined, visitor);
      const ledger = await TaskLedger.open(session);
      await ledger.start((await ledger.submit("first", serviceInput("first"))).task.taskId, "interrupted", { harnessId: "main", generationId: "g", revision: 1 }, {});
      await host.runs.service.recoverSession(id);
      await host.runs.service.waitForIdle(id);
      const snapshot = await host.runs.service.snapshot(id);
      expect(snapshot.runs.map(run => run.state)).toEqual(id === "active" ? ["interrupted", "completed"] : ["interrupted"]);
      expect(snapshot.tasks.at(-1)?.state).toBe(id === "active" ? "completed" : "cancelled");
    }
  } finally { await host.close(); }
});

const binding = { pairingId: "pair", ownerHostId: "owner", hostId: "target", spaceId: "space", memberId: "member", agentId: "agt_main" };
const visitor = { agentId: binding.agentId, space: { spaceId: binding.spaceId, role: "worker" as const, binding } };
const serviceInput = (callId: string) => ({ kind: "composer-task", prepared: callId,
  serviceCall: { binding, callId, sender: "sender", context: { label: callId }, permissionMode: "full-access" } });

it("uses only the active run's member route across another queued call and a continuation", async () => {
  const host = await recordingHost();
  const s = "visitor", harness = { harnessId: "main", generationId: "g", revision: 1 };
  try {
    const session = await host.sessions.create(s, undefined, "agent", undefined, undefined, visitor);
    const ledger = await TaskLedger.open(session);
    const a = await ledger.submit("a", serviceInput("a"));
    await ledger.start(a.task.taskId, "run-a", harness, {});
    const b = await ledger.submit("b", serviceInput("b"));
    expect(host.sessions.activeMemberCall(s)).toEqual(serviceInput("a").serviceCall);
    expect(host.sessions.memberCall(s, "run-a")).toEqual(serviceInput("a").serviceCall);
    expect(host.sessions.memberCall(s, "run-b")).toBeUndefined();
    await ledger.finish("run-a", "interrupted");
    await ledger.restart();
    await ledger.start(ledger.snapshot().queue[0]!, "resume-a", harness, {});
    expect(host.sessions.memberCall(s, "run-a")).toBeUndefined();
    expect(host.sessions.memberCall(s, "resume-a")).toEqual(serviceInput("a").serviceCall);
    await ledger.finish("resume-a", "completed");
    await ledger.start(b.task.taskId, "run-b", harness, {});
    expect(host.sessions.memberCall(s, "run-b")).toEqual(serviceInput("b").serviceCall);
    expect(host.sessions.activeMemberCall(s)).toEqual(serviceInput("b").serviceCall);
    await ledger.finish("run-b", "completed");
    expect(host.sessions.activeMemberCall(s)).toBeUndefined();
    expect(host.sessions.memberCall(s, "run-b")).toBeUndefined();
  } finally { await host.close(); }
});

it("never runs ordinary input or a service call with another binding inside a visiting session", async () => {
  const host = await recordingHost();
  host.sessions.memberPolicy = () => ({ admit: () => true, ceiling: () => "default" });
  try {
    const forged = serviceInput("forged");
    forged.serviceCall.binding = { ...binding, memberId: "other" };
    for (const [id, content] of [["ordinary", "text"], ["forged", forged]] as const) {
      await host.sessions.create(id, undefined, "agent", undefined, undefined, visitor);
      await host.runs.service.submit(id, id, content);
      await host.runs.service.waitForIdle(id);
      expect(await host.runs.service.snapshot(id)).toMatchObject({ runs: [], tasks: [{ state: "cancelled" }] });
    }
    expect(host.acquired).toEqual([]);
  } finally { await host.close(); }
});

it.each([true, false])("rechecks member activation and permission ceiling after lease acquisition (active %s)", async active => {
  let release!: () => void;
  const host = await recordingHost(undefined, new Promise<void>(done => { release = done; }));
  const s = "visitor";
  let enabled = true, relaxed = true;
  host.sessions.memberPolicy = () => ({
    admit: (b, sessionId, id) => enabled && b.pairingId === "pair" && sessionId === s && id === "request",
    ceiling: () => relaxed ? "full-access" : "default",
  });
  try {
    const session = await host.sessions.create(s, undefined, "agent", undefined, undefined, visitor);
    await session.append(coreEvent("permission/mode-set", { mode: "full-access", changedAt: new Date().toISOString(), source: "user" }));
    await host.runs.service.submit(s, "request", serviceInput("request"));
    await expect.poll(() => host.acquired.length).toBe(1);
    enabled = active;
    relaxed = false;
    release();
    await host.runs.service.waitForIdle(s);
    const state = await host.runs.service.snapshot(s);
    expect(state.tasks[0].state).toBe(active ? "completed" : "cancelled");
    expect(state.runs).toHaveLength(active ? 1 : 0);
    if (active) expect(state.runs[0].configuration).toMatchObject({ permissionMode: "default" });
  } finally { release(); await host.close(); }
});

it.each([true, false])("stops after a pending receipt and before acquire completes (targeted %s)", async targeted => {
  let release!: () => void;
  const host = await recordingHost(undefined, new Promise<void>(done => { release = done; }));
  const id = "stop-before-start";
  try {
    const session = await host.sessions.createEphemeral(id);
    const receipt = await host.runs.service.submit(id, "a", "ORIGINAL");
    while (!host.acquired.length) await new Promise(resolve => setTimeout(resolve, 1));
    expect(receipt.task.state).toBe("pending");
    expect(host.runs.isActive(id)).toBe(false);
    expect(await host.runs.abort(id, targeted ? receipt.task.taskId : undefined)).toBe(true);
    expect(session.journal.events.at(-1)?.data).toMatchObject({ op: "stop", taskId: receipt.task.taskId });
    release();
    await host.runs.service.waitForIdle(id);
    expect(await host.runs.service.snapshot(id)).toMatchObject({ paused: true, queue: [], runs: [], tasks: [{ state: "cancelled" }] });
    expect(host.parentConfigs).toEqual([]);
  } finally { release(); await host.close(); }
});

it("propagates a delayed stop failure even after cancellation settles", async () => {
  let release!: () => void;
  const host = await recordingHost(undefined, new Promise<void>(done => { release = done; }));
  try {
    await host.sessions.createEphemeral("late-stop");
    const abort = host.runs.abort.bind(host.runs);
    host.runs.abort = async (...args) => {
      await abort(...args);
      release();
      await host.runs.service.waitForIdle("late-stop");
      await new Promise(resolve => setTimeout(resolve, 10));
      throw new Error("stop failed");
    };
    const controller = new AbortController();
    const run = host.runs.run("late-stop", { content: "ORIGINAL" }, controller.signal);
    while (!host.acquired.length) await new Promise(resolve => setTimeout(resolve, 1));
    controller.abort();
    await expect(run).rejects.toThrow("stop failed");
    expect(host.parentConfigs).toEqual([]);
  } finally { release(); await host.close(); }
});

it("propagates a rejected stop while a signal-based Run is still acquiring", async () => {
  let release!: () => void;
  const host = await recordingHost(undefined, new Promise<void>(done => { release = done; }));
  try {
    const session = await host.sessions.createEphemeral("failed-stop");
    const controller = new AbortController();
    const run = host.runs.run("failed-stop", { content: "ORIGINAL" }, controller.signal);
    while (!host.acquired.length) await new Promise(resolve => setTimeout(resolve, 1));
    const flush = session.flush.bind(session);
    session.flush = async () => { throw new Error("lost lease"); };
    controller.abort();
    await expect(run).rejects.toMatchObject({ code: "DURABILITY_BLOCKED" });
    session.flush = flush;
    expect(host.parentConfigs).toEqual([]);
  } finally { release(); await host.close(); }
});

it("round trips API name, route and installed key and respects a cleared default", async () => {
  const root = await mkdtemp(join(tmpdir(), "selection-"));
  const store = await ServiceSettings.open(root, async () => {});
  const host = await recordingHost({ owner: async () => undefined, models: () => store.current.models });
  try {
    await addModels(store, { id: "one", type: "openai-completions", baseUrl: "https://fixture.invalid", models: ["a"], key: "fixture" }, store.revision);
    const key = store.current.models.taskBindings.defaultChat!;
    const session = await host.sessions.createEphemeral("choice");
    for (const model of ["a", "one/a", key]) {
      await host.runs.configure("choice", { model, connectionId: "one" });
      expect(host.sessions.snapshot(session).modelSelection).toMatchObject({ model: key, connectionId: "one" });
    }
    await expect(host.runs.configure("choice", { model: key, connectionId: "two" })).rejects.toThrow();
    await store.commit(store.revision, ["models"], ({settings}) => { settings.models.taskBindings.defaultChat = null; });
    await host.runs.configure("choice", { model: null });
    await expect(host.runs.service.submit("choice", "a", "hi")).rejects.toThrow(/默认模型/);
  } finally { await host.close(); await store.dispose(); await rm(root, { recursive: true, force: true }); }
});

it("resumes the exact installation in an old selection whose connection was recorded as a provider", async () => {
  const root = await mkdtemp(join(tmpdir(), "model-legacy-"));
  const store = await ServiceSettings.open(root, async () => {});
  const host = await recordingHost({ owner: async () => undefined, models: () => store.current.models });
  try {
    for (const id of ["one", "two"]) await addModels(store, {
      id, type: "openai-completions", baseUrl: "https://fixture.invalid", models: ["same/chat"], key: "fixture", makeDefault: true,
    }, store.revision);
    const [original, other] = Object.values(store.current.models.definitions);
    expect(store.current.models.taskBindings.defaultChat).toBe(other!.key);
    const session = await host.sessions.createEphemeral("legacy");
    const selection = { model: original!.key, connectionId: original!.provider, thinkingEnabled: true };
    await session.append(coreEvent("session/model-set", { selection }));
    await host.runs.run("legacy", { content: "continue" });
    expect(host.parentConfigs.at(-1)).toMatchObject({ model: original!.key, connectionId: "one", thinkingEnabled: true });
    await expect(host.runs.configure("legacy", selection)).rejects.toThrow(/连接不可用/);
    expect(host.sessions.snapshot(session).modelSelection).toEqual(selection);
  } finally { await host.close(); await store.dispose(); await rm(root, { recursive: true, force: true }); }
});

it("runs a Session without an owner Agent on the base Harness, as before", async () => {
  const host = await recordingHost();
  try {
    const session = await host.sessions.createEphemeral("plain");
    await host.runs.run(session.header.sessionId, { content: "hello" });
    expect(host.acquired).toEqual(["main"]);
  } finally { await host.close(); }
});

it("keeps capability reads on the original Harness through adoption and retries, switching on the next Turn", async () => {
  const owners: string[] = [];
  const host = await recordingHost({ models: () => undefined, owner: async id => { owners.push(id); return undefined; } });
  const id = "adopt";
  const seen: string[] = [];
  const read = () => host.runs.inspectCapability(CONTEXT_ENGINE_SERVICE, (_, lease) => lease.harnessId, id, { requireSession: true });
  try {
    await host.sessions.createEphemeral(id);
    await host.own(id, "agt_main");
    host.onRun(async run => {
      seen.push(await read());
      if (seen.length === 1) await host.own(id, "agt_new");
      await run.claimSupplements();
      seen.push(await read(), await read());
    });
    for (const content of ["adopt", "next"]) expect((await host.runs.run(id, { content })).outcome).toBe("completed");
    expect(owners.slice(0, 4)).toEqual(Array(4).fill("agt_main"));
    expect(owners.slice(4)).toEqual(Array(4).fill("agt_new"));
    expect(seen).toEqual(["main", "main", "main", "agt_new", "agt_new", "agt_new"]);
    expect(host.acquired).toEqual([...Array(4).fill("main"), ...Array(4).fill("agt_new")]);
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

it("reopens the selected model without a request, then reopens a cleared choice on the owner's other connection", async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), "model-reopen-"));
  const store = await ServiceSettings.open(dataRoot, async () => {});
  const roster = new AgentRoster({ dataRoot });
  try {
    for (const [id, model] of [["one", "a"], ["two", "b"]] as const) {
      await addModels(store, { id, type: "openai-completions", baseUrl: "https://fixture.invalid", models: [model], key: "fixture" }, store.revision);
    }
    const [a, b] = Object.values(store.current.models.definitions).map(definition => definition!.key);
    expect(store.current.models.taskBindings.defaultChat).toBe(a);
    const owner = await roster.create({ name: "Owner", model: { model: b, connectionId: "two", thinking: null } });
    for (const step of ["select", "clear", "follow"]) {
      const host = await recordingHost({ owner: id => roster.get(id), models: () => store.current.models }, undefined, undefined, dataRoot);
      try {
        const id = "reopen";
        if (step === "select") {
          await host.sessions.create(id, undefined, "agent", undefined, undefined, { agentId: owner.id });
          await host.runs.configure(id, { connectionId: "one", model: "a", thinkingEnabled: true, speed: "fast", reasoningEffort: "high" });
        } else {
          const session = await host.sessions.resume(id);
          const selection = host.sessions.snapshot(session).modelSelection;
          if (step === "clear") {
            expect(selection).toMatchObject({ model: a, connectionId: "one", thinkingEnabled: true, speed: "fast", reasoningEffort: "high" });
            await host.runs.run(id, { content: "fast request" });
            expect(host.parentConfigs.at(-1)).toMatchObject({ model: a, speed: "fast" });
            await host.runs.configure(id, { model: null });
          } else {
            expect(selection).toBeNull();
            await host.runs.run(id, { content: "first request" });
            expect(host.parentConfigs.at(-1)).toMatchObject({ model: b, connectionId: "two" });
          }
        }
      } finally { await host.close(); }
    }
  } finally { await roster.dispose(); await store.dispose(); await rm(dataRoot, { recursive: true, force: true }); }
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
