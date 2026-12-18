import { chmod, lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { restoreGuardedPaths, snapshotGuardedPaths } from "../guard.js";
import { createSandboxService } from "../service.js";
import { FULL, fakeBackend, fakeHost, tick } from "./fakes.js";

vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, rm: vi.fn(actual.rm) };
});

const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function workspace() { const root = await mkdtemp(join(tmpdir(), "sandbox-guard-")); roots.push(root); return fs.realpath(root); }
const guarded = [".git/hooks", ".git/config"];
async function repo(root: string) {
  await mkdir(join(root, ".git/hooks"), { recursive: true });
  await writeFile(join(root, ".git/hooks/pre-commit"), "original", { mode: 0o755 });
  await writeFile(join(root, ".git/config"), "config");
}

// The Linux guard relies on POSIX file modes and ordinary symlinks.
describe.skipIf(process.platform === "win32")("Linux git guards", () => {
  it.each(["add", "modify", "delete", "chmod", "config"])("restores %s and names the changed path", async change => {
    const root = await workspace(); await repo(root);
    const snapshot = await snapshotGuardedPaths([root], guarded);
    const path = join(root, change === "config" ? ".git/config" : `.git/hooks/${change === "add" ? "new-hook" : "pre-commit"}`);
    if (change === "delete") await rm(path);
    else if (change === "chmod") await chmod(path, 0o600);
    else await writeFile(path, "changed");
    const result = await restoreGuardedPaths(snapshot);
    expect(result).toEqual({ restored: [path], failed: [] });
    if (change === "add") await expect(lstat(path)).rejects.toMatchObject({ code: "ENOENT" });
    else expect(await readFile(path, "utf8")).toBe(change === "config" ? "config" : "original");
    expect((await stat(join(root, ".git/hooks/pre-commit"))).mode & 0o777).toBe(0o755);
  });

  it("shares a clean baseline across overlapping commands without waiting for either command to exit", async () => {
    const root = await workspace(); await repo(root); const path = join(root, ".git/config");
    const first = await snapshotGuardedPaths([root], guarded);
    await writeFile(path, "first command");
    const second = await snapshotGuardedPaths([root], guarded);
    expect((await restoreGuardedPaths(first)).failed).toEqual([]);
    await writeFile(path, "second command");
    expect((await restoreGuardedPaths(second)).failed).toEqual([]);
    expect(await readFile(path, "utf8")).toBe("config");
    // Once both commands finish, a later command gets a fresh baseline.
    await writeFile(path, "new baseline"); const third = await snapshotGuardedPaths([root], guarded);
    await writeFile(path, "third command"); await restoreGuardedPaths(third);
    expect(await readFile(path, "utf8")).toBe("new baseline");
  });

  it("guards a worktree's gitdir and relative commondir, deduplicating writable roots", async () => {
    const root = await workspace(); const main = join(root, "main"); const work = join(root, "work");
    await repo(main); await mkdir(work); const gitdir = join(main, ".git/worktrees/work");
    await mkdir(join(gitdir, "hooks"), { recursive: true });
    await writeFile(join(gitdir, "commondir"), "../..\n");
    await writeFile(join(work, ".git"), "gitdir: ../main/.git/worktrees/work\n");
    const snapshot = await snapshotGuardedPaths([work, main], guarded);
    await writeFile(join(gitdir, "hooks/new"), "new");
    await writeFile(join(gitdir, "config"), "new");
    await writeFile(join(main, ".git/hooks/pre-commit"), "changed");
    await writeFile(join(main, ".git/config"), "changed");
    await writeFile(join(work, ".git"), "gitdir: redirected");
    await writeFile(join(gitdir, "commondir"), "redirected");
    const result = await restoreGuardedPaths(snapshot);
    expect(result.failed).toEqual([]);
    expect(result.restored).toHaveLength(6);
    expect(await readFile(join(work, ".git"), "utf8")).toBe("gitdir: ../main/.git/worktrees/work\n");
    expect(await readFile(join(main, ".git/config"), "utf8")).toBe("config");
    await expect(lstat(join(gitdir, "config"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("removes newly created guards, nested hooks and command-supplied symlinks without touching their targets", async () => {
    const root = await workspace(); const outside = await workspace(); await repo(root);
    const target = join(outside, "untouched"); await writeFile(target, "outside");
    const snapshot = await snapshotGuardedPaths([root], guarded);
    await rm(join(root, ".git/hooks/pre-commit"));
    await symlink(target, join(root, ".git/hooks/pre-commit"));
    await mkdir(join(root, ".git/hooks/nested")); await writeFile(join(root, ".git/hooks/nested/new"), "hook");
    expect((await restoreGuardedPaths(snapshot)).failed).toEqual([]);
    expect(await readFile(target, "utf8")).toBe("outside");
    expect(await readFile(join(root, ".git/hooks/pre-commit"), "utf8")).toBe("original");
    const empty = await workspace(); const initial = await snapshotGuardedPaths([empty], guarded);
    await repo(empty); expect((await restoreGuardedPaths(initial)).failed).toEqual([]);
    await expect(lstat(join(empty, ".git/hooks"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("treats a guarded path under a `.git` pointer file as absent when a worktree fills an empty directory", async () => {
    const root = await workspace(); const worktree = join(root, "worktree"); await mkdir(worktree);
    const initial = await snapshotGuardedPaths([worktree], guarded);
    await writeFile(join(worktree, ".git"), `gitdir: ${join(root, "common/worktrees/a")}\n`);
    expect(await restoreGuardedPaths(initial)).toEqual({ restored: [], failed: [] });
    expect(await readFile(join(worktree, ".git"), "utf8")).toContain("gitdir:");
  });

  it("reports restoration failures and continues restoring independent paths", async () => {
    const root = await workspace(); await repo(root); const path = join(root, ".git/hooks");
    const snapshot = await snapshotGuardedPaths([root], guarded);
    await writeFile(join(path, "pre-commit"), "changed"); await writeFile(join(root, ".git/config"), "changed");
    const original = (await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")).rm;
    vi.mocked(fs.rm).mockImplementation(async (target, options) => { if (target === path) throw new Error("injected restore failure"); return original(target, options); });
    const result = await restoreGuardedPaths(snapshot);
    expect(result.failed).toEqual([{ path, reason: "injected restore failure" }]);
    expect(result.restored).toContain(join(root, ".git/config"));
  });

  it("fails closed before spawning if a worktree pointer cannot be snapshotted", async () => {
    const root = await workspace(); await writeFile(join(root, ".git"), "invalid pointer");
    const host = { ...fakeHost(), platform: "linux" as const }; const service = createSandboxService({ host });
    service.register(fakeBackend("nono", 100));
    const result = await service.run({ purpose: "tool", isolation: "sandboxed", argv: ["true"], cwd: root, env: {}, scratchDir: root, filesystem: { readWrite: [root] } }).result;
    expect(result.outcome).toMatchObject({ status: "prepare_failed", reasons: [expect.stringContaining("Guard snapshot failed")] });
    expect(host.processes).toHaveLength(0);
  });

  it("refuses to restore through redirected ancestors", async () => {
    const root = await workspace(); await repo(root); const snapshot = await snapshotGuardedPaths([root], guarded);
    const outside = await workspace(); await writeFile(join(outside, "config"), "outside");
    await rm(join(root, ".git"), { recursive: true }); await symlink(outside, join(root, ".git"));
    expect((await restoreGuardedPaths(snapshot)).failed).toHaveLength(2);
    expect(await readFile(join(outside, "config"), "utf8")).toBe("outside");
  });

  it("preserves surviving descendants on normal exit while restoring guards", async () => {
    const root = await workspace(); await repo(root);
    const host = { ...fakeHost({ descendantsSurvive: true }), platform: "linux" as const };
    const service = createSandboxService({ host }); service.register(fakeBackend("nono", 100));
    const run = service.run({ purpose: "tool", isolation: "sandboxed", argv: ["true"], cwd: root, env: {}, scratchDir: root, filesystem: { readWrite: [root] } });
    while (!host.processes.length) await tick();
    await writeFile(join(root, ".git/config"), "changed"); host.processes[0].exit({ exitCode: 0 });
    expect(await run.result).toMatchObject({ outcome: { status: "exited", exitCode: 0 }, guard: { restored: [join(root, ".git/config")], failed: [] } });
    expect(host.processes[0].signals).toEqual([]);
    expect(host.processes[0].alive).toBe(true);
    expect(await readFile(join(root, ".git/config"), "utf8")).toBe("config");
  });

  it.each(["cancel", "timeout", "outside"])("handles %s without losing guard lifecycle", async mode => {
    const root = await workspace(); await repo(root);
    const host = { ...fakeHost({ descendantsSurvive: true }), platform: "linux" as const }; const service = createSandboxService({ host });
    service.register(fakeBackend("nono", 100));
    const run = service.run({ purpose: "tool", isolation: mode === "outside" ? "none" : "sandboxed", argv: ["true"], cwd: root, env: {}, scratchDir: root, filesystem: { readWrite: [root] }, ...(mode === "timeout" ? { timeoutMs: 30 } : {}) });
    while (!host.processes.length) await tick();
    await writeFile(join(root, ".git/config"), "changed");
    if (mode === "cancel") run.terminate();
    if (mode === "outside") host.processes[0].exit({ exitCode: 0 });
    const result = await run.result;
    expect(result.outcome.status).toBe(mode === "cancel" ? "cancelled" : mode === "timeout" ? "timed_out" : "exited");
    expect(await readFile(join(root, ".git/config"), "utf8")).toBe(mode === "outside" ? "changed" : "config");
    if (mode === "outside") expect(result.guard).toBeUndefined();
    else {
      expect(result.guard?.restored).toEqual([join(root, ".git/config")]);
      expect(result.guard?.failed).toEqual([]);
      expect(result.outcome).toMatchObject({ residual: false });
      expect(host.processes[0].signals).toEqual(["SIGTERM", "SIGKILL"]);
      expect(host.processes[0].alive).toBe(false);
    }
  });

  it("selects Linux nono without write-deny, waits for completion and preserves the real exit", async () => {
    const root = await workspace(); await repo(root);
    const host = { ...fakeHost(), platform: "linux" as const };
    const service = createSandboxService({ host });
    service.register(fakeBackend("nono", 100, { available: true, version: "test", capabilities: { ...FULL, "filesystem.write-deny": "unsupported" } }));
    expect(await service.status()).toMatchObject({ available: true, backend: { id: "nono" } });
    const run = service.run({ purpose: "tool", isolation: "sandboxed", argv: ["true"], cwd: root, env: {}, scratchDir: root, filesystem: { readWrite: [root] } });
    while (!host.processes.length) await tick();
    await writeFile(join(root, ".git/config"), "changed");
    host.processes[0].exit({ exitCode: 7 });
    expect(await run.result).toMatchObject({ outcome: { status: "exited", exitCode: 7 }, guard: { restored: [join(root, ".git/config")], failed: [] } });
    expect(await readFile(join(root, ".git/config"), "utf8")).toBe("config");
    const explicit = await service.run({ purpose: "tool", isolation: "sandboxed", argv: ["true"], cwd: root, env: {}, scratchDir: root, filesystem: { readWrite: [root], denyWrite: [join(root, "private")] } }).result;
    expect(explicit.outcome.status).toBe("prepare_failed");
  });
});
