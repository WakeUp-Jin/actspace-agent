import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { homePath, type AgentModelRef, type RosterChange } from "@actspace/shared";
import { AgentRoster } from "../service.js";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function setup(onObserverError?: (error: unknown) => void) {
  const dataRoot = await mkdtemp(join(tmpdir(), "roster-server-")); roots.push(dataRoot);
  const roster = new AgentRoster({ dataRoot, listSessionsByAgent: async () => ({ items: [] }), ...(onObserverError ? { onObserverError } : {}) });
  await roster.ready();
  return { dataRoot, roster, path: (hostId: string) => homePath(dataRoot, "agents", `agt_srv_${hostId}`, "agent.json") };
}
const model: AgentModelRef = { model: "openai:gpt-x" as AgentModelRef["model"], thinking: null };

describe("server Agents", () => {
  it("writes agt_srv_<hostId> as a global server record, kept out of the avatar rotation", async () => {
    const { roster, path } = await setup();
    const agent = await roster.upsertServerAgent({ hostId: "h1", name: "EV2", model: null });
    expect(agent).toMatchObject({ id: "agt_srv_h1", name: "EV2", scope: "global", origin: "server", server: { hostId: "h1" }, avatar: 0, model: null });
    expect(JSON.parse(await readFile(path("h1"), "utf8"))).toEqual(agent);
    expect((await roster.create({ name: "Plain" })).avatar).toBe(1);
  });

  it("cannot be changed or deleted by ordinary calls, with SERVER_READONLY", async () => {
    const { roster } = await setup();
    await roster.upsertServerAgent({ hostId: "h1", name: "EV2", model: null });
    for (const call of [() => roster.update("agt_srv_h1", { name: "x" }), () => roster.update("agt_srv_h1", { description: "x" }),
      () => roster.promote("agt_srv_h1"), () => roster.delete("agt_srv_h1")])
      await expect(call()).rejects.toMatchObject({ code: "SERVER_READONLY" });
    expect((await roster.get("agt_srv_h1"))?.name).toBe("EV2");
  });

  it("follows the server: rename, role change and removal emit changes; an unchanged upsert does not", async () => {
    const { roster, path } = await setup();
    const changes: RosterChange[] = [];
    roster.observe(change => changes.push(change));
    await roster.upsertServerAgent({ hostId: "h1", name: "EV2", model: null });
    await roster.upsertServerAgent({ hostId: "h1", name: "EV2", model: null });
    await roster.renameServerAgent("h1", "测试服");
    await roster.setServerAgentModel("h1", model);
    expect((await roster.get("agt_srv_h1"))).toMatchObject({ name: "测试服", model });
    await roster.removeServerAgent("h1");
    await roster.removeServerAgent("h1");
    expect(changes.map(change => change.type)).toEqual(["added", "updated", "updated", "removed"]);
    await expect(stat(path("h1"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("sync fills missing records, keeps existing ones, and drops records whose server is gone", async () => {
    const errors: unknown[] = [];
    const { roster } = await setup(error => errors.push(error));
    await roster.upsertServerAgent({ hostId: "old", name: "Old", model: null });
    await roster.upsertServerAgent({ hostId: "keep", name: "Kept", model: null });
    await roster.syncServerAgents([{ hostId: "keep", name: "Renamed in settings", model: null }, { hostId: "new", name: "New", model }]);
    expect((await roster.get("agt_srv_old"))).toBeNull();
    expect((await roster.get("agt_srv_keep"))?.name).toBe("Kept");
    expect((await roster.get("agt_srv_new"))).toMatchObject({ name: "New", model });
    expect(errors).toHaveLength(1);
  });

  it("skips a broken server record on load and logs it", async () => {
    const dataRoot = await mkdtemp(join(tmpdir(), "roster-server-")); roots.push(dataRoot);
    const write = async (id: string, extra: object) => {
      const path = homePath(dataRoot, "agents", id, "agent.json");
      await mkdir(join(path, ".."), { recursive: true });
      await writeFile(path, JSON.stringify({ schemaVersion: 1, id, name: id, description: "", avatar: 0, model: null, scope: "global", origin: "server", createdAt: "2026-01-01T00:00:00.000Z", ...extra }));
    };
    await write("agt_srv_good", { server: { hostId: "good" } });
    await write("agt_srv_bad", { server: { hostId: "other" } });
    await write("agt_srv_nohost", {});
    const onObserverError = vi.fn();
    const roster = new AgentRoster({ dataRoot, onObserverError });
    await roster.ready();
    expect((await roster.list()).filter(agent => agent.origin === "server").map(agent => agent.id)).toEqual(["agt_srv_good"]);
    expect(onObserverError).toHaveBeenCalledTimes(2);
  });

  it("rejects a host id that is not path safe", async () => {
    const { roster } = await setup();
    await expect(roster.upsertServerAgent({ hostId: "../x", name: "n", model: null })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  });
});
