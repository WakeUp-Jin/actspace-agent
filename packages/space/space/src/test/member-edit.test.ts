import { mkdir, readFile, realpath, symlink } from "node:fs/promises";
import { join } from "node:path";
import { homePath } from "@actspace/shared";
import { expect, it, vi } from "vitest";
import { begin, fixture } from "./helpers.js";
import { sessionFacts } from "../session-state.js";

const create = { name: "Dev", description: "Build", guidance: "Before" };
async function setup() {
  const f = await fixture({ models: () => [
    { key: "test:one", label: "One", reasoningEfforts: ["high"], thinkingDefault: false },
    { key: "test:two", label: "Two", reasoningEfforts: ["max"], thinkingDefault: true },
  ] });
  const root = await realpath(f.root);
  const { space: { id } } = await f.service.create({ name: "Local", workDir: root });
  await mkdir(join(root, "app"));
  return { ...f, id, root };
}

it("creates and edits one local member without changing its session or omitted fields", async () => {
  const f = await setup();
  const { agent, member } = await f.service.addMember(f.id, { addedBy: "coordinator",
    create: { ...create, model: "test:one", reasoningEffort: "high", workDir: "app" } });
  expect(agent.model).toEqual({ model: "test:one", thinking: "high" });
  await f.service.updateMember(f.id, agent.id, { model: "test:one" });
  expect((await f.roster.get(agent.id))?.model?.thinking).toBe("high");
  const session = await f.runtime.open(member.sessionId);
  expect(session.header.cwd).toBe(join(f.root, "app"));
  await f.service.updateMember(f.id, agent.id, { model: "test:two", workDir: ".", name: "Tester", guidance: "After" });
  expect(sessionFacts(session).workspaceRoot).toBe(f.root);
  expect((await f.roster.get(agent.id))?.model).toEqual({ model: "test:two", thinking: null });
  await f.service.updateMember(f.id, agent.id, { reasoningEffort: "max" });
  expect(await f.roster.get(agent.id)).toMatchObject({ name: "Tester", description: "Build", model: { model: "test:two", thinking: "max" } });
  expect(await readFile(homePath(f.root, "harnessRepo", "agents", agent.id, "context", "system.md"), "utf8")).toContain("After");
  expect((await (await f.reopen()).get(f.id))?.members[0]).toMatchObject({ name: "Tester", sessionId: member.sessionId });
});

it("rejects invalid models, efforts, escaped paths, global and foreign members and busy workspace changes", async () => {
  const f = await setup();
  await symlink(join(f.root, ".."), join(f.root, "escape"), "junction");
  for (const patch of [{ model: "test:no" }, { model: "test:one", reasoningEffort: "max" }, { workDir: "escape" }])
    await expect(f.service.addMember(f.id, { addedBy: "coordinator", create: { ...create, ...patch } })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  const { agent, member } = await f.service.addMember(f.id, { addedBy: "coordinator", create });
  await expect(f.service.updateMember(f.detail.space.id, f.agent.id, { name: "bad" })).rejects.toThrow();
  await expect(f.service.updateMember(f.detail.space.id, agent.id, { name: "bad" })).rejects.toThrow();
  for (const patch of [{}, { name: "bad", workDir: ".." }, { name: "bad", model: "test:one", reasoningEffort: "max" }])
    await expect(f.service.updateMember(f.id, agent.id, patch)).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  vi.mocked(f.runtime.workspace).mockRejectedValueOnce(new Error("busy"));
  await expect(f.service.updateMember(f.id, agent.id, { name: "bad", workDir: "app" })).rejects.toThrow("busy");
  await begin(await f.runtime.open(member.sessionId));
  await expect(f.service.updateMember(f.id, agent.id, { workDir: "app" })).rejects.toMatchObject({ code: "CONFLICT" });
  expect((await f.roster.get(agent.id))?.name).toBe("Dev");
  await f.service.updateMember(f.id, agent.id, { model: "test:one" });
  expect((await f.roster.get(agent.id))?.model?.model).toBe("test:one");
});

it("refuses a new or renamed local member whose name another member of the Space already has", async () => {
  const f = await setup();
  const { agent } = await f.service.addMember(f.id, { addedBy: "coordinator", create });
  await expect(f.service.addMember(f.id, { addedBy: "coordinator", create: { ...create, name: " dev " } }))
    .rejects.toMatchObject({ code: "INVALID_ARGUMENT", message: expect.stringContaining("已经有成员叫「dev」") });
  expect((await f.service.get(f.id))?.members).toHaveLength(1);
  const other = await f.service.addMember(f.id, { addedBy: "coordinator", create: { ...create, name: "Dev UI" } });
  await expect(f.service.updateMember(f.id, other.agent.id, { name: "Dev" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  expect((await f.roster.get(other.agent.id))?.name).toBe("Dev UI");
  // Keeping its own name while changing something else is not a clash.
  await f.service.updateMember(f.id, agent.id, { name: "Dev", description: "App" });
  expect(await f.roster.get(agent.id)).toMatchObject({ name: "Dev", description: "App" });
});

it("rolls back a combined edit and refuses edits after promotion or archive", async () => {
  const f = await setup();
  const { agent, member } = await f.service.addMember(f.id, { addedBy: "coordinator", create });
  const session = await f.runtime.open(member.sessionId);
  f.runtime.clearModelOverride = async () => { throw new Error("model failure"); };
  await expect(f.service.updateMember(f.id, agent.id, { name: "Bad", model: "test:one", workDir: "app", guidance: "Changed" }))
    .rejects.toThrow("model failure");
  expect((await f.roster.get(agent.id))?.name).toBe("Dev");
  expect(sessionFacts(session).workspaceRoot).toBe(f.root);
  expect(await f.service.workerGuidance(member.sessionId)).toBe("Before");
  await f.roster.promote(agent.id);
  await expect(f.service.updateMember(f.id, agent.id, { guidance: "Not allowed" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  await f.service.archive(f.id);
  await expect(f.service.updateMember(f.id, agent.id, { name: "Bad" })).rejects.toMatchObject({ code: "ARCHIVED" });
});
