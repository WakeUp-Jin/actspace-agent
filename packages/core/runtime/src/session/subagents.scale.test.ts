import { createHostRpc, HostLiveOutput, type HostRpcOptions } from "@actspace/agent-host";
import { createCoreCodecRegistry, createSessionHeader } from "@actspace/session-journal";
import { syntheticJournal } from "@actspace/session-journal/testing";
import { SessionStore, type SessionHandle } from "@actspace/session-persistence";
import type { SessionStorage } from "@actspace/session-storage";
import { expect, it, vi } from "vitest";
import { RuntimeSessionController } from "./session-controller.js";

it("uses the current cold projection for tree and model without another storage inspection", async () => {
  const registry = createCoreCodecRegistry();
  const at = "2026-12-12T01:00:00Z";
  const header = createSessionHeader({ sessionId: "cold", createdAt: at, lineage: null,
    createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } });
  const { journal, events } = syntheticJournal(20);
  const spawned = journal.append({ eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, surface: null,
    type: "subagent/spawned", data: { agentId: "cx", kind: "codex", description: "test", transcriptPath: "/t", callId: "c", createdAt: at } });
  const snapshot = { revision: "one", header, events: [...events, spawned], integrity: "complete" };
  const inspect = vi.fn(async () => snapshot);
  const storage = { identity: Symbol("cold"), inspect, refresh: async () => ({ kind: "unchanged", snapshot }) };
  const sessions = new RuntimeSessionController({ dataRoot: "/fixture", runtimeId: "test", registry, profileId: "test", manifestDigest: "test", plugins: [] },
    new SessionStore({ registry }, storage as unknown as SessionStorage));
  await sessions.inspect("cold");
  expect(await sessions.inspectEventsAfter("cold", 0, "subagents")).toEqual({ lastSeq: spawned.seq, events: [spawned] });
  expect((await sessions.inspectEventsAfter("cold", spawned.seq, "subagents")).events).toEqual([]);
  expect(await sessions.latestEvent("cold", "request/header")).toEqual(events.filter(event => event.type === "request/header").at(-1));
  expect(inspect).toHaveBeenCalledTimes(1);
});

async function reads(count: number) {
  const registry = createCoreCodecRegistry();
  const parent = syntheticJournal(count), child = syntheticJournal(count);
  const at = "2026-12-12T00:00:00Z";
  const base = { eventVersion: 1, source: { ownerPluginId: "@actspace/core" }, surface: null } as const;
  const agentId = "cx";
  parent.journal.append({ ...base, type: "subagent/spawned", data: { agentId, kind: "codex", description: "test", transcriptPath: "/t", callId: "call", createdAt: at } });
  parent.journal.append({ ...base, type: "subagent/activation", data: { op: "start", agentId, activationId: "a", trigger: "spawn", background: true, callId: "call", startedAt: at } });
  child.journal.append({ ...base, type: "turn/start", data: { turnId: "t" } });
  child.journal.append({ ...base, type: "step/start", data: { turnId: "t", stepId: "s" } });
  child.journal.append({ ...base, type: "request/header", data: { requestId: "last", turnId: "t", stepId: "s", model: "engine" } });
  const inspect = vi.fn();
  const sessions = new RuntimeSessionController({ dataRoot: "/fixture", runtimeId: "test", registry, profileId: "test", manifestDigest: "test", plugins: [] },
    new SessionStore({ registry }, { identity: Symbol("scale"), inspect } as unknown as SessionStorage));
  for (const [sessionId, { journal }] of [["main", parent], [agentId, child]] as const) {
    const header = createSessionHeader({ sessionId, createdAt: at, lineage: null, createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } });
    sessions.registerExternal({ header, journal } as unknown as SessionHandle);
    await sessions.inspect(sessionId); // Establish the current snapshot before the first panel request.
  }
  const page = vi.fn(), full = vi.fn();
  const rpc = createHostRpc({ state: () => "ready", output: new HostLiveOutput(),
    acquireSession: async () => ({ getService: () => ({}), release() {} }),
    application: { inspectSession: sessions.inspect.bind(sessions), latestSessionEvent: sessions.latestEvent.bind(sessions),
      inspectSessionEventsAfter: sessions.inspectEventsAfter.bind(sessions), inspectSessionEvents: full, readSessionProjection: page },
  } as unknown as HostRpcOptions);
  parent.history.reset();
  child.history.reset();
  try {
    for (let tick = 0; tick < 5; tick++) {
      const result = await rpc.dispatch("sessions.panel", { sessionId: "main", panel: "subagents" },
        { deviceId: "d", connectionId: "c", notify() {}, onClose() {}, afterReply() {} });
      expect(parent.history.eventsRead).toBe(0);
      expect(result).toMatchObject({ childFacts: { cx: { model: "engine", totalTokens: 0 } } });
    }
    return { parent: parent.history.eventsRead, child: child.history.eventsRead, pages: page.mock.calls.length, full: full.mock.calls.length, storage: inspect.mock.calls.length };
  } finally { rpc.dispose(); }
}

it("reads no archived rows on the first or subsequent child panel requests with current snapshots", async () => {
  const small = await reads(1_000);
  expect(await reads(10_000)).toEqual(small);
  expect(small).toEqual({ parent: 0, child: 0, pages: 0, full: 0, storage: 0 });
}, 60_000);
