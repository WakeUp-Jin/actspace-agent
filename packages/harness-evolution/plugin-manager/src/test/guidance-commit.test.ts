import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createAgentConfig, runGit } from "@actspace/harness-repo";
import { readApprovedState } from "@actspace/boot";
import { loadArtifact } from "@actspace/harness-control";
import { homePath } from "@actspace/shared";
import { checkoutEdit, commitFiles, setup } from "./edits-fixture.js";
import { cleanTempDirs } from "./fixtures.js";

afterEach(cleanTempDirs);

it.each([false, true])("approves, checks, builds and merges private text with %s legacy guidance", async (legacy) => {
  const t = await setup();
  t.texts.register({ id: "tool/read_file/description", text: "Read a file", variables: [], resident: true, owner: { kind: "builtin", pluginId: "fixture" } });
  const id = "agt_guidance";
  const system = `agents/${id}/context/system.md`;
  if (legacy) {
    const write = async (path: string, text: string) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, text); };
    await write(join(t.repo, system), "old application guidance");
    await write(homePath(t.dataRoot, "agents", id, "agent.json"), JSON.stringify({ schemaVersion: 1, id, origin: "coordinator", scope: { space: "spc_old" } }));
    await write(homePath(t.dataRoot, "spaces", "spc_old", "space.json"), JSON.stringify({ schemaVersion: 1, id: "spc_old", members: [{ agentId: id, addedBy: "coordinator" }] }));
  } else await createAgentConfig(t.dataRoot, id, "new application guidance");
  const edits = t.another({ agents: {
    targetOf: () => ({ kind: "agent", agentId: id }), exists: async () => true,
    nameOf: async () => "Guided worker", create: async () => {}, adopt: async () => {}, remove: async () => {},
  }, harness: { running: () => undefined, users: () => 0, onIdle: () => () => {} } });
  await edits.open();
  const { record } = await checkoutEdit(edits, { name: "private-text", purpose: "private improvement", sessionId: "worker" });
  const path = `agents/${id}/context/tool/read_file/description.md`;
  await mkdir(dirname(join(record.worktree, path)), { recursive: true });
  await writeFile(join(record.worktree, path), "---\nmode: append\n---\nprivate improvement");
  await commitFiles(record);
  const result = await edits.submit("private-text", "private improvement", {}, {}, { sessionId: "worker" });
  expect(result.failures ?? []).toEqual([]);
  expect(result).toMatchObject({ application: "applied" });
  expect(t.approvals).toHaveLength(1);
  expect((await runGit(t.repo, ["show", `main:${path}`])).stdout).toContain("private improvement");
  expect((await runGit(t.repo, ["show", `main:${system}`])).stdout).toBe(`---\nmode: append\n---\n${legacy ? "old" : "new"} application guidance`);
  const artifactId = (await readApprovedState(t.dataRoot, id)).approved?.bundles["agent-context"];
  expect(artifactId).toBeTruthy();
  const artifact = await loadArtifact(join(t.dataRoot, "artifacts"), artifactId!);
  expect(await readFile(join(artifact.root, "context/system.md"), "utf8")).toContain(`${legacy ? "old" : "new"} application guidance`);
  expect((await runGit(t.repo, ["status", "--porcelain"])).stdout).toBe("");
  expect(await readFile(join(t.repo, path), "utf8")).toContain("private improvement");
}, 60_000);
