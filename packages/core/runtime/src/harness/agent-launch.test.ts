import { registerEdit, writeEdit } from "@actspace/harness-repo";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readApprovedState, writeApprovedState, type StartupSelection } from "@actspace/boot";
import { ROSTER_SERVICE_ID } from "@actspace/shared";
import { afterEach, describe, expect, it } from "vitest";
import { agentLaunch, agentsPort } from "./agent-runtime-plugin.js";

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

const X = "agt_xxxxxxxxxxxx";
const Y = "agt_yyyyyyyyyyyy";
const sel = (commit: string): StartupSelection => ({ commit, hostDigest: "d", bundles: {}, hostEntries: [] });

async function launcher(readOnly = false) {
  const dataRoot = await mkdtemp(join(tmpdir(), "actspace-agent-launch-"));
  dirs.push(dataRoot);
  const { record } = await registerEdit(dataRoot, { name: "e", sessionId: "s", purpose: "test" });
  await writeEdit(dataRoot, { ...record, agentId: X, status: "pending-idle" });
  const finished: { agentId: string; ok: boolean }[] = [];
  const reported: unknown[] = [];
  const hooks = agentLaunch({
    dataRoot, artifactRoot: join(dataRoot, "artifacts"), sharedModules: [], typesRoot: join(dataRoot, "types"), customDisabled: false, readOnly,
    finishPending: async (agentId, outcome) => { finished.push({ agentId, ok: outcome.ok }); },
    report: error => { reported.push(error); },
  });
  return { dataRoot, hooks, finished, reported };
}

describe("an Agent's launch levels", () => {
  it("a pending version that does not load falls to the Agent's last good one; other Agents and the base are untouched", async () => {
    const t = await launcher();
    await writeApprovedState(t.dataRoot, { schemaVersion: 1, pending: { ...sel("p"), edit: "e" }, approved: sel("a"), lastGood: sel("g"), fallbacks: [] }, X);
    await writeApprovedState(t.dataRoot, { schemaVersion: 1, approved: sel("y"), lastGood: sel("y"), fallbacks: [] }, Y);

    const first = await t.hooks.selectionFor!(X);
    expect(first).toMatchObject({ level: "pending", selection: { commit: "p" } });
    expect((await readApprovedState(t.dataRoot, X)).trying?.commit).toBe("p");

    // pending fails: the edit is ended as failed in the Agent's own state (no edit lock needed), and the Agent falls to approved.
    const second = await t.hooks.onLaunchFailed!(X, first!, new Error("pending broke"));
    expect((await readApprovedState(t.dataRoot, X)).pending).toBeUndefined();
    expect(t.finished).toEqual([]);
    expect(second).toMatchObject({ level: "approved", selection: { commit: "a" } });
    // approved fails too: a fallback record in the Agent's own state, then last-good.
    const third = await t.hooks.onLaunchFailed!(X, second!, new Error("approved broke"));
    expect(third).toMatchObject({ level: "last-good", selection: { commit: "g" } });
    const afterFailures = await readApprovedState(t.dataRoot, X);
    expect(afterFailures.fallbacks.map(item => item.commit)).toEqual(["p", "a"]);
    expect(afterFailures.fallbacks[1]).toMatchObject({ scope: "harness", failure: { message: expect.stringContaining("approved broke") } });
    // last-good loads: marked as succeeded, `trying` cleared.
    await t.hooks.onLaunched!(X, third!);
    expect((await readApprovedState(t.dataRoot, X)).trying).toBeUndefined();
    // The last level never asks for more.
    expect(await t.hooks.onLaunchFailed!(X, { level: "last-good", selection: sel("g") }, new Error("x"))).toEqual({ level: "builtin" });

    // Y started from its own approved version and never saw X's failures; the base has no state at all.
    expect(await t.hooks.selectionFor!(Y)).toMatchObject({ level: "approved", selection: { commit: "y" } });
    expect((await readApprovedState(t.dataRoot, Y)).fallbacks).toEqual([]);
    expect(await readApprovedState(t.dataRoot)).toEqual({ schemaVersion: 1, fallbacks: [] });
    expect(t.reported).toEqual([]);
  });

  it("the pending version that loaded is merged through the edit flow, not marked here", async () => {
    const t = await launcher();
    await writeApprovedState(t.dataRoot, { schemaVersion: 1, pending: { ...sel("p"), edit: "e" }, fallbacks: [] }, X);
    const launch = await t.hooks.selectionFor!(X);
    await t.hooks.onLaunched!(X, launch!);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(t.finished).toEqual([{ agentId: X, ok: true }]);
  });

  it("an Agent with no state loads the built-in Harness unchanged, and a read-only host only ever uses approved", async () => {
    const t = await launcher();
    expect(await t.hooks.selectionFor!(X)).toBeUndefined();
    await writeApprovedState(t.dataRoot, { schemaVersion: 1, pending: { ...sel("p"), edit: "e" }, approved: sel("a"), fallbacks: [] }, X);
    const ro = await launcher(true);
    await writeApprovedState(ro.dataRoot, { schemaVersion: 1, pending: { ...sel("p"), edit: "e" }, approved: sel("a"), fallbacks: [] }, X);
    expect(await ro.hooks.selectionFor!(X)).toMatchObject({ readOnly: true, level: "approved", selection: { commit: "a" } });
    expect(await ro.hooks.onLaunchFailed!(X, { readOnly: true, level: "approved", selection: sel("a") }, new Error("x"))).toBeUndefined();
    expect((await readApprovedState(ro.dataRoot, X)).fallbacks).toEqual([]);
  });
});

describe("the roster and Session side of per-Agent edits", () => {
  function port(snapshot: { space?: { role: string }; ownerAgentId?: string }) {
    const appended: unknown[] = [];
    const records = new Map<string, { id: string; name: string }>();
    const created: unknown[] = [];
    const deleted: string[] = [];
    const roster = {
      get: async (id: string) => records.get(id) ?? null,
      create: async (input: { id: string; name: string }) => { created.push(input); records.set(input.id, input); },
      delete: async (id: string) => { deleted.push(id); records.delete(id); },
    };
    const session = { append: async (event: unknown) => { appended.push(event); }, flush: async () => undefined };
    const sessions = { getOpen: () => session, resume: async () => session, snapshot: () => snapshot };
    const ctx = { get: (id: string) => (id === ROSTER_SERVICE_ID ? roster : undefined) };
    return { agents: agentsPort(ctx as never, sessions as never), appended, created, deleted, records };
  }

  it("a Session's target comes from its owner and Space role", async () => {
    expect(await port({}).agents.targetOf("s")).toEqual({ kind: "base" });
    expect(await port({ ownerAgentId: X }).agents.targetOf("s")).toEqual({ kind: "agent", agentId: X });
    expect(await port({ space: { role: "coordinator" } }).agents.targetOf("s")).toEqual({ kind: "coordinator" });
    expect(await port({ space: { role: "worker" }, ownerAgentId: X }).agents.targetOf("s")).toEqual({ kind: "agent", agentId: X });
  });

  it("does not treat a missing roster as proof that a reserved Agent exists", async () => {
    const agents = agentsPort({ get: () => undefined } as never, {} as never);
    expect(await agents.exists(X)).toBe(false);
    await expect(agents.create({ agentId: X, name: "助手", description: "检查", sessionId: "s", scope: "session" })).rejects.toThrow("名册");
  });

  it("growth creates the Agent in the roster with the reserved id, hands the Session over through the journal, and can take it back", async () => {
    const t = port({});
    expect(await t.agents.exists(X)).toBe(false);
    await t.agents.create({ agentId: X, name: "天气助手", description: "查天气", sessionId: "s", scope: "session" });
    expect(t.created).toEqual([expect.objectContaining({ id: X, name: "天气助手", scope: { session: "s" }, origin: "evolved" })]);
    expect(await t.agents.exists(X)).toBe(true);
    expect(await t.agents.nameOf!(X)).toBe("天气助手");
    await t.agents.adopt!("s", X);
    expect(t.appended).toEqual([expect.objectContaining({ type: "session/agent-set" })]);
    await t.agents.remove!(X);
    expect(t.deleted).toEqual([X]);
    // A proposal from an ordinary Session creates a global Agent.
    await t.agents.create({ agentId: Y, name: "全局", description: "d", sessionId: "s", scope: "global" });
    expect(t.created[1]).toMatchObject({ id: Y, scope: "global" });
  });
});
