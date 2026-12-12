import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { AgentRoster } from "../service.js";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

it("keeps the built-in engine Agents in memory in an ephemeral run and writes one only when it is changed", async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), "roster-ephemeral-")); roots.push(dataRoot);
  const roster = new AgentRoster({ dataRoot, ephemeral: true });
  await roster.ready();
  expect((await roster.list()).map(agent => agent.id)).toEqual(["agt_main", "agt_claude-code", "agt_codex"]);
  expect(await readdir(dataRoot)).toEqual([]);
  await roster.update("agt_codex", { engineModel: { model: "gpt-6.1-sol" } });
  expect(await readdir(join(dataRoot, "agents"))).toEqual(["agt_codex"]);
  expect((await new AgentRoster({ dataRoot }).get("agt_codex"))?.engineModel).toEqual({ model: "gpt-6.1-sol" });
});
