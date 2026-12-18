import { recordMainHead } from "../main-head.js";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { homePath } from "@actspace/shared";
import { agentProfileFile, agentTag, editBelongsTo, editKey, reserveAgentId } from "../agent-layout.js";
import { copyBundlePackage } from "../copy-bundle.js";
import { readEdit, startEdit } from "../edits.js";
import { evolutionHistory } from "../evolution-history.js";
import { runGit } from "../git.js";
import { discardEdit, history, mergeEdit, parseCommitMessage } from "../merge.js";
import { readRepoAt } from "../read.js";
import { ensureRepo, harnessPaths, headOf, INITIAL_PROFILE } from "../repo.js";
import { sharedPackageFailures } from "../shared-packages.js";
import { commitWorktree } from "../submit.js";
import { cleanTempDirs, tempDir } from "./fixtures.js";
import { removeAgentConfig } from "../agent-config.js";

afterEach(cleanTempDirs);

const X = "agt_xxxxxxxxxxxx";
const Y = "agt_yyyyyyyyyyyy";

async function write(root: string, file: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, file)), { recursive: true });
  await writeFile(join(root, file), content);
}

/** A pool with `shared` (X and Y both enable it) and `mine` (only X). */
async function pool() {
  const dataRoot = await tempDir("actspace-data-");
  const { repo } = harnessPaths(dataRoot);
  await ensureRepo(dataRoot);
  const manifest = (name: string) => `${JSON.stringify({ id: `custom.${name}.tools` })}\n`;
  for (const name of ["shared", "mine"]) {
    await write(repo, `bundles/${name}/package.json`, `${JSON.stringify({ name, version: "1.0.0", description: name, type: "module" })}\n`);
    await write(repo, `bundles/${name}/plugins/tools/manifest.json`, manifest(name));
    await write(repo, `bundles/${name}/patch.yml`, "[]\n");
  }
  await write(repo, agentProfileFile(X), "bundles:\n  - shared\n  - mine\noverrides: []\n");
  await write(repo, agentProfileFile(Y), "bundles:\n  - shared\noverrides: []\n");
  await runGit(repo, ["add", "-A"]);
  await runGit(repo, ["commit", "-m", "两个 Agent 的配置"]);
  await recordMainHead(dataRoot, (await headOf(repo))!);
  return { dataRoot, repo };
}

const MERGE = { kind: "修改", bundle: "mine", summary: "改一下", changes: ["改"], verification: ["检查通过"] } as const;

describe("edit keys are per Agent", () => {
  it("keeps the base's names and prefixes an Agent's with its tag", () => {
    expect(editKey(undefined, "weather")).toBe("weather");
    expect(editKey("main", "weather")).toBe("weather");
    expect(editKey(X, "weather")).toBe(`${agentTag(X)}-weather`);
    expect(agentTag(X)).not.toBe(agentTag(Y));
    expect(editBelongsTo({}, undefined)).toBe(true);
    expect(editBelongsTo({ agentId: X }, undefined)).toBe(false);
    expect(reserveAgentId()).toMatch(/^agt_/);
  });

  it("two Agents can each have an edit with the same name", async () => {
    const { dataRoot } = await pool();
    const a = (await startEdit(dataRoot, { name: "tune", purpose: "X 的", sessionId: "s1", agentId: X })).record;
    const b = (await startEdit(dataRoot, { name: "tune", purpose: "Y 的", sessionId: "s2", agentId: Y })).record;
    expect(a.name).not.toBe(b.name);
    expect([a.displayName, b.displayName]).toEqual(["tune", "tune"]);
    expect([a.agentId, b.agentId]).toEqual([X, Y]);
    expect(a.worktree).not.toBe(b.worktree);
    expect((await readEdit(dataRoot, a.name))?.agentId).toBe(X);
  });
});

describe("an Agent's view of the repository", () => {
  it("reads its own harness.yml and context/ as the last package, and hides the other Agents", async () => {
    const { dataRoot, repo } = await pool();
    await write(repo, `agents/${X}/context/rules.md`, "X 自己的规则\n");
    await runGit(repo, ["add", "-A"]);
    await runGit(repo, ["commit", "-m", "X 的文本"]);
    await recordMainHead(dataRoot, (await headOf(repo))!);
    const view = await readRepoAt(dataRoot, "main", X);
    expect(view.ok ? [] : view.failures).toEqual([]);
    if (!view.ok) return;
    expect(view.value.profile.bundles).toEqual(["shared", "mine", "agent-context"]);
    expect([...view.value.bundles.keys()]).toEqual(["shared", "mine", "agent-context"]);
    const other = await readRepoAt(dataRoot, "main", Y);
    expect(other.ok && other.value.profile.bundles).toEqual(["shared"]);
    // An Agent that never wrote anything starts from the built-in Harness.
    const fresh = await readRepoAt(dataRoot, "main", "agt_zzzzzzzzzzzz");
    expect(fresh.ok && fresh.value.profile.bundles).toEqual([]);
  });
});

describe("the shared-package rule", () => {
  async function editFiles(dataRoot: string, agentId: string, files: Record<string, string>) {
    const record = (await startEdit(dataRoot, { name: "change", purpose: "改", sessionId: "s", agentId })).record;
    for (const [file, content] of Object.entries(files)) await write(record.worktree, file, content);
    await runGit(record.worktree, ["add", "-A"]);
    await runGit(record.worktree, ["commit", "-m", "wip"]);
    return record;
  }

  it("refuses to change a package another Agent also enables", async () => {
    const { dataRoot } = await pool();
    const record = await editFiles(dataRoot, X, { "bundles/shared/patch.yml": "# 改过\n[]\n" });
    const failures = await sharedPackageFailures({ dataRoot, branch: record.branch, agentId: X });
    expect(failures).toHaveLength(1);
    expect(failures[0]!.message).toContain("shared");
    expect(failures[0]).toMatchObject({ check: "shared-bundle", nextStep: "" });
  });

  it("lets an Agent change a package only it enables, and add a new one", async () => {
    const { dataRoot } = await pool();
    const record = await editFiles(dataRoot, X, { "bundles/mine/patch.yml": "# 改过\n[]\n", "bundles/new-one/package.json": "{}\n" });
    expect(await sharedPackageFailures({ dataRoot, branch: record.branch, agentId: X })).toEqual([]);
  });

  it("the base is not subject to it", async () => {
    const { dataRoot } = await pool();
    const record = (await startEdit(dataRoot, { name: "base-change", purpose: "改", sessionId: "s" })).record;
    await write(record.worktree, "bundles/shared/patch.yml", "# 改过\n[]\n");
    await runGit(record.worktree, ["add", "-A"]);
    await runGit(record.worktree, ["commit", "-m", "wip"]);
    expect(await sharedPackageFailures({ dataRoot, branch: record.branch, agentId: undefined })).toEqual([]);
  });

  it("copying the package and switching to the copy passes", async () => {
    const { dataRoot } = await pool();
    const record = (await startEdit(dataRoot, { name: "change", purpose: "改", sessionId: "s", agentId: X })).record;
    await write(record.worktree, "bundles/shared/patch.yml", "# 只给 X\n[]\n");
    await copyBundlePackage({ worktree: record.worktree, from: "shared", to: "shared-x", agentId: X, base: "main" });
    await runGit(record.worktree, ["add", "-A"]);
    await runGit(record.worktree, ["commit", "-m", "copy"]);
    // The copy has the edit and the renamed id; the original is what everyone else uses; X now enables the copy.
    expect(await readFile(join(record.worktree, "bundles/shared-x/patch.yml"), "utf8")).toContain("只给 X");
    expect(await readFile(join(record.worktree, "bundles/shared/patch.yml"), "utf8")).toBe("[]\n");
    expect(JSON.parse(await readFile(join(record.worktree, "bundles/shared-x/plugins/tools/manifest.json"), "utf8")).id).toBe("custom.shared-x.tools");
    expect(await readFile(join(record.worktree, agentProfileFile(X)), "utf8")).toMatch(/shared-x/);
    expect(await sharedPackageFailures({ dataRoot, branch: record.branch, agentId: X })).toEqual([]);
  });

  it("is checked again at merge, when another Agent started to use the package after the submit check", async () => {
    const { dataRoot, repo } = await pool();
    const record = await editFiles(dataRoot, X, { "bundles/mine/patch.yml": "# 改过\n[]\n" });
    // Y starts to enable `mine` on main after X's edit was checked.
    await write(repo, agentProfileFile(Y), "bundles:\n  - shared\n  - mine\noverrides: []\n");
    await runGit(repo, ["add", "-A"]);
    await runGit(repo, ["commit", "-m", "Y 也用 mine"]);
    await recordMainHead(dataRoot, (await headOf(repo))!);
    const edit = (await readEdit(dataRoot, record.name))!;
    const result = await mergeEdit(dataRoot, edit, MERGE);
    expect(result.status).toBe("blocked");
  });
});

describe("what main records about the Agent", () => {
  async function approve(dataRoot: string, agentId: string, file: string, content: string, name = "tune") {
    const record = (await startEdit(dataRoot, { name, purpose: `${agentId} 的改进`, sessionId: "s", agentId })).record;
    await write(record.worktree, file, content);
    const committed = await commitWorktree(record, "改");
    expect(committed.status).toBe("committed");
    const result = await mergeEdit(dataRoot, (await readEdit(dataRoot, record.name))!, MERGE);
    expect(result.status).toBe("merged");
    return record;
  }

  it("writes an Agent line in the commit, and the history filters by Agent", async () => {
    const { dataRoot, repo } = await pool();
    await approve(dataRoot, X, "bundles/mine/patch.yml", "# 改过\n[]\n");
    const head = (await runGit(repo, ["log", "-1", "--format=%B"])).stdout;
    expect(head).toContain(`Agent: ${X}`);
    expect(parseCommitMessage(head)?.agent).toBe(X);
    const all = await evolutionHistory(dataRoot);
    expect(all.map(entry => entry.agentId)).toContain(X);
    expect(await evolutionHistory(dataRoot, { agentId: X })).toHaveLength(1);
    expect(await evolutionHistory(dataRoot, { agentId: Y })).toEqual([]);
    expect(await evolutionHistory(dataRoot, { agentId: "main" })).toEqual([]);
  });

  it("archives a discarded Agent edit under that Agent", async () => {
    const { dataRoot } = await pool();
    const record = (await startEdit(dataRoot, { name: "tune", purpose: "放弃的", sessionId: "s", agentId: Y })).record;
    await discardEdit(dataRoot, record, "不要了");
    const archived = (await history(dataRoot, "all")).archived;
    expect(archived.map(item => item.detail.agent)).toEqual([Y]);
    expect(await evolutionHistory(dataRoot, { agentId: X })).toEqual([]);
    expect(await evolutionHistory(dataRoot, { agentId: Y })).toHaveLength(1);
  });

  it("an Agent lifecycle deletion is committed before the next merge", async () => {
    const { dataRoot, repo } = await pool();
    await removeAgentConfig(dataRoot, Y);
    expect((await runGit(repo, ["status", "--porcelain"])).stdout).toBe("");
    await approve(dataRoot, X, "bundles/mine/patch.yml", "# 改过\n[]\n");
    expect((await runGit(repo, ["status", "--porcelain"])).stdout.trim()).toBe("");
    const tracked = (await runGit(repo, ["ls-files", "agents"])).stdout;
    expect(tracked).toContain(X);
    expect(tracked).not.toContain(Y);
  });

  it("does not adopt a user's uncommitted configuration deletion while the Agent identity still exists", async () => {
    const { dataRoot, repo } = await pool();
    await write(homePath(dataRoot, "agents"), `${Y}/agent.json`, "{}");
    await rm(join(repo, "agents", Y), { recursive: true, force: true });
    const before = await headOf(repo);
    const record = (await startEdit(dataRoot, { name: "tune", purpose: "改", sessionId: "s", agentId: X })).record;
    await write(record.worktree, "bundles/mine/patch.yml", "# 改过\n[]\n");
    await commitWorktree(record, "改");
    expect(await mergeEdit(dataRoot, record, MERGE)).toMatchObject({ status: "blocked" });
    expect(await headOf(repo)).toBe(before);
    expect((await runGit(repo, ["status", "--porcelain"])).stdout).toContain(`agents/${Y}`);
  });

  it("anything else that is not committed still blocks the merge", async () => {
    const { dataRoot, repo } = await pool();
    await write(repo, "stray.txt", "手改\n");
    const record = (await startEdit(dataRoot, { name: "tune", purpose: "改", sessionId: "s", agentId: X })).record;
    await write(record.worktree, "bundles/mine/patch.yml", "# 改过\n[]\n");
    await commitWorktree(record, "改");
    expect((await mergeEdit(dataRoot, (await readEdit(dataRoot, record.name))!, MERGE)).status).toBe("blocked");
    expect(await headOf(repo)).toBeTruthy();
    expect(INITIAL_PROFILE).toContain("bundles");
  });
});
