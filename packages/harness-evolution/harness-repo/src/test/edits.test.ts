import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { editsDir, isEditInputError, listEdits, readEdit, removeEdit, startEdit } from "../edits.js";
import { runGit } from "../git.js";
import { ensureRepo, harnessPaths, headOf } from "../repo.js";
import { BUILTIN_MANIFESTS, cleanTempDirs, requireSources, tempDir } from "./fixtures.js";

afterEach(cleanTempDirs);

async function setup(): Promise<{ dataRoot: string }> {
  return { dataRoot: await tempDir() };
}
const base = { purpose: "试一下", sessionId: "session-1" };

it.each(["apply-in-place", "apply-swap"])("reads legacy failure stage %s as apply", async stage => {
  const { dataRoot } = await setup();
  const { record } = await startEdit(dataRoot, { name: "legacy", ...base });
  await writeFile(join(editsDir(dataRoot), "legacy.json"), JSON.stringify({ ...record, failure: { stage, message: "old failure", nextStep: "fix" } }));
  expect((await readEdit(dataRoot, "legacy"))?.failure).toMatchObject({ stage: "apply", message: "old failure" });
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
    expect(result.record).toEqual({ schemaVersion: 1, name: "weather-tools", purpose: "试一下", branch: "edit/weather-tools", worktree: join(worktrees, "weather-tools"), baseCommit: main, sessionId: "session-1", status: "editing" });
    expect(result.nextStep).toContain("actspace-docs");
    expect(result.nextStep).toContain(join(worktrees, "weather-tools"));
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
    const first = await startEdit(dataRoot, { name: "read-tweak", ...base }, builtin);
    expect(first.copied).toEqual([]);
    const second = await startEdit(dataRoot, { name: "read-tweak", ...base, copy: ["filesystem-read"] }, builtin);
    const plugin = join(first.record.worktree, "bundles/read-tweak/plugins/filesystem-read/src/plugin.ts");
    expect(second.copied).toContain("bundles/read-tweak/plugins/filesystem-read/src/plugin.ts");
    await writeFile(plugin, "// mine\n");
    const third = await startEdit(dataRoot, { name: "read-tweak", ...base, copy: ["filesystem-read"] }, builtin);
    expect(third.copied).toEqual([]);
    expect(await readFile(plugin, "utf8")).toBe("// mine\n");
  });

  it("rejects unknown copy ids before creating anything", async () => {
    const builtin = { sourcesRoot: requireSources(), builtinManifests: BUILTIN_MANIFESTS };
    const { dataRoot } = await setup();
    await expect(startEdit(dataRoot, { name: "bad-copy", ...base, copy: ["nope"] }, builtin)).rejects.toThrow(/nope/);
    expect(await readEdit(dataRoot, "bad-copy")).toBeUndefined();
    expect(existsSync(join(harnessPaths(dataRoot).worktrees, "bad-copy"))).toBe(false);
  });

  it("reverts an approved commit into the new worktree", async () => {
    const { dataRoot } = await setup();
    const commit = await commitOnMain(dataRoot, "notes.txt", "one\n", "add notes");
    const result = await startEdit(dataRoot, { name: "undo-notes", ...base, revert: commit });
    expect(result.failure).toBeUndefined();
    expect(existsSync(join(result.record.worktree, "notes.txt"))).toBe(false);
    expect(result.record.baseCommit).toBe(commit);
  });

  it("returns a sync failure with conflict markers when the revert conflicts", async () => {
    const { dataRoot } = await setup();
    await commitOnMain(dataRoot, "notes.txt", "one\n", "add notes");
    const commit = await commitOnMain(dataRoot, "notes.txt", "two\n", "change notes");
    await commitOnMain(dataRoot, "notes.txt", "three\n", "change notes again");
    const result = await startEdit(dataRoot, { name: "undo-notes", ...base, revert: commit });
    expect(result.failure?.stage).toBe("sync");
    expect(result.failure?.message).toContain("notes.txt");
    expect(result.nextStep).toContain("冲突");
    expect(await readFile(join(result.record.worktree, "notes.txt"), "utf8")).toContain("<<<<<<<");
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
