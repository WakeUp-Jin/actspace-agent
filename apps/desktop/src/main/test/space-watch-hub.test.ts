// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { AgentRecord, RosterChange, SpaceChange, SpaceDetail, SpaceListChange, SpaceSummary } from "@actspace/shared";
import { SpaceWatchHub, type SpaceSender } from "../space/watch-hub";
import type { SpaceIpcServices } from "../space/space-services";

const SUMMARY = { id: "spc_a", name: "A", avatar: 1, state: "active", memberCount: 0, awaitingDecision: 0, createdAt: "t" } as SpaceSummary;
const DETAIL = { space: { id: "spc_a" } } as unknown as SpaceDetail;
const AGENT = { id: "agt_a", name: "A" } as AgentRecord;

/** One Host's worth of services; every listener the hub registers is kept so tests can fire changes and count live ones. */
function fakeHost(order: string[] = []) {
  const roster = new Set<(change: RosterChange) => void>();
  const list = new Set<(change: SpaceListChange) => void>();
  const spaces = new Map<string, Set<(change: SpaceChange) => void>>();
  const services: SpaceIpcServices = {
    roster: {
      observe: (listener: (change: RosterChange) => void) => { order.push("roster.observe"); roster.add(listener); return () => { roster.delete(listener); }; },
      list: async () => { order.push("roster.list"); return [AGENT]; },
    } as never,
    space: {
      observeAll: (listener: (change: SpaceListChange) => void) => { order.push("space.observeAll"); list.add(listener); return () => { list.delete(listener); }; },
      list: async () => { order.push("space.list"); return [SUMMARY]; },
      observe: (spaceId: string, listener: (change: SpaceChange) => void) => {
        order.push(`space.observe:${spaceId}`);
        const set = spaces.get(spaceId) ?? new Set();
        set.add(listener);
        spaces.set(spaceId, set);
        return () => { set.delete(listener); };
      },
      get: async (spaceId: string) => { order.push(`space.get:${spaceId}`); return spaceId === "spc_a" ? DETAIL : null; },
    } as never,
  };
  return { services, roster, list, spaces, order };
}

const CH = { agentsChanged: "agents", spacesChanged: "spaces", spaceChanged: "space" } as const;

/** A sender that records which of the three pushes was used. */
function recordingSender(sent: { channel: string; payload: unknown }[]): SpaceSender {
  return {
    agents: (payload) => { sent.push({ channel: CH.agentsChanged, payload }); },
    spaces: (payload) => { sent.push({ channel: CH.spacesChanged, payload }); },
    space: (payload) => { sent.push({ channel: CH.spaceChanged, payload }); },
  };
}

function setup() {
  let host = fakeHost();
  const sent: { channel: string; payload: unknown }[] = [];
  const hub = new SpaceWatchHub({ services: () => host.services, send: recordingSender(sent) });
  return { hub, sent, get host() { return host; }, swapHost: (next: ReturnType<typeof fakeHost>) => { host = next; } };
}

describe("SpaceWatchHub", () => {
  it("registers the listener before it reads the snapshot, so nothing is missed in between", async () => {
    const order: string[] = [];
    const t = setup();
    t.swapHost(fakeHost(order));
    await t.hub.watchList(true);
    await t.hub.watchAgents(true);
    await t.hub.observe("spc_a");
    expect(order).toEqual(["space.observeAll", "space.list", "roster.observe", "roster.list", "space.observe:spc_a", "space.get:spc_a"]);
  });

  it("returns the snapshot and then pushes each change on its own channel", async () => {
    const t = setup();
    await expect(t.hub.watchList(true)).resolves.toEqual([SUMMARY]);
    await expect(t.hub.watchAgents(true)).resolves.toEqual([AGENT]);
    await expect(t.hub.observe("spc_a")).resolves.toBe(DETAIL);
    [...t.host.list][0]!({ type: "updated", summary: SUMMARY });
    [...t.host.roster][0]!({ type: "removed", agentId: "agt_a" });
    [...t.host.spaces.get("spc_a")!][0]!({ type: "keep-suggested", agentId: "agt_x" });
    expect(t.sent).toEqual([
      { channel: CH.spacesChanged, payload: { type: "change", change: { type: "updated", summary: SUMMARY } } },
      { channel: CH.agentsChanged, payload: { type: "change", change: { type: "removed", agentId: "agt_a" } } },
      { channel: CH.spaceChanged, payload: { spaceId: "spc_a", type: "change", change: { type: "keep-suggested", agentId: "agt_x" } } },
    ]);
  });

  it("does not subscribe twice when watch is called again, and stops on off", async () => {
    const t = setup();
    await t.hub.watchList(true);
    await t.hub.watchList(true);
    expect(t.host.list.size).toBe(1);
    await expect(t.hub.watchList(false)).resolves.toEqual([]);
    expect(t.host.list.size).toBe(0);
  });

  it("an unknown Space returns null and leaves no subscription; a failing read does not either", async () => {
    const t = setup();
    await expect(t.hub.observe("spc_gone")).resolves.toBeNull();
    expect(t.host.spaces.get("spc_gone")?.size ?? 0).toBe(0);
    t.host.services.space!.get = async () => { throw new Error("boom"); };
    await expect(t.hub.observe("spc_a")).rejects.toThrow("boom");
    expect(t.host.spaces.get("spc_a")?.size ?? 0).toBe(0);
  });

  it("unobserve removes only that Space", async () => {
    const t = setup();
    await t.hub.observe("spc_a");
    t.hub.unobserve("spc_a");
    expect(t.host.spaces.get("spc_a")!.size).toBe(0);
  });

  it("survives a Host restart: the old listeners come off on closing, the new Host is rebound on ready, and the page is told to re-read", async () => {
    const t = setup();
    const first = t.host;
    await t.hub.watchList(true);
    await t.hub.watchAgents(true);
    await t.hub.observe("spc_a");
    t.hub.handleProfileClosing();
    expect(first.list.size + first.roster.size + first.spaces.get("spc_a")!.size).toBe(0);

    const second = fakeHost();
    t.swapHost(second);
    t.sent.length = 0;
    t.hub.handleProfileReady();
    expect(second.list.size).toBe(1);
    expect(second.roster.size).toBe(1);
    expect(second.spaces.get("spc_a")!.size).toBe(1);
    expect(t.sent).toEqual([
      { channel: CH.agentsChanged, payload: { type: "resync" } },
      { channel: CH.spacesChanged, payload: { type: "resync" } },
      { channel: CH.spaceChanged, payload: { spaceId: "spc_a", type: "resync" } },
    ]);
    // And the rebound listener is live.
    [...second.list][0]!({ type: "removed", id: "spc_a" });
    expect(t.sent.at(-1)).toEqual({ channel: CH.spacesChanged, payload: { type: "change", change: { type: "removed", id: "spc_a" } } });
  });

  it("keeps what the page wants when the Host is not running yet, and binds when it starts", async () => {
    let services: SpaceIpcServices = {};
    const sent: unknown[] = [];
    const hub = new SpaceWatchHub({ services: () => services, send: { agents: (push) => { sent.push(push); }, spaces: (push) => { sent.push(push); }, space: (push) => { sent.push(push); } } });
    await expect(hub.watchList(true)).rejects.toMatchObject({ code: "UNAVAILABLE" });
    await expect(hub.observe("spc_a")).rejects.toMatchObject({ code: "UNAVAILABLE" });
    const host = fakeHost();
    services = host.services;
    hub.handleProfileReady();
    expect(host.list.size).toBe(1);
    expect(host.spaces.get("spc_a")!.size).toBe(1);
    expect(sent).toEqual([{ type: "resync" }, { spaceId: "spc_a", type: "resync" }]);
  });

  it("resetAll (window reload or close) drops everything and a later Host start rebinds nothing", async () => {
    const t = setup();
    await t.hub.watchList(true);
    await t.hub.watchAgents(true);
    await t.hub.observe("spc_a");
    t.hub.resetAll();
    expect(t.host.list.size + t.host.roster.size + t.host.spaces.get("spc_a")!.size).toBe(0);
    t.sent.length = 0;
    t.hub.handleProfileReady();
    expect(t.sent).toEqual([]);
    expect(t.host.list.size).toBe(0);
  });

  it("a send that throws does not break the service's emit loop", async () => {
    const host = fakeHost();
    const log = vi.fn();
    const hub = new SpaceWatchHub({ services: () => host.services, send: { agents: () => { throw new Error("window gone"); }, spaces: () => { throw new Error("window gone"); }, space: () => { throw new Error("window gone"); } }, log });
    await hub.watchList(true);
    expect(() => [...host.list][0]!({ type: "removed", id: "spc_a" })).not.toThrow();
    expect(log).toHaveBeenCalledWith("space push failed", { error: "window gone" });
  });
});
