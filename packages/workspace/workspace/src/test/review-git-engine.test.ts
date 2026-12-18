import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ReviewGitEngine, runReviewGitCommand } from "../review-git-engine.js";
import { runGitCommand } from "../git/run-git.js";

const execFileAsync = promisify(execFile);
const created: string[] = [];
let gitAvailable = true;

beforeAll(async () => {
  try {
    await execFileAsync("git", ["--version"]);
  } catch {
    gitAvailable = false;
  }
});

afterEach(async () => {
  await Promise.all(created.splice(0).map((path) => rm(path, { recursive: true, force: true, maxRetries: 5 })));
});

async function makeRepo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "actspace-review-engine-"));
  created.push(root);
  if (!gitAvailable) return root;
  await git(root, ["init", "-b", "main"]);
  await git(root, ["config", "user.email", "test@example.com"]);
  await git(root, ["config", "user.name", "Actspace Test"]);
  return root;
}

async function git(cwd: string, args: string[]): Promise<string> {
  const result = await execFileAsync("git", args, { cwd });
  return String(result.stdout).trim();
}

async function commitAll(cwd: string, message: string): Promise<string> {
  await git(cwd, ["add", "."]);
  await git(cwd, ["commit", "-m", message]);
  return git(cwd, ["rev-parse", "HEAD"]);
}

function workspace(root: string) {
  return { workspaceId: "workspace-1", workspaceRoot: root };
}

describe("ReviewGitEngine", () => {
  it.runIf(process.platform === "win32")("stages long Windows paths and splits a large review into runnable git commands", async () => {
    const root = await makeRepo();
    if (!gitAvailable) return;
    const directory = join(root, ...Array(16).fill("review files 123456"));
    await mkdir(directory, { recursive: true });
    const count = 108;
    await Promise.all(Array.from({ length: count }, (_, i) => writeFile(join(directory, `记录 ${i}.txt`), `第 ${i} 行\n`)));
    const add = await runGitCommand(["-c", "core.autocrlf=false", "add", "-A"], { cwd: root, timeoutMs: 15_000, maxOutputChars: 16_384 });
    expect(add.exitCode, add.stderr).toBe(0);
    let batches = 0;
    const engine = new ReviewGitEngine({ runner: (args, options) => {
      if (args.some(arg => arg.startsWith("--unified="))) batches++;
      return runReviewGitCommand(args, options);
    } });
    const input = { ...workspace(root), generation: 1, signal: new AbortController().signal };
    const snapshot = await engine.getSnapshot({ ...input, selection: { kind: "staged" } });
    expect(snapshot.files).toHaveLength(count);
    const result = await engine.getFileDiffs({ ...input, snapshot, requests: snapshot.files.map(file => ({ fileId: file.id })) });
    expect(batches).toBeGreaterThan(1);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.outcomes).toHaveLength(count);
      expect(result.outcomes.every(item => item.status !== "failed" && item.diff.hunks.length === 1)).toBe(true);
    }
  }, 60_000);

  it.runIf(process.platform === "win32")("returns a start error for an oversized single Windows argument", async () => {
    const root = await makeRepo();
    if (!gitAvailable) return;
    const options = { cwd: root, timeoutMs: 10_000, maxOutputChars: 4096 };
    const result = await runGitCommand(["status", "--", "a".repeat(33_000)], options);
    expect(result).toMatchObject({ exitCode: null, startError: { code: "ENAMETOOLONG" } });
  });

  it("returns a typed notAvailable snapshot outside Git", async () => {
    const root = await mkdtemp(join(tmpdir(), "actspace-review-engine-"));
    created.push(root);
    const snapshot = await new ReviewGitEngine().getSnapshot({
      ...workspace(root),
      selection: { kind: "uncommitted" },
      generation: 1,
    });

    expect(snapshot.status).toBe("notAvailable");
    expect(snapshot.files).toEqual([]);
    expect(snapshot.warnings).toContainEqual(expect.objectContaining({ kind: "unsupported", message: "当前目录不是 Git 仓库。" }));
  });

  it("reports a missing workspace folder instead of claiming Git is unavailable", async () => {
    const root = await mkdtemp(join(tmpdir(), "actspace-review-engine-missing-"));
    await rm(root, { recursive: true, force: true });
    const snapshot = await new ReviewGitEngine().getSnapshot({
      ...workspace(root),
      selection: { kind: "uncommitted" },
      generation: 1,
    });

    expect(snapshot.status).toBe("notAvailable");
    expect(snapshot.warnings).toContainEqual(expect.objectContaining({ message: "工作区目录已不存在。" }));
  });

  it("separates uncommitted, unstaged, staged, commit and branch scopes", async () => {
    const root = await makeRepo();
    if (!gitAvailable) return;
    await writeFile(join(root, "base.txt"), "base\n", "utf8");
    await writeFile(join(root, "staged.txt"), "before staged\n", "utf8");
    await writeFile(join(root, "unstaged.txt"), "before unstaged\n", "utf8");
    await commitAll(root, "base");
    await git(root, ["switch", "-c", "feature"]);
    await git(root, ["remote", "add", "origin", root]);
    await git(root, ["update-ref", "refs/remotes/origin/main", "main"]);
    await git(root, ["branch", "--set-upstream-to=origin/main", "feature"]);
    await writeFile(join(root, "branch.txt"), "branch\n", "utf8");
    const branchCommit = await commitAll(root, "branch change");
    await writeFile(join(root, "staged.txt"), "after staged\n", "utf8");
    await git(root, ["add", "staged.txt"]);
    await writeFile(join(root, "unstaged.txt"), "after unstaged\n", "utf8");
    await writeFile(join(root, "untracked.txt"), "untracked\n", "utf8");

    const engine = new ReviewGitEngine();
    const uncommitted = await engine.getSnapshot({ ...workspace(root), selection: { kind: "uncommitted" }, generation: 1 });
    const staged = await engine.getSnapshot({ ...workspace(root), selection: { kind: "staged" }, generation: 1 });
    const unstaged = await engine.getSnapshot({ ...workspace(root), selection: { kind: "unstaged" }, generation: 1 });
    const commit = await engine.getSnapshot({ ...workspace(root), selection: { kind: "commit", sha: branchCommit }, generation: 1 });
    const branch = await engine.getSnapshot({ ...workspace(root), selection: { kind: "branch", branch: "feature" }, generation: 1 });

    expect(uncommitted.files.map((file) => file.path).sort()).toEqual(["staged.txt", "unstaged.txt", "untracked.txt"]);
    expect(staged.files.map((file) => file.path)).toEqual(["staged.txt"]);
    expect(unstaged.files.map((file) => file.path)).toEqual(["unstaged.txt"]);
    expect(commit.files.map((file) => file.path)).toEqual(["branch.txt"]);
    expect(branch.files.map((file) => file.path)).toEqual(["branch.txt"]);
    expect(branch.comparison).toEqual({ from: "feature", to: "origin/main" });
    await expect(engine.listBranches(workspace(root))).resolves.toContainEqual({ branch: "feature", upstream: "origin/main", current: true, ahead: 1, behind: 0 });
  });

  it("reviews an untracked file whose name merely starts with two dots", async () => {
    const root = await makeRepo();
    if (!gitAvailable) return;
    await writeFile(join(root, "base.txt"), "base\n", "utf8");
    await commitAll(root, "base");
    await writeFile(join(root, "..notes.md"), "one\ntwo\n", "utf8");

    const engine = new ReviewGitEngine();
    const snapshot = await engine.getSnapshot({ ...workspace(root), selection: { kind: "uncommitted" }, generation: 1 });
    expect(snapshot.warnings ?? []).toEqual([]);
    expect(snapshot.files).toMatchObject([{ path: "..notes.md", status: "added", additions: 2, deletions: 0 }]);
    const diff = await engine.getFileDiff({ ...workspace(root), snapshot, fileId: snapshot.files[0].id, generation: 1 });
    expect(diff.ok).toBe(true);
    if (diff.ok) expect(diff.diff.hunks[0]?.lines.filter((line) => line.kind === "addition").map((line) => line.text)).toEqual(["one", "two"]);
  });

  it("keeps quoted and spaced paths and scopes a repository subdirectory", async () => {
    const root = await makeRepo();
    if (!gitAvailable) return;
    await mkdir(join(root, "app"));
    await mkdir(join(root, "sibling"));
    await writeFile(join(root, "app", "名字 with ' quote.ts"), "const before = 1;\n", "utf8");
    await writeFile(join(root, "sibling", "hidden.ts"), "export const hidden = 1;\n", "utf8");
    await commitAll(root, "base");
    await writeFile(join(root, "app", "名字 with ' quote.ts"), "const after = 2;\n", "utf8");
    await writeFile(join(root, "sibling", "hidden.ts"), "export const hidden = 2;\n", "utf8");

    const engine = new ReviewGitEngine();
    const snapshot = await engine.getSnapshot({
      workspaceId: "workspace-app",
      workspaceRoot: join(root, "app"),
      selection: { kind: "unstaged" },
      generation: 1,
    });

    expect(snapshot.files.map((file) => file.path)).toEqual(["app/名字 with ' quote.ts"]);
    const diff = await engine.getFileDiff({
      workspaceId: "workspace-app",
      workspaceRoot: join(root, "app"),
      snapshot,
      fileId: snapshot.files[0].id,
      generation: 1,
    });
    expect(diff.ok).toBe(true);
    if (diff.ok) {
      expect(diff.diff.hunks[0]?.lines.some((line) => line.kind === "addition" && line.text.includes("after"))).toBe(true);
    }
  });

  it("lists recent commits for the current workspace path", async () => {
    const root = await makeRepo();
    if (!gitAvailable) return;
    await mkdir(join(root, "app"));
    await mkdir(join(root, "sibling"));
    await writeFile(join(root, "app", "app.txt"), "base\n", "utf8");
    await writeFile(join(root, "sibling", "sibling.txt"), "base\n", "utf8");
    await commitAll(root, "base workspace");
    await writeFile(join(root, "sibling", "sibling.txt"), "sibling change\n", "utf8");
    await commitAll(root, "sibling only");
    await writeFile(join(root, "app", "app.txt"), "app change\n", "utf8");
    const appSha = await commitAll(root, "app only");

    const commits = await new ReviewGitEngine().listCommits({
      workspaceId: "workspace-app",
      workspaceRoot: join(root, "app"),
    });

    expect(commits.map(({ subject }) => subject)).toEqual(["app only", "base workspace"]);
    expect(commits[0]).toEqual(expect.objectContaining({ sha: appSha, authoredAt: expect.any(String) }));
  });

  it("reads a multi-hunk diff and full file contents without touching the index or working tree", async () => {
    const root = await makeRepo();
    if (!gitAvailable) return;
    const before = `${Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join("\n")}\n`;
    await writeFile(join(root, "file.txt"), before, "utf8");
    await commitAll(root, "base");
    const lines = before.trimEnd().split("\n");
    lines[1] = "line two changed";
    lines[17] = "line eighteen changed";
    const after = `${lines.join("\n")}\n`;
    await writeFile(join(root, "file.txt"), after, "utf8");

    const engine = new ReviewGitEngine();
    const snapshot = await engine.getSnapshot({ ...workspace(root), selection: { kind: "unstaged" }, generation: 1 });
    expect(snapshot.capabilities).toEqual({ canLoadFullFile: true });
    expect(snapshot.files[0]).not.toHaveProperty("viewed");
    const diffResult = await engine.getFileDiff({
      ...workspace(root),
      snapshot,
      fileId: snapshot.files[0].id,
      generation: 1,
    });
    expect(diffResult.ok).toBe(true);
    if (!diffResult.ok) return;
    expect(diffResult.diff.hunks).toHaveLength(2);
    expect(diffResult.diff.hunks[0]).not.toHaveProperty("patchFingerprint");
    expect(diffResult.diff.patchFingerprint).toEqual(expect.any(String));
    const contents = await engine.getFileContents({
      ...workspace(root),
      snapshot,
      fileIds: [snapshot.files[0].id],
      generation: 1,
      signal: new AbortController().signal,
    });
    expect(contents.ok).toBe(true);
    if (contents.ok && contents.outcomes[0]?.status !== "failed") {
      expect(contents.outcomes[0]?.contents.target.text?.split("\n").length).toBeGreaterThanOrEqual(20);
    }

    expect(await git(root, ["diff", "--cached", "--name-only"])).toBe("");
    expect(await git(root, ["diff", "--numstat"])).toContain("2\t2\tfile.txt");
    expect(await readFile(join(root, "file.txt"), "utf8")).toBe(after);
  });
});
