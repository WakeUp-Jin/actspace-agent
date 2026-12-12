import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { homePath, type AgentPatch } from "@actspace/shared";
import { AgentRoster } from "../service.js";
import { immutableRecord } from "../storage.js";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function setup() {
  const dataRoot = await mkdtemp(join(tmpdir(), "roster-builtin-")); roots.push(dataRoot);
  const roster = new AgentRoster({ dataRoot, listSessionsByAgent: async () => ({ items: [] }) });
  await roster.ready();
  return { dataRoot, roster, path: (id = "agt_codex") => homePath(dataRoot, "agents", id, "agent.json") };
}

describe("built-in engine Agents", () => {
  it("seeds three global identities on empty startup, visible in list and detail without Harness directories", async () => {
    const { dataRoot, roster, path } = await setup();
    expect(await roster.list()).toMatchObject([
      { id: "agt_main", name: "ActSpace", scope: "global", origin: "builtin", model: null },
      { id: "agt_claude-code", name: "Claude Code", scope: "global", origin: "builtin", engine: "claude-code" },
      { id: "agt_codex", name: "Codex", scope: "global", origin: "builtin", engine: "codex" },
    ]);
    for (const agent of await roster.list()) {
      expect(agent.engineModel).toBeUndefined();
      expect(JSON.parse(await readFile(path(agent.id), "utf8"))).toEqual(agent);
      expect((await roster.detail(agent.id))?.agent).toEqual(agent);
    }
    expect(await readdir(dataRoot)).toEqual(["agents"]);
  });

  it("preserves existing records byte for byte, including a previously chosen model", async () => {
    const { dataRoot, roster, path } = await setup();
    const record = { ...await roster.get("agt_claude-code"), engineModel: { model: "opus" } };
    const bytes = JSON.stringify(record);
    await writeFile(path("agt_claude-code"), bytes);
    const restarted = new AgentRoster({ dataRoot });
    expect((await restarted.get("agt_claude-code"))?.engineModel).toEqual({ model: "opus" });
    expect(await readFile(path("agt_claude-code"), "utf8")).toBe(bytes);
  });

  it("saves engine model changes, snapshots callers and reads them after restart", async () => {
    const { dataRoot, roster } = await setup();
    const engineModel = { model: "gpt-6.1-sol", effort: "high" };
    const updating = roster.update("agt_codex", { engineModel });
    engineModel.model = "mutated";
    const saved = await updating;
    expect(saved.engineModel).toEqual({ model: "gpt-6.1-sol", effort: "high" });
    expect(Object.isFrozen(saved.engineModel)).toBe(true);
    expect((await new AgentRoster({ dataRoot }).get("agt_codex"))?.engineModel).toEqual(saved.engineModel);
    expect((await roster.update("agt_codex", { engineModel: { model: "", effort: "" } })).engineModel).toEqual({});
    expect((await new AgentRoster({ dataRoot }).get("agt_codex"))?.engineModel).toEqual({});
  });

  it.each(["name", "description", "avatar", "model", "engine", "origin", "scope", "id"])("rejects a built-in %s patch before writing", async key => {
    const { roster, path } = await setup();
    const bytes = await readFile(path(), "utf8");
    const patch = { engineModel: { model: "opus" }, [key]: key === "name" ? "X" : undefined } as AgentPatch;
    await expect(roster.update("agt_codex", patch)).rejects.toMatchObject({ code: "BUILTIN_READONLY" });
    expect(await readFile(path(), "utf8")).toBe(bytes);
  });

  it("refuses delete and promote without touching identity or configuration", async () => {
    const { roster, path } = await setup();
    const bytes = await readFile(path("agt_claude-code"), "utf8");
    await expect(roster.delete("agt_claude-code")).rejects.toMatchObject({ code: "BUILTIN_READONLY" });
    await expect(roster.promote("agt_claude-code", { name: "Renamed" })).rejects.toMatchObject({ code: "BUILTIN_READONLY" });
    expect((await stat(join(path("agt_claude-code"), ".."))).isDirectory()).toBe(true);
    expect(await readFile(path("agt_claude-code"), "utf8")).toBe(bytes);
  });

  it("preflights deleteLocal against any built-in records in a local scope", async () => {
    const { dataRoot, roster, path } = await setup();
    const scope = { space: "spc_one" };
    const ordinary = await roster.create({ id: "agt_aaa", name: "Local", scope });
    await writeFile(path(), JSON.stringify({ ...await roster.get("agt_codex"), scope }));
    const restarted = new AgentRoster({ dataRoot });
    await expect(restarted.deleteLocal(scope)).rejects.toMatchObject({ code: "BUILTIN_READONLY" });
    expect(await restarted.get(ordinary.id)).toEqual(ordinary);
    expect(await readFile(path(ordinary.id), "utf8")).toBeTruthy();
  });

  it("keeps an invalid built-in file intact while skipping its record", async () => {
    const { dataRoot, roster, path } = await setup();
    const bytes = JSON.stringify({ ...await roster.get("agt_codex"), engine: "foo" });
    await writeFile(path(), bytes);
    const onObserverError = vi.fn();
    const restarted = new AgentRoster({ dataRoot, onObserverError });
    expect(await restarted.get("agt_codex")).toBeNull();
    expect(await readFile(path(), "utf8")).toBe(bytes);
    expect(onObserverError).toHaveBeenCalledTimes(1);
  });

  it.each([null, [], "opus", { model: 1 }, { effort: false }])("rejects invalid engineModel %j without writing", async engineModel => {
    const { roster, path } = await setup();
    const bytes = await readFile(path(), "utf8");
    await expect(roster.update("agt_codex", { engineModel } as unknown as AgentPatch)).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(await readFile(path(), "utf8")).toBe(bytes);
  });

  it.each([{ engine: "foo" }, { engineModel: [] }, { engineModel: null }, { engineModel: { effort: 1 } }])("rejects and skips a stored record with invalid engine fields %j and reports it", async fields => {
    const { dataRoot, roster, path } = await setup();
    const ordinary = await roster.create({ name: "Bad engine" });
    const invalid = { ...ordinary, ...fields };
    expect(() => immutableRecord(invalid as never)).toThrow();
    await writeFile(path(ordinary.id), JSON.stringify(invalid));
    const onObserverError = vi.fn();
    const restarted = new AgentRoster({ dataRoot, onObserverError });
    expect(await restarted.get(ordinary.id)).toBeNull();
    expect(await restarted.list()).toHaveLength(3);
    expect(onObserverError).toHaveBeenCalledWith(expect.objectContaining({ code: "INVALID_ARGUMENT", message: expect.stringContaining(ordinary.id) }));
  });
});
