import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HARNESS_GIT_IDENTITY, isGitCommandError, isGitUnavailableError, runGit } from "../git.js";

const dirs: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "actspace-git-"));
  dirs.push(dir);
  return dir;
}
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

describe("runGit", () => {
  it.runIf(process.platform === "win32")("tracks deeply nested files and handles a long Windows cwd without a pipe crash", async () => {
    const dir = await tempDir();
    await runGit(dir, ["init", "-b", "main"]);
    const cwd = join(dir, ...Array(20).fill("Package 路径 1234"));
    await mkdir(cwd, { recursive: true });
    await writeFile(join(cwd, "内容.txt"), "ok\n");
    await runGit(dir, ["add", "-A"]);
    expect((await runGit(dir, ["ls-files"])).stdout).toContain("内容.txt");
    // Some Git for Windows versions reject the cwd itself. This is a Git error, not missing Git.
    const error = await runGit(cwd, ["status", "--short"]).then(() => undefined, (caught: unknown) => caught);
    if (error) expect(isGitCommandError(error)).toBe(true);
  }, 30_000);

  it("runs git with a fixed identity and no hooks", async () => {
    const dir = await tempDir();
    await runGit(dir, ["init", "-b", "main"]);
    // A hook that would fail the commit must not run.
    await writeFile(join(dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await writeFile(join(dir, "a.txt"), "a\n");
    await runGit(dir, ["add", "-A"]);
    await runGit(dir, ["commit", "-m", "first"]);
    const { stdout } = await runGit(dir, ["log", "-1", "--format=%an <%ae>|%cn <%ce>"]);
    expect(stdout.trim()).toBe(`${HARNESS_GIT_IDENTITY.name} <${HARNESS_GIT_IDENTITY.email}>|${HARNESS_GIT_IDENTITY.name} <${HARNESS_GIT_IDENTITY.email}>`);
  });

  it("does not read the user's global config", async () => {
    const dir = await tempDir();
    const home = await tempDir();
    await writeFile(join(home, ".gitconfig"), "[user]\n\tname = Someone Else\n[alias]\n\tst = status\n");
    await runGit(dir, ["init", "-b", "main"], { env: { HOME: home, XDG_CONFIG_HOME: home } });
    const error = await runGit(dir, ["st"], { env: { HOME: home, XDG_CONFIG_HOME: home } }).catch((caught: unknown) => caught);
    expect(isGitCommandError(error)).toBe(true);
  });

  it("rejects a non-zero exit with stderr in the error", async () => {
    const dir = await tempDir();
    const error = await runGit(dir, ["rev-parse", "HEAD"]).catch((caught: unknown) => caught);
    expect(isGitCommandError(error)).toBe(true);
    if (isGitCommandError(error)) {
      expect(error.exitCode).not.toBe(0);
      expect(error.stderr).toMatch(/not a git repository/);
      expect(error.message).toContain("not a git repository");
    }
  });

  it("accepts the listed extra exit codes", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "a"), "1\n");
    await writeFile(join(dir, "b"), "2\n");
    const { stdout } = await runGit(dir, ["diff", "--no-index", "a", "b"], { okCodes: [1] });
    expect(stdout).toContain("-1");
    expect(stdout).toContain("+2");
  });

  it("throws GitUnavailableError when git is not on PATH", async () => {
    const dir = await tempDir();
    const error = await runGit(dir, ["--version"], { env: { PATH: join(dir, "no-bin") } }).catch((caught: unknown) => caught);
    expect(isGitUnavailableError(error)).toBe(true);
    expect((error as Error).message).toContain("本机没有 git");
  });

  it("tells a missing working directory apart from a missing git", async () => {
    const dir = await tempDir();
    const error = await runGit(join(dir, "missing"), ["status"]).catch((caught: unknown) => caught);
    expect(isGitUnavailableError(error)).toBe(false);
    expect((error as Error).message).toContain("工作目录不存在");
  });

  it("passes stdin through", async () => {
    const dir = await tempDir();
    await runGit(dir, ["init", "-b", "main"]);
    const { stdout } = await runGit(dir, ["hash-object", "--stdin"], { input: "hello\n" });
    expect(stdout.trim()).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
    expect(await readFile(join(dir, ".git", "HEAD"), "utf8")).toContain("refs/heads/main");
  });
});
