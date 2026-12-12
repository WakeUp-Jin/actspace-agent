import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AgentModelRef, type RosterChange } from "@actspace/shared";
import { peerAgentId } from "../peer-roster.js";
import { AgentRoster } from "../service.js";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function setup(onObserverError?: (error: unknown) => void) {
  const dataRoot = await mkdtemp(join(tmpdir(), "roster-server-")); roots.push(dataRoot);
  const roster = new AgentRoster({ dataRoot, listSessionsByAgent: async () => ({ items: [] }), ...(onObserverError ? { onObserverError } : {}) });
  await roster.ready();
  return { dataRoot, roster, path: (hostId: string) => join(dataRoot, "peer-roster", `${hostId}.json`) };
}
const model: AgentModelRef = { model: "openai:gpt-x" as AgentModelRef["model"], thinking: null };

const item = { agentId: "agt_main", name: "Main", avatar: 3, model, runnable: true, description: "volatile" };
const id = peerAgentId("h1", item.agentId);

describe("published Agents", () => {
  it("persists only address, name and avatar, never republishes or restores volatile fields", async () => {
    const { roster, path, dataRoot } = await setup();
    const second = { ...item, agentId: "agt_other", runnable: false };
    await roster.syncServerAgents("h1", [item, second]);
    expect(id).toMatch(/^agt_peer_[0-9a-f]{64}$/);
    expect((await roster.list({ scope: "imported" })).map(a => a.runnable)).toEqual([true, false]);
    expect((await roster.list({ scope: "published" })).map(a => a.id)).toEqual(["agt_main"]);
    expect(JSON.parse(await readFile(path("h1"), "utf8"))).toEqual([item,second].map(({ agentId, name, avatar }) => ({ agentId, name, avatar })));
    const reboot = new AgentRoster({ dataRoot });
    expect(await reboot.get(id)).toMatchObject({ name: "Main", model: null, description: "", server: { hostId: "h1", agentId: "agt_main", online: false } });
    expect((await reboot.get(id))?.runnable).toBeUndefined();
    expect((await roster.create({ name: "Plain" })).avatar).toBe(1);
  });
  it("reserves imported IDs and rejects all ordinary writes", async () => {
    const { roster } = await setup();
    await expect(roster.create({ id, name: "x" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await roster.syncServerAgents("h1", [item]);
    for (const call of [() => roster.update(id, { name: "x" }), () => roster.update(id, { description: "x" }),
      () => roster.promote(id), () => roster.delete(id)]) await expect(call()).rejects.toMatchObject({ code: "SERVER_READONLY" });
    expect((await roster.get(id))?.name).toBe("Main");
  });
  it("distinguishes offline from removal, publishes changes once and scopes snapshots by host", async () => {
    const { roster, path } = await setup();
    const changes: RosterChange[] = [];
    await roster.syncServerAgents("h2", [item]);
    roster.observe(change => changes.push(change));
    await roster.syncServerAgents("h1", [item]);
    await roster.syncServerAgents("h1", [item]);
    await roster.syncServerAgents("h1", [{ ...item, name: "Renamed", model: null }]);
    await roster.syncServerAgents("h1", null);
    expect(await roster.get(id)).toMatchObject({ name: "Renamed", server: { online: false } });
    await roster.syncServerAgents("h1", []);
    await roster.syncServerAgents("h1", []);
    expect(changes.map(change => change.type)).toEqual(["added", "updated", "updated", "removed"]);
    expect(JSON.parse(await readFile(path("h1"), "utf8"))).toEqual([]);
    expect(await roster.get(peerAgentId("h2", item.agentId))).toMatchObject({ name: "Main" });
  });
  it("isolates broken snapshots and rejects unsafe addresses", async () => {
    const { dataRoot, roster, path } = await setup();
    await mkdir(join(dataRoot, "peer-roster"));
    await writeFile(path("broken"), '[{"agentId":"../x"}]');
    await writeFile(path("invalid"), '{}');
    const onObserverError = vi.fn();
    const reboot = new AgentRoster({ dataRoot, onObserverError });
    expect(await reboot.list({ scope: "imported" })).toEqual([]);
    expect(onObserverError).toHaveBeenCalledTimes(2);
    await expect(roster.syncServerAgents("../x", [item])).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  });
});
