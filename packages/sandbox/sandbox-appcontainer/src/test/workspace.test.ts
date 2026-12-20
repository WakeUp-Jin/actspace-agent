import { existsSync } from "node:fs";
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SandboxPolicy } from "@actspace/sandbox/types";
import { afterEach, expect, it, vi } from "vitest";
import * as files from "../workspace-files.js";
import { Budget } from "../workspace-files.js";
import { prepareWorkspace } from "../workspace.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); });

async function fixture() {
  const temp = await realpath(tmpdir());
  const base = await mkdtemp(join(temp, "actspace-workspace-test-"));
  cleanup.push(() => rm(base, { recursive: true, force: true, maxRetries: 3 }));
  const source = join(base, "中文 workspace");
  const cwd = join(source, "项目");
  const scratchDir = join(base, "scripts");
  const session = join(scratchDir, "session");
  await mkdir(cwd, { recursive: true });
  await mkdir(session, { recursive: true });
  await writeFile(join(cwd, "notes"), "baseline");
  await writeFile(join(session, "script.ps1"), "Write-Output '脚本'");
  const policy: SandboxPolicy = {
    purpose: "tool", isolation: "sandboxed", network: { mode: "unrestricted" }, requiredCapabilities: [],
    argv: ["pwsh.exe"], env: { ACTSPACE_SCRATCH: session }, cwd, scratchDir, fingerprint: "test",
    filesystem: { read: { mode: "all" }, readWrite: [temp, source, scratchDir], denyRead: [], denyWrite: [] },
  };
  async function prepare(update: Partial<SandboxPolicy> = {}) {
    const snapshot = await prepareWorkspace({ ...policy, ...update });
    cleanup.push(snapshot.dispose);
    return snapshot;
  }
  return { temp, base, source, cwd, scratchDir, session, policy, prepare };
}

it("uses the most specific root, isolates both trees and commits ordinary files only once", async () => {
  const { base, cwd, source, scratchDir, session, policy, prepare } = await fixture();
  await writeFile(join(base, "sibling"), "outside");
  await writeFile(join(scratchDir, "other-session"), "private");
  const view = await prepare({ filesystem: { ...policy.filesystem, readWrite: [...policy.filesystem.readWrite, base] } });
  expect(view.cwd).toBe(join(view.root, "项目"));
  expect(view.root).not.toBe(source);
  expect(view.scratch).not.toBe(session);
  expect(await readdir(view.root)).toEqual([".git", "项目"]);
  expect(await readdir(view.scratch)).toEqual([".git", "script.ps1"]);
  expect(await readFile(join(view.cwd, "notes"), "utf8")).toBe("baseline");
  expect(await readFile(join(view.scratch, "script.ps1"), "utf8")).toContain("脚本");
  await writeFile(join(view.cwd, "notes"), "短");
  await writeFile(join(view.scratch, "script.ps1"), "changed");
  await mkdir(join(view.cwd, "..data"));
  for (const name of ["a", "b"]) await writeFile(join(view.cwd, "..data", name), Buffer.from([0, 128, 255]));
  expect(await readFile(join(cwd, "notes"), "utf8")).toBe("baseline");
  expect(existsSync(join(cwd, "..data"))).toBe(false);
  await Promise.all([view.commit(), view.commit()]);
  expect(await readFile(join(cwd, "notes"), "utf8")).toBe("短");
  expect(await readFile(join(session, "script.ps1"), "utf8")).toBe("changed");
  expect(await readFile(join(cwd, "..data", "a"))).toEqual(Buffer.from([0, 128, 255]));
  expect(await readFile(join(cwd, "..data", "b"))).toEqual(Buffer.from([0, 128, 255]));
  await view.dispose();
  expect(existsSync(dirname(view.root))).toBe(false);
  expect(existsSync(view.scratch)).toBe(false);
  await expect(view.commit()).rejects.toThrow(/disposed/);
});

it("discards cancelled commands, including scratch changes, and cleans up idempotently", async () => {
  const { cwd, session, prepare } = await fixture();
  const view = await prepare();
  await writeFile(join(view.cwd, "notes"), "cancelled");
  await writeFile(join(view.scratch, "cancelled"), "changes");
  await Promise.all([view.dispose(), view.dispose()]);
  expect(await readFile(join(cwd, "notes"), "utf8")).toBe("baseline");
  expect(existsSync(join(session, "cancelled"))).toBe(false);
  expect(existsSync(view.root)).toBe(false);
});

it("maps a session-sized scratchDir without staging siblings", async () => {
  const { session, scratchDir, source, policy, prepare } = await fixture();
  await writeFile(join(scratchDir, "private"), "other-session");
  const view = await prepare({ scratchDir: session, filesystem: { ...policy.filesystem, readWrite: [source, session] } });
  expect(await readdir(view.scratch)).toEqual([".git", "script.ps1"]);
  await writeFile(join(view.scratch, "result"), "saved");
  await view.commit();
  expect(await readFile(join(session, "result"), "utf8")).toBe("saved");
});

it("never snapshots TEMP or a root denied by the read policy", async () => {
  const { temp, policy, scratchDir, prepare } = await fixture();
  await expect(prepare({ filesystem: { ...policy.filesystem, readWrite: [temp, scratchDir] } })).rejects.toThrow(/workspace root/);
  await expect(prepare({ filesystem: { ...policy.filesystem, read: { mode: "only", paths: [temp + "-other"] } } })).rejects.toThrow(/denied/);
});

it("allows cwd itself below TEMP, with an empty, discarded scratch when the supplied path escapes", async () => {
  const { cwd, policy, source, prepare } = await fixture();
  const view = await prepare({ filesystem: { ...policy.filesystem, readWrite: [...policy.filesystem.readWrite, cwd] }, env: { ACTSPACE_SCRATCH: source } });
  expect(view.root).toBe(view.cwd);
  expect(await readdir(view.scratch)).toEqual([".git"]);
  await writeFile(join(view.scratch, "scratch-only"), "ignored");
  await view.commit();
  expect(existsSync(join(source, "scratch-only"))).toBe(false);
});

it("permits an explicitly listed workspace within TEMP even if TEMP is the scratch base", async () => {
  const { temp, cwd, session, prepare } = await fixture();
  const view = await prepare({ scratchDir: temp });
  expect(await readFile(join(view.cwd, "notes"), "utf8")).toBe("baseline");
  await writeFile(join(view.scratch, "new"), "changed");
  await view.commit();
  expect(await readFile(join(session, "new"), "utf8")).toBe("changed");
  expect(existsSync(join(cwd, "new"))).toBe(false);
});

it("keeps the entire shared scratch area out of the workspace copy", async () => {
  const { cwd, source, policy, prepare } = await fixture();
  const scratchDir = join(source, "scratch");
  const session = join(scratchDir, "session");
  await mkdir(session, { recursive: true });
  await writeFile(join(scratchDir, "private"), "other-session");
  await writeFile(join(session, "data"), "this-session");
  const view = await prepare({ scratchDir, env: { ACTSPACE_SCRATCH: session }, filesystem: { ...policy.filesystem, readWrite: [source, scratchDir] } });
  expect(existsSync(join(view.root, "scratch"))).toBe(false);
  expect(await readFile(join(view.scratch, "data"), "utf8")).toBe("this-session");
  await writeFile(join(view.cwd, "notes"), "workspace");
  await view.commit();
  expect(await readFile(join(cwd, "notes"), "utf8")).toBe("workspace");
});

it.each(["denyRead", "denyWrite"] as const)("omits %s subtrees and rejects writing them back", async restriction => {
  const { cwd, policy, prepare } = await fixture();
  const protectedPath = join(cwd, "protected");
  await mkdir(protectedPath);
  await writeFile(join(protectedPath, "reserved"), "private");
  const view = await prepare({ filesystem: { ...policy.filesystem, [restriction]: [protectedPath] } });
  expect(existsSync(join(view.cwd, "protected"))).toBe(false);
  await writeFile(join(view.cwd, "protected"), "unexpected");
  await expect(view.commit()).rejects.toThrow(/denied/);
  expect(await readFile(join(protectedPath, "reserved"), "utf8")).toBe("private");
});

it.each(["root", "scratch"] as const)("isolates .git metadata under %s and checks the native placeholders", async area => {
  const { source, session, prepare } = await fixture();
  const git = join(area === "root" ? source : session, ".git");
  await mkdir(git);
  await writeFile(join(git, "config"), "original");
  await writeFile(join(git, "HEAD"), "reserved");
  const view = await prepare();
  expect(await readdir(join(view[area], ".git"))).toEqual(["config", "hooks"]);
  expect(await readFile(join(view[area], ".git", "config"), "utf8")).toBe("");
  await writeFile(join(view[area], ".git", "config"), "changed");
  await expect(view.commit()).rejects.toThrow(/Git placeholder/);
  expect(await readFile(join(git, "config"), "utf8")).toBe("original");
});

it("rejects newly created nested .git content, including differently cased names", async () => {
  const { cwd, prepare } = await fixture();
  const view = await prepare();
  await writeFile(join(view.cwd, ".Git"), "content");
  await expect(view.commit()).rejects.toThrow(/denied/);
  expect(existsSync(join(cwd, ".Git"))).toBe(false);
});

it.each(["existing", "new"] as const)("checks %s destination conflicts before any write to either tree", async kind => {
  const { cwd, session, prepare } = await fixture();
  const view = await prepare();
  const name = kind === "existing" ? "script.ps1" : "other";
  await writeFile(join(view.cwd, "notes"), "child edit");
  await writeFile(join(view.scratch, name), "child scratch");
  await writeFile(join(session, name), "concurrent edit");
  await expect(view.commit()).rejects.toThrow(/conflict/);
  expect(await readFile(join(session, name), "utf8")).toBe("concurrent edit");
  expect(await readFile(join(cwd, "notes"), "utf8")).toBe("baseline");
});

it("reports skipped deletions while writing independent additions and edits", async () => {
  const { cwd, session, prepare } = await fixture();
  const view = await prepare();
  // Create before deleting. On Linux a file created right after a deletion can take over the
  // deleted file's inode and creation time, which is the identity a rename is matched by.
  await writeFile(join(view.cwd, "added"), "baseline");
  await rm(join(view.cwd, "notes"));
  await writeFile(join(view.scratch, "script.ps1"), "changed");
  expect(await view.commit()).toEqual([{ path: join("workspace", "项目", "notes") }]);
  expect(await readFile(join(cwd, "notes"), "utf8")).toBe("baseline");
  expect(await readFile(join(cwd, "added"), "utf8")).toBe("baseline");
  expect(await readFile(join(session, "script.ps1"), "utf8")).toBe("changed");
});

it("leaves renamed files at their original paths and preflights unrelated changes", async () => {
  const { cwd, session, prepare } = await fixture();
  const view = await prepare();
  await rename(join(view.cwd, "notes"), join(view.cwd, "renamed"));
  await writeFile(join(view.cwd, "added"), "new");
  await writeFile(join(view.scratch, "script.ps1"), "updated");
  await writeFile(join(session, "script.ps1"), "concurrent");
  await expect(view.commit()).rejects.toThrow(/conflict/);
  expect(await readFile(join(cwd, "notes"), "utf8")).toBe("baseline");
  expect(existsSync(join(cwd, "renamed"))).toBe(false);
  expect(existsSync(join(cwd, "added"))).toBe(false);
});

it("reports both ends of renames even after editing moved files across trees", async () => {
  const { cwd, session, prepare } = await fixture();
  const view = await prepare();
  await rename(join(view.cwd, "notes"), join(view.scratch, "moved"));
  await writeFile(join(view.scratch, "moved"), "changed");
  await writeFile(join(view.cwd, "added"), "baseline");
  expect(await view.commit()).toEqual([{ path: join("workspace", "项目", "notes"), renamedTo: join("scratch", "moved") }]);
  expect(await readFile(join(cwd, "notes"), "utf8")).toBe("baseline");
  expect(existsSync(join(session, "moved"))).toBe(false);
  expect(await readFile(join(cwd, "added"), "utf8")).toBe("baseline");
});

it("skips a renamed directory but still validates its contents", async () => {
  const { source, cwd, prepare } = await fixture();
  const view = await prepare();
  const moved = join(view.root, "renamed");
  await rename(view.cwd, moved);
  await writeFile(join(moved, "added"), "new");
  expect(await view.commit()).toContainEqual({ path: join("workspace", "项目"), renamedTo: join("workspace", "renamed") });
  expect(existsSync(join(source, "renamed"))).toBe(false);
  expect(await readFile(join(cwd, "notes"), "utf8")).toBe("baseline");
  const unsafe = await prepare();
  await rename(unsafe.cwd, join(unsafe.root, "renamed"));
  await mkdir(join(unsafe.root, "renamed", ".git"));
  await expect(unsafe.commit()).rejects.toThrow(/denied/);
});

const linkType = process.platform === "win32" ? "junction" : "dir";
it.each(["source", "copy"] as const)("rejects directory links in the %s and preserves the linked tree on cleanup", async where => {
  const { cwd, base, prepare } = await fixture();
  const view = where === "copy" ? await prepare() : undefined;
  await symlink(base, join(view?.cwd ?? cwd, "linked"), linkType);
  await expect(view ? view.commit() : prepare()).rejects.toThrow(/links/);
  await view?.dispose();
  expect(await readFile(join(cwd, "notes"), "utf8")).toBe("baseline");
});

it("also validates a disposable scratch before writing workspace changes", async () => {
  const { cwd, base, prepare } = await fixture();
  const view = await prepare({ env: {} });
  await writeFile(join(view.cwd, "notes"), "changed");
  await symlink(base, join(view.scratch, "linked"), linkType);
  await expect(view.commit()).rejects.toThrow(/links/);
  expect(await readFile(join(cwd, "notes"), "utf8")).toBe("baseline");
});

it("omits source hardlinks, never writes them and rejects new links in the copy", async () => {
  const { cwd, session, prepare } = await fixture();
  await link(join(session, "script.ps1"), join(cwd, "linked"));
  const view = await prepare();
  expect(existsSync(join(view.cwd, "linked"))).toBe(false);
  await writeFile(join(view.cwd, "linked"), "replacement");
  await expect(view.commit()).rejects.toThrow(/conflict/);
  expect(await readFile(join(cwd, "linked"), "utf8")).toContain("Write-Output");
  const next = await prepare();
  await link(join(session, "script.ps1"), join(next.cwd, "other"));
  await expect(next.commit()).rejects.toThrow(/links/);
});

it("keeps installed dependencies and output trees out of the snapshot and writeback", async () => {
  const { cwd, base, prepare } = await fixture();
  await symlink(base, join(cwd, "node_modules"), linkType);
  await mkdir(join(cwd, "dist"));
  const view = await prepare();
  expect(existsSync(join(view.cwd, "node_modules"))).toBe(false);
  expect(existsSync(join(view.cwd, "dist"))).toBe(false);
  for (const name of ["node_modules", "DIST", "coverage"]) {
    await mkdir(join(view.cwd, name));
    await writeFile(join(view.cwd, name, "ignored"), "generated");
  }
  await writeFile(join(view.cwd, "notes"), "updated");
  await writeFile(join(view.cwd, "new"), "added");
  const skipped = await view.commit();
  expect(skipped).toHaveLength(3);
  for (const name of ["node_modules", "DIST", "coverage"]) {
    expect(skipped).toContainEqual({ path: join("workspace", "项目", name), reason: "generated" });
    expect(existsSync(join(cwd, name, "ignored"))).toBe(false);
  }
  expect(await readFile(join(cwd, "notes"), "utf8")).toBe("updated");
  expect(await readFile(join(cwd, "new"), "utf8")).toBe("added");
});

it("refuses to write through a parent replaced while the child was running", async () => {
  const { cwd, base, prepare } = await fixture();
  const view = await prepare();
  await writeFile(join(view.cwd, "new"), "changed");
  await rename(cwd, join(base, "saved"));
  await symlink(base, cwd, linkType);
  await expect(view.commit()).rejects.toThrow(/links/);
  expect(existsSync(join(base, "new"))).toBe(false);
});

it("rejects a directory with a different identity even when it is still inside the original root", async () => {
  const { cwd, base, prepare } = await fixture();
  const view = await prepare();
  await writeFile(join(view.cwd, "new"), "changed");
  await rename(cwd, join(base, "saved"));
  await mkdir(cwd);
  await expect(view.commit()).rejects.toThrow(/directory changed/);
  expect(existsSync(join(cwd, "new"))).toBe(false);
});

it("rejects new entries in placeholder hooks even when config remains untouched", async () => {
  const { source, prepare } = await fixture();
  const view = await prepare();
  await writeFile(join(view.root, ".git", "hooks", "changed"), "content");
  await expect(view.commit()).rejects.toThrow(/placeholder/);
  expect(existsSync(join(source, ".git"))).toBe(false);
});

it("bounds the initial snapshot and writeback before allocating large buffers", async () => {
  const { cwd, prepare } = await fixture();
  const view = await prepare();
  await truncate(join(view.cwd, "notes"), 16 * 1024 * 1024 + 1);
  await expect(view.commit()).rejects.toThrow(/file size in bytes exceeded.*16777217.*16777216.*sandbox_permissions/);
  await truncate(join(cwd, "notes"), 16 * 1024 * 1024 + 1);
  await expect(prepare()).rejects.toThrow(/file size in bytes exceeded.*16777217.*16777216.*sandbox_permissions/);
});

it("counts only included entries on both passes", async () => {
  const { cwd, prepare } = await fixture();
  await mkdir(join(cwd, "coverage"));
  await link(join(cwd, "notes"), join(cwd, "linked"));
  const entries = vi.spyOn(Budget.prototype, "entry");
  try {
    const view = await prepare();
    expect(entries).toHaveBeenCalledTimes(2); // 项目 and script.ps1
    await mkdir(join(view.cwd, "dist"));
    await view.commit();
    expect(entries).toHaveBeenCalledTimes(4);
  } finally { entries.mockRestore(); }
});

it("reports the actual snapshot usage, limit and escalation option", () => {
  const budget = new Budget();
  for (let i = 0; i < 8192; i++) budget.entry(48);
  expect(() => budget.entry(1)).toThrow(/entry count.*8193.*8192.*sandbox_permissions/);
  expect(() => new Budget().entry(49)).toThrow(/depth.*49.*48.*sandbox_permissions/);
  for (let i = 0; i < 8; i++) budget.file(16n * 1024n * 1024n);
  expect(() => budget.file(1n)).toThrow(/total size in bytes.*134217729.*134217728.*sandbox_permissions/);
});

it.each([false, true])("rolls back earlier writes across both trees and reports conflicts (concurrent edit %s)", async concurrent => {
  const { cwd, session, prepare } = await fixture();
  const view = await prepare();
  await writeFile(join(view.cwd, "notes"), "updated");
  await mkdir(join(view.cwd, "new-dir"));
  await writeFile(join(view.cwd, "new-dir", "added"), "added");
  await writeFile(join(view.scratch, "script.ps1"), "scratch edit");
  const write = files.writeChecked;
  const spy = vi.spyOn(files, "writeChecked").mockImplementation(async (...args) => {
    await write(...args);
    if (args[0] === join(session, "script.ps1")) {
      if (concurrent) await writeFile(join(cwd, "notes"), "external edit");
      throw new Error("disk failure");
    }
  });
  try {
    await expect(view.commit()).rejects.toThrow(concurrent ? /disk failure.*Rollback failed.*workspace.*notes/ : /^disk failure$/);
    expect(await readFile(join(cwd, "notes"), "utf8")).toBe(concurrent ? "external edit" : "baseline");
    expect(await readFile(join(session, "script.ps1"), "utf8")).toContain("Write-Output");
    expect(existsSync(join(cwd, "new-dir"))).toBe(false);
  } finally { spy.mockRestore(); }
});

it("copies and writes literal tilde-number names in both directions", async () => {
  const { cwd, prepare } = await fixture();
  await writeFile(join(cwd, "image~1.png"), "old");
  const view = await prepare();
  expect(await readFile(join(view.cwd, "image~1.png"), "utf8")).toBe("old");
  await writeFile(join(view.cwd, "image~1.png"), "new");
  await writeFile(join(view.cwd, "notes~2.md"), "added");
  expect(await view.commit()).toEqual([]);
  expect(await readFile(join(cwd, "image~1.png"), "utf8")).toBe("new");
  expect(await readFile(join(cwd, "notes~2.md"), "utf8")).toBe("added");
});

it("skips only the ambiguous name when the destination resolves elsewhere", async () => {
  const { cwd, base, prepare } = await fixture();
  const view = await prepare();
  const alias = "SHORT~1";
  await symlink(base, join(cwd, alias), linkType);
  await mkdir(join(view.cwd, alias));
  await writeFile(join(view.cwd, alias, "unrelated"), "no");
  await writeFile(join(view.cwd, "notes"), "ok");
  expect(await view.commit()).toEqual([{ path: join("workspace", "项目", alias), reason: "possible short-name alias" }]);
  expect(existsSync(join(base, "unrelated"))).toBe(false);
  expect(await readFile(join(cwd, "notes"), "utf8")).toBe("ok");
  expect(await files.unambiguousName(alias, join(cwd, alias))).toBe(false);
  expect(await files.unambiguousName(alias, join(cwd, "missing"))).toBe(false);
});

it("reports an unresolvable source name without discarding the rest of the snapshot", async () => {
  const { cwd, prepare } = await fixture();
  await writeFile(join(cwd, "unknown~1"), "private");
  const check = files.unambiguousName;
  const spy = vi.spyOn(files, "unambiguousName").mockImplementation(async (...args) => args[0] !== "unknown~1" && check(...args));
  try {
    const view = await prepare();
    expect(existsSync(join(view.cwd, "unknown~1"))).toBe(false);
    expect(await readFile(join(view.cwd, "notes"), "utf8")).toBe("baseline");
    expect(await view.commit()).toEqual([{ path: join("workspace", "项目", "unknown~1"), reason: "possible short-name alias" }]);
  } finally { spy.mockRestore(); }
});
