import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runGit } from "../git.js";
import { ensureRepo, harnessPaths, INITIAL_PROFILE } from "../repo.js";
import { REPO_AGENTS_MD } from "../templates/agents-md.js";

const dirs: string[] = [];
async function home(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "actspace-harness-home-"));
  dirs.push(dir);
  return dir;
}
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

describe("ensureRepo", () => {
  it("creates the repository with one commit holding AGENTS.md and harness.yml", async () => {
    const dir = await home();
    const result = await ensureRepo(dir);
    const { repo } = harnessPaths(dir);
    expect(result).toMatchObject({ repo, created: true });
    const files = (await runGit(repo, ["ls-tree", "--name-only", "-r", "HEAD"])).stdout.trim().split("\n");
    expect(files).toEqual(["AGENTS.md", "harness.yml"]);
    expect((await runGit(repo, ["rev-list", "--count", "HEAD"])).stdout.trim()).toBe("1");
    expect((await runGit(repo, ["symbolic-ref", "--short", "HEAD"])).stdout.trim()).toBe("main");
    expect(await readFile(join(repo, "harness.yml"), "utf8")).toBe(INITIAL_PROFILE);
    expect(await readFile(join(repo, "AGENTS.md"), "utf8")).toBe(REPO_AGENTS_MD);
    expect(REPO_AGENTS_MD).toContain("actspace-docs");
  });

  it("leaves an existing repository untouched", async () => {
    const dir = await home();
    const first = await ensureRepo(dir);
    const second = await ensureRepo(dir);
    expect(second).toEqual({ ...first, created: false });
  });

  it("returns the same result for concurrent first calls", async () => {
    const dir = await home();
    const [a, b] = await Promise.all([ensureRepo(dir), ensureRepo(dir)]);
    expect(a.head).toBe(b.head);
    expect((await runGit(harnessPaths(dir).repo, ["rev-list", "--count", "HEAD"])).stdout.trim()).toBe("1");
  });

  it("completes a repository left without its first commit", async () => {
    const dir = await home();
    const { repo } = harnessPaths(dir);
    await ensureRepo(dir).then(() => rm(join(repo, ".git"), { recursive: true }));
    await runGit(dir, ["init", "-b", "main", repo]);
    const result = await ensureRepo(dir);
    expect(result.created).toBe(true);
    expect((await runGit(repo, ["ls-tree", "--name-only", "-r", "HEAD"])).stdout.trim().split("\n")).toEqual(["AGENTS.md", "harness.yml"]);
  });
});
