import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { SessionStore } from "@actspace/session-persistence";
import { JsonlSessionStorage } from "@actspace/session-persistence-jsonl";
import { createCoreCodecRegistry } from "@actspace/session-journal";
import { coreEvent } from "@actspace/shared/runtime-v2";
import { RuntimeSessionController } from "./session-controller.js";

it("persists the first owner and Space header, reopens cold, and pages complete ownership inventories", async () => {
  const root = await mkdtemp(join(tmpdir(), "session-owner-"));
  const registry = createCoreCodecRegistry();
  const controller = () => new RuntimeSessionController({ dataRoot: root, runtimeId: "owner-test", registry, profileId: "test", manifestDigest: "test", plugins: [] }, new SessionStore({ registry }, new JsonlSessionStorage({ dataRoot: root, runtimeId: "owner-test", registry })));
  let sessions = controller();
  const space = { spaceId: "spc_one", role: "worker" as const };
  try {
    await expect(sessions.create("invalid-owner", "/w", "agent", undefined, undefined, { agentId: "" })).rejects.toThrow(/ownerAgentId/);
    await expect(sessions.create("invalid-space", "/w", "agent", undefined, undefined, { space: { ...space, extra: true } as never })).rejects.toThrow(/space.extra/);
    expect(await sessions.store.listSessionIds()).toEqual([]);
    const worker = await sessions.create("worker", "/w", "agent", undefined, undefined, { agentId: "agt_one", space });
    expect(worker.journal.readEvents()[0]).toMatchObject({ seq: 0, type: "session/agent-set", data: { ownerAgentId: "agt_one" } });
    expect(sessions.snapshot(worker)).toMatchObject({ ownerAgentId: "agt_one", space });
    await sessions.create("direct", "/w", "agent", undefined, undefined, { agentId: "agt_one" });
    await sessions.create("coordinator", "/w", "agent", undefined, undefined, { space: { ...space, role: "coordinator" } });
    await sessions.create("other", "/w", "agent", undefined, undefined, { agentId: "agt_other", space: { ...space, spaceId: "spc_other" } });
    await sessions.create("legacy", "/w");
    await sessions.closeAll();
    sessions = controller();
    expect(await sessions.inspect("worker")).toMatchObject({ ownerAgentId: "agt_one", space });
    expect((await sessions.querySource("worker"))?.header.space).toEqual(space);
    expect(await sessions.inspect("legacy")).toHaveProperty("ownerAgentId", "agt_main");
    expect(await sessions.inspect("legacy")).not.toHaveProperty("space");
    const page = await sessions.listByAgent("agt_one", { limit: 1 });
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toBe(page.items[0].sessionId);
    const next = await sessions.listByAgent("agt_one", { limit: 1, after: page.nextCursor });
    expect(new Set([...page.items, ...next.items].map(item => item.sessionId))).toEqual(new Set(["worker", "direct"]));
    expect(next.nextCursor).toBeUndefined();
    await expect(sessions.listByAgent("agt_one", { after: "missing" })).rejects.toThrow(/cursor/);
    await expect(sessions.listBySpace("spc_one", { limit: 0 })).rejects.toThrow(/limit/);
    expect((await sessions.listBySpace("spc_one")).items.map(item => item.sessionId).sort()).toEqual(["coordinator", "worker"]);
    const reopened = await sessions.resume("worker");
    await reopened.append(coreEvent("session/agent-set", { ownerAgentId: "agt_two" }));
    await reopened.flush();
    expect((await sessions.listByAgent("agt_one")).items.map(item => item.sessionId)).toEqual(["direct"]);
    expect((await sessions.listByAgent("agt_two")).items[0]).toMatchObject({ sessionId: "worker", ownerAgentId: "agt_two", space });
    await reopened.append(coreEvent("session/agent-set", { ownerAgentId: null }));
    await reopened.flush();
    expect((await sessions.listByAgent("agt_two")).items).toEqual([]);
    expect(sessions.snapshot(reopened).ownerAgentId).toBe("agt_main");
  } finally { await sessions.closeAll(); await rm(root, { recursive: true, force: true }); }
});

it("uses the parent owner for cold side chats and delegations, keeping standalone forks separate", async () => {
  const root = await mkdtemp(join(tmpdir(), "child-owner-"));
  const registry = createCoreCodecRegistry();
  const controller = () => new RuntimeSessionController({ dataRoot: root, runtimeId: "owner", registry,
    profileId: "test", manifestDigest: "test", plugins: [] }, new SessionStore({ registry },
    new JsonlSessionStorage({ dataRoot: root, runtimeId: "owner", registry })));
  let sessions = controller();
  try {
    const parent = await sessions.create("parent", "/w", "agent", undefined, undefined, { agentId: "agt_manager" });
    for (const origin of ["side-chat", "delegation", "fork"] as const) {
      const child = await sessions.store.create({ sessionId: origin, createdAt: new Date().toISOString(),
        createdWith: parent.header.createdWith, lineage: { origin, parentSessionId: "parent", parentBoundarySeq: 0,
          ...(origin === "delegation" ? { parentCallId: "call", seedDigest: "test" } : {}), delegationDepth: origin === "delegation" ? 1 : 0 } });
      await child.close();
    }
    await sessions.closeAll();
    sessions = controller();
    for (const id of ["side-chat", "delegation"]) expect((await sessions.inspect(id)).ownerAgentId).toBe("agt_manager");
    expect((await sessions.inspect("fork")).ownerAgentId).toBe("agt_main");
    expect((await sessions.listByAgent("agt_manager")).items.map(item => item.sessionId).sort()).toEqual(["delegation", "parent", "side-chat"]);
    expect(sessions.getOpen("parent")).toBeUndefined();
  } finally { await sessions.closeAll(); await rm(root, { recursive: true, force: true }); }
});
