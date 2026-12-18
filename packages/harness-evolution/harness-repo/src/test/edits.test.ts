import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { editTrigger } from "../contracts.js";
import { archiveOldEdits, copyEditFiles, editsDir, isEditInputError, listEdits, readEdit, registerEdit, removeEdit, startEdit, writeEdit } from "../edits.js";
import { runGit } from "../git.js";
import { ensureRepo, harnessPaths, headOf } from "../repo.js";
import { BUILTIN_MANIFESTS, cleanTempDirs, requireSources, tempDir } from "./fixtures.js";

afterEach(cleanTempDirs);

async function setup(): Promise<{ dataRoot: string }> {
  return { dataRoot: await tempDir() };
}
const base = { purpose: "试一下", sessionId: "session-1" };

it("moves version 1 and its review without changing the branch or worktree", async () => {
  const { dataRoot } = await setup();
  const { record, repo } = await startEdit(dataRoot, { name: "legacy", ...base });
  const json = JSON.stringify({ ...record, schemaVersion: 1 });
  const dir = editsDir(dataRoot);
  await writeFile(join(dir, "legacy.json"), json);
  await writeFile(join(dir, "legacy.review.json"), "old review");
  await archiveOldEdits(dataRoot);
  expect(await listEdits(dataRoot)).toEqual([]);
  expect(await readFile(join(dir, "../edits-v1/legacy.json"), "utf8")).toBe(json);
  expect(await readFile(join(dir, "../edits-v1/legacy.review.json"), "utf8")).toBe("old review");
  expect(await headOf(repo, record.branch)).toBe(record.baseCommit);
  expect(existsSync(record.worktree)).toBe(true);
});

it("resumes v1 migration after moving only the review and never replaces it", async () => {
  const { dataRoot } = await setup();
  const { record } = await startEdit(dataRoot, { name: "legacy", ...base });
  const dir = editsDir(dataRoot);
  const archive = join(dir, "../edits-v1");
  const json = JSON.stringify({ ...record, schemaVersion: 1 });
  await writeFile(join(dir, "legacy.json"), json);
  await mkdir(archive);
  await writeFile(join(archive, "legacy.review.json"), "original review");
  await archiveOldEdits(dataRoot);
  await archiveOldEdits(dataRoot);
  expect(existsSync(join(dir, "legacy.json"))).toBe(false);
  expect(await readFile(join(archive, "legacy.json"), "utf8")).toBe(json);
  expect(await readFile(join(archive, "legacy.review.json"), "utf8")).toBe("original review");
});

it("leaves both v1 reviews intact if their destinations really conflict", async () => {
  const { dataRoot } = await setup();
  const { record } = await startEdit(dataRoot, { name: "legacy", ...base });
  const dir = editsDir(dataRoot);
  const archive = join(dir, "../edits-v1");
  await writeFile(join(dir, "legacy.json"), JSON.stringify({ ...record, schemaVersion: 1 }));
  await writeFile(join(dir, "legacy.review.json"), "new");
  await mkdir(archive);
  await writeFile(join(archive, "legacy.review.json"), "old");
  await expect(archiveOldEdits(dataRoot)).rejects.toThrow("已存在");
  expect(await readFile(join(dir, "legacy.review.json"), "utf8")).toBe("new");
  expect(await readFile(join(archive, "legacy.review.json"), "utf8")).toBe("old");
});

it("does not register a fresh edit over a migrated v1 branch or draft", async () => {
  const { dataRoot } = await setup();
  const input = { ...base, name: "tune", agentId: "agt_x" };
  const { record, repo } = await startEdit(dataRoot, input);
  const draft = join(record.worktree, "draft.md");
  await writeFile(draft, "old draft");
  await writeFile(join(editsDir(dataRoot), record.name + ".json"), JSON.stringify({ ...record, schemaVersion: 1 }));
  await archiveOldEdits(dataRoot);
  await expect(registerEdit(dataRoot, { ...input, purpose: "新修改" })).rejects.toThrow(record.branch);
  expect(await readEdit(dataRoot, record.name)).toBeUndefined();
  expect(await readFile(draft, "utf8")).toBe("old draft");
  expect(await headOf(repo, record.branch)).toBe(record.baseCommit);
});

it("distinguishes a preserved draft directory from an empty precreated worktree", async () => {
  const { dataRoot } = await setup();
  await ensureRepo(dataRoot);
  const { worktrees } = harnessPaths(dataRoot);
  await mkdir(join(worktrees, "empty"));
  await mkdir(join(worktrees, "draft"));
  await writeFile(join(worktrees, "draft", "note"), "old");
  await expect(registerEdit(dataRoot, { ...base, name: "draft" })).rejects.toThrow("draft");
  expect((await registerEdit(dataRoot, { ...base, name: "empty" })).existing).toBe(false);
});

/** Commits a file straight to `main` (what a merged edit leaves behind). */
async function commitOnMain(dataRoot: string, file: string, content: string, message: string): Promise<string> {
  const { repo } = await ensureRepo(dataRoot);
  await writeFile(join(repo, file), content);
  await runGit(repo, ["add", "-A"]);
  await runGit(repo, ["commit", "-m", message]);
  return (await headOf(repo)) as string;
}

describe("startEdit", () => {
  it("creates the branch, worktree and record from the current main", async () => {
    const { dataRoot } = await setup();
    const result = await startEdit(dataRoot, { name: "weather-tools", ...base });
    const { repo, worktrees } = harnessPaths(dataRoot);
    const main = await headOf(repo);
    expect(result.existing).toBe(false);
    expect(result.record).toEqual({ schemaVersion: 2, name: "weather-tools", purpose: "试一下", branch: "edit/weather-tools", worktree: join(worktrees, "weather-tools"), baseCommit: main, sessionId: "session-1", status: "editing" });
    expect(result.repo).toBe(repo);
    expect(existsSync(join(worktrees, "weather-tools", "harness.yml"))).toBe(true);
    expect((await runGit(join(worktrees, "weather-tools"), ["symbolic-ref", "--short", "HEAD"])).stdout.trim()).toBe("edit/weather-tools");
    expect(JSON.parse(await readFile(join(editsDir(dataRoot), "weather-tools.json"), "utf8"))).toEqual(result.record);
    expect(await listEdits(dataRoot)).toEqual([result.record]);
  });

  it("returns the existing record on a repeated call", async () => {
    const { dataRoot } = await setup();
    const first = await startEdit(dataRoot, { name: "weather-tools", ...base });
    await commitOnMain(dataRoot, "x.txt", "x\n", "main moved");
    const second = await startEdit(dataRoot, { name: "weather-tools", purpose: "别的目的", sessionId: "session-2" });
    expect(second.existing).toBe(true);
    expect(second.record).toEqual(first.record);
  });

  it("serialises concurrent calls for the same name", async () => {
    const { dataRoot } = await setup();
    const [a, b] = await Promise.all([startEdit(dataRoot, { name: "twice", ...base }), startEdit(dataRoot, { name: "twice", ...base })]);
    expect([a.existing, b.existing].sort()).toEqual([false, true]);
    expect(b.record).toEqual(a.record);
  });

  it("copies missing plugins on a repeated call without touching earlier copies", async () => {
    const builtin = { sourcesRoot: requireSources(), builtinManifests: BUILTIN_MANIFESTS };
    const { dataRoot } = await setup();
    const { record } = await startEdit(dataRoot, { name: "read-tweak", ...base });
    const files = await copyEditFiles(dataRoot, record, { copy: ["filesystem-read"] }, builtin);
    expect(files).toContain("bundles/read-tweak/patch.yml");
    expect(await copyEditFiles(dataRoot, record, { copy: ["filesystem-read"] }, builtin)).toEqual([]);
    await expect(copyEditFiles(dataRoot, record, { copy: ["nope"] }, builtin)).rejects.toThrow(/nope/);
  });

  it("rejects bad names", async () => {
    const { dataRoot } = await setup();
    for (const name of ["Weather", "a_b", "-x", "a".repeat(49)]) {
      const error = await startEdit(dataRoot, { name, ...base }).catch((caught: unknown) => caught);
      expect(isEditInputError(error)).toBe(true);
    }
  });

  it("removes only the record", async () => {
    const { dataRoot } = await setup();
    const { record } = await startEdit(dataRoot, { name: "gone", ...base });
    await removeEdit(dataRoot, "gone");
    expect(await readEdit(dataRoot, "gone")).toBeUndefined();
    expect(await listEdits(dataRoot)).toEqual([]);
    expect(existsSync(record.worktree)).toBe(true);
  });
});

describe("edit record status and trigger", () => {
  it("reads a version 2 record as an active edit with no note", async () => {
    const { dataRoot } = await setup();
    const { record } = await startEdit(dataRoot, { name: "old-style", ...base });
    const read = await readEdit(dataRoot, "old-style");
    expect(read).toMatchObject({ status: "editing" });
    expect(read?.trigger).toBeUndefined();
    expect(read?.statusNote).toBeUndefined();
    expect(editTrigger(read!)).toEqual({ kind: "active" });
    expect(editTrigger({ trigger: { kind: "passive", runId: "r1" } })).toEqual({ kind: "passive", runId: "r1" });
    expect(record.status).toBe("editing");
  });

  it("round trips a passive record with the new statuses", async () => {
    const { dataRoot } = await setup();
    const { record } = await startEdit(dataRoot, { name: "passive-one", ...base });
    for (const status of ["evaluating", "pending-review", "approved-queued", "needs-update", "apply-failed"] as const) {
      await writeEdit(dataRoot, { ...record, status, trigger: { kind: "passive", runId: "run-1" }, statusNote: `note for ${status}`, statusChangedAt: "2026-12-02T03:00:00.000Z" });
      expect(await readEdit(dataRoot, "passive-one")).toMatchObject({ status, trigger: { kind: "passive", runId: "run-1" }, statusNote: `note for ${status}` });
    }
  });

  it("keeps listing records next to a review file", async () => {
    const { dataRoot } = await setup();
    await startEdit(dataRoot, { name: "with-review", ...base });
    await writeFile(join(editsDir(dataRoot), "with-review.review.json"), "{}");
    expect((await listEdits(dataRoot)).map((record) => record.name)).toEqual(["with-review"]);
  });
});
