import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { homePath } from "@actspace/shared";
import { createAgentConfig, readAgentGuidance, updateAgentGuidance, removeAgentConfig, withMainRepoWrite } from "../agent-config.js";
import { runGit } from "../git.js";
import { ensureRepo, headOf } from "../repo.js";
import { parseContextTextFile } from "@actspace/context-texts";
import { cleanTempDirs, tempDir } from "./fixtures.js";

afterEach(cleanTempDirs);

it("uses committed guidance and preserves dirty and later edits", async () => {
  const root = await tempDir();
  const { repo } = await ensureRepo(root);
  await createAgentConfig(root, "agt_test", "one");
  const undo = await updateAgentGuidance(root, "agt_test", "two");
  await updateAgentGuidance(root, "agt_test", "three");
  await expect(undo()).rejects.toThrow("已被其他操作修改");
  const file = join(repo, "agents/agt_test/context/system.md");
  await writeFile(file, "draft");
  await expect(updateAgentGuidance(root, "agt_test", "overwrite")).rejects.toThrow("未提交");
  expect(await readFile(file, "utf8")).toBe("draft");
  expect(await readAgentGuidance(root, "agt_test")).toBe("three");
});

it("serializes concurrent lifecycle commits and leaves unrelated staged/unstaged changes intact", async () => {
  const dataRoot = await tempDir();
  const { repo } = await ensureRepo(dataRoot);
  await writeFile(join(repo, "user.txt"), "staged");
  await runGit(repo, ["add", "--", "user.txt"]);
  await writeFile(join(repo, "user.txt"), "unstaged");
  await Promise.all([createAgentConfig(dataRoot, "agt_a", "a"), createAgentConfig(dataRoot, "agt_b", "b")]);
  const path = "agents/agt_b/context/system.md";
  expect(parseContextTextFile((await runGit(repo, ["show", `main:${path}`])).stdout)).toMatchObject({ mode: "append", text: "b" });
  // A retry after interruption between filesystem deletion and its git commit must finish the same explicit deletion.
  await rm(join(repo, "agents/agt_a"), { recursive: true });
  await removeAgentConfig(dataRoot, "agt_a");
  expect((await runGit(repo, ["ls-tree", "-r", "--name-only", "main", "agents/agt_a"])).stdout).toBe("");
  expect((await runGit(repo, ["show", ":user.txt"])).stdout).toBe("staged");
  expect(await readFile(join(repo, "user.txt"), "utf8")).toBe("unstaged");
  expect((await runGit(repo, ["status", "--porcelain"])).stdout.trim()).toBe("AM user.txt");
});

it("shares the lifecycle/merge lock across equivalent data-root paths and releases it after failure", async () => {
  const dataRoot = await tempDir();
  let release!: () => void;
  const held = withMainRepoWrite(dataRoot, () => new Promise<void>(resolve => { release = resolve; }));
  await Promise.resolve();
  let entered = false;
  const queued = withMainRepoWrite(join(dataRoot, "."), async () => { entered = true; throw new Error("probe"); });
  await Promise.resolve();
  expect(entered).toBe(false);
  release();
  await held;
  await expect(queued).rejects.toThrow("probe");
  await expect(withMainRepoWrite(dataRoot, async () => "next")).resolves.toBe("next");
});

it("does not overwrite an existing Agent directory or write the base Harness", async () => {
  const dataRoot = await tempDir();
  const { repo } = await ensureRepo(dataRoot);
  await createAgentConfig(dataRoot, "agt_existing", "original");
  const before = await headOf(repo);
  await expect(createAgentConfig(dataRoot, "agt_existing", "replacement")).rejects.toThrow("already exists");
  expect(await headOf(repo)).toBe(before);
  expect((await runGit(repo, ["status", "--porcelain"])).stdout).toBe("");
  expect(() => createAgentConfig(dataRoot, "main", "base")).toThrow();
});

it("does not adopt symlinked legacy guidance even with coordinator membership", async () => {
  const dataRoot = await tempDir();
  const { repo } = await ensureRepo(dataRoot);
  const id = "agt_symlink";
  const writeJson = async (path: string, value: unknown) => { await mkdir(path, { recursive: true }); await writeFile(join(path, path.includes("spaces") ? "space.json" : "agent.json"), JSON.stringify(value)); };
  await writeJson(homePath(dataRoot, "agents", id), { schemaVersion: 1, id, origin: "coordinator", scope: { space: "spc_old" } });
  await writeJson(homePath(dataRoot, "spaces", "spc_old"), { schemaVersion: 1, id: "spc_old", members: [{ agentId: id, addedBy: "coordinator" }] });
  const external = join(dataRoot, "external");
  await mkdir(external);
  await writeFile(join(external, "system.md"), "user content");
  await mkdir(join(repo, "agents", id), { recursive: true });
  await symlink(external, join(repo, "agents", id, "context"), "junction");
  const before = await headOf(repo);
  // An untracked directory symlink appears as context, not as the allowlisted system.md file.
  const { repairLegacyAgentGuidance } = await import("../agent-config.js");
  await withMainRepoWrite(dataRoot, () => repairLegacyAgentGuidance(dataRoot));
  expect(await headOf(repo)).toBe(before);
  expect(await readFile(join(external, "system.md"), "utf8")).toBe("user content");
});
