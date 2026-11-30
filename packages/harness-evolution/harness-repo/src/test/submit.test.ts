import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EditRecord } from "../contracts.js";
import { startEdit } from "../edits.js";
import { runGit } from "../git.js";
import { harnessPaths, headOf } from "../repo.js";
import { commitWorktree, syncWithMain } from "../submit.js";
import { cleanTempDirs, tempDir } from "./fixtures.js";

afterEach(cleanTempDirs);

async function write(root: string, file: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, file)), { recursive: true });
  await writeFile(join(root, file), content);
}

/** Merges an edit branch into main the simple way, standing in for `mergeEdit` (T2.11). */
async function mergeToMain(home: string, edit: EditRecord): Promise<void> {
  await runGit(harnessPaths(home).repo, ["merge", "--squash", edit.branch]);
  await runGit(harnessPaths(home).repo, ["commit", "-m", `合并 ${edit.name}`]);
}

async function twoEdits() {
  const home = await tempDir();
  const dataRoot = await tempDir("actspace-data-");
  const a = (await startEdit(home, dataRoot, { name: "edit-a", purpose: "a", sessionId: "s" })).record;
  const b = (await startEdit(home, dataRoot, { name: "edit-b", purpose: "b", sessionId: "s" })).record;
  return { home, a, b };
}

describe("commitWorktree", () => {
  it("reports nothing to submit for an untouched worktree", async () => {
    const { a } = await twoEdits();
    const result = await commitWorktree(a, "空");
    expect(result.status).toBe("empty");
  });

  it("commits changes to the branch and reuses the commit when nothing new is written", async () => {
    const { home, a } = await twoEdits();
    await write(a.worktree, "bundles/x/notes.txt", "hello\n");
    const first = await commitWorktree(a, "加 notes");
    expect(first).toMatchObject({ status: "committed", created: true });
    expect(await headOf(harnessPaths(home).repo, a.branch)).toBe(first.status === "committed" ? first.commit : "");
    const second = await commitWorktree(a, "再提交一次");
    expect(second).toMatchObject({ status: "committed", created: false, commit: first.status === "committed" ? first.commit : "" });
  });
});

describe("syncWithMain", () => {
  it("is up to date when main has not moved", async () => {
    const { a } = await twoEdits();
    expect((await syncWithMain(a)).status).toBe("up-to-date");
  });

  it("merges main into a parallel edit without conflicts", async () => {
    const { home, a, b } = await twoEdits();
    await write(a.worktree, "bundles/a/a.txt", "a\n");
    await commitWorktree(a, "a");
    await mergeToMain(home, a);
    await write(b.worktree, "bundles/b/b.txt", "b\n");
    await commitWorktree(b, "b");
    const result = await syncWithMain(b);
    expect(result.status).toBe("merged");
    expect(await readFile(join(b.worktree, "bundles/a/a.txt"), "utf8")).toBe("a\n");
    expect(result.status !== "conflict" && result.base).toBe(await headOf(harnessPaths(home).repo));
  });

  it("returns the conflicting files and leaves markers when both edits change the same line", async () => {
    const { home, a, b } = await twoEdits();
    await write(a.worktree, "harness.yml", "bundles: [a]\noverrides: []\n");
    await commitWorktree(a, "a");
    await mergeToMain(home, a);
    await write(b.worktree, "harness.yml", "bundles: [b]\noverrides: []\n");
    await commitWorktree(b, "b");
    const result = await syncWithMain(b);
    expect(result.status).toBe("conflict");
    if (result.status !== "conflict") return;
    expect(result.conflicts).toEqual(["harness.yml"]);
    expect(result.result.application).toBe("conflict");
    expect(result.result.failures?.[0]?.stage).toBe("sync");
    const text = await readFile(join(b.worktree, "harness.yml"), "utf8");
    expect(text).toContain("<<<<<<<");

    // Committing with the markers still there is refused, with the file and line.
    const refused = await commitWorktree(b, "还没解决");
    expect(refused.status).toBe("unresolved");
    if (refused.status === "unresolved") expect(refused.failures[0]).toMatchObject({ file: "harness.yml", line: 1 });

    // Resolving and committing finishes the merge; the next sync is up to date.
    await write(b.worktree, "harness.yml", "bundles: [a, b]\noverrides: []\n");
    expect((await commitWorktree(b, "解决冲突")).status).toBe("committed");
    expect((await syncWithMain(b)).status).toBe("up-to-date");
  });
});
