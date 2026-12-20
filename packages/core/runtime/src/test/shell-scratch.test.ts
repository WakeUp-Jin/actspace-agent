import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { canonicalizeFileResource, evaluateGlobalBoundary } from "@actspace/tool-runtime";
import { isSessionScriptPath } from "../harness/agent-factory-plugin.js";
import { createShellScratch, sweepShellScratch } from "../startup/shell-scratch.js";

let home: string, tmp: string, sessions: string;
let scratch: ReturnType<typeof createShellScratch>;
const linkType = process.platform === "win32" ? "junction" : "dir";

beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "ActSpace 临时 ")));
  tmp = join(home, "tmp");
  sessions = join(home, "sessions");
  scratch = createShellScratch(tmp);
});
afterEach(async () => {
  await scratch.dispose();
  vi.useRealTimers();
  await rm(home, { recursive: true, force: true });
});

it("keeps scripts across restart, shares only forks and recreates the same path", async () => {
  const { value } = scratch;
  const path = value.directory("parent");
  expect(path).toBe(join(tmp, "scripts", "parent"));
  const release = value.share("child", "parent");
  const grandchild = value.share("grandchild", "child");
  expect(value.directory("grandchild")).toBe(path);
  expect(value.directory("child")).toBe(path);
  expect(value.directory("delegated")).not.toBe(path);
  release();
  expect(value.directory("child")).not.toBe(path);
  grandchild();
  expect(() => value.directory("../escape")).toThrow();
  await writeFile(join(path, "keep"), "saved");
  await scratch.dispose();
  scratch = createShellScratch(tmp);
  expect(scratch.value.directory("parent")).toBe(path);
  expect(await readFile(join(path, "keep"), "utf8")).toBe("saved");
  await rm(path, { recursive: true });
  expect(scratch.value.directory("parent")).toBe(path);
  expect(existsSync(path)).toBe(true);
});

it("only exempts canonical reads and writes in the active session or fork", async () => {
  const { value } = scratch;
  const workspace = join(home, "workspace");
  await mkdir(workspace);
  const owner = value.directory("parent"), other = value.directory("other");
  const file = join(owner, "script");
  await writeFile(file, "hello");
  await writeFile(join(other, "script"), "private");
  await symlink(other, join(owner, "link"), linkType);
  const check = async (id: string, path: string, access: "read" | "write" | "delete") => {
    const resource = await canonicalizeFileResource(path, access, workspace);
    return evaluateGlobalBoundary("default", workspace, [resource], undefined,
      (target, mode) => isSessionScriptPath(value, id, target, mode)).kind;
  };
  expect(await check("parent", file, "read")).toBe("pass");
  expect(await check("parent", file, "write")).toBe("pass");
  expect(await check("parent", join(owner, "new"), "write")).toBe("pass");
  expect(await check("parent", file, "delete")).toBe("ask");
  for (const path of [tmp, join(tmp, "scripts"), other, join(owner, "link", "script")]) {
    expect(await check("parent", path, "read")).toBe("ask");
  }
  expect(await check("parent", join(owner, "link", "script"), "write")).toBe("ask");
  const release = value.share("fork", "parent");
  expect(await check("fork", file, "write")).toBe("pass");
  release();
  expect(await check("fork", file, "write")).toBe("ask");
  await symlink(other, join(tmp, "scripts", "redirect"), linkType);
  expect(await check("redirect", join(other, "script"), "read")).toBe("ask");
  expect(() => value.directory("redirect")).toThrow();
});

it("cleans at seven days or after deletion, preserving unloaded sessions, nested activity, links and logs", async () => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  const cutoff = now - 7 * 86400_000;
  const { directory } = scratch.value;
  for (const id of ["old", "unloaded", "updated"]) await mkdir(join(sessions, id), { recursive: true });
  const old = directory("old"), unloaded = directory("unloaded"), updated = directory("updated"), deleted = directory("deleted");
  await writeFile(join(updated, "script"), "recent");
  await writeFile(join(sessions, "old", "journal.jsonl"), "keep");
  await utimes(join(sessions, "old", "journal.jsonl"), new Date(cutoff), new Date(cutoff));
  await mkdir(join(sessions, "deleted"));
  await writeFile(join(sessions, "deleted", "journal.jsonl"), "persisted");
  await sweepShellScratch(tmp, sessions, now);
  await rm(join(sessions, "deleted"), { recursive: true });
  await symlink(sessions, join(deleted, "external"), linkType);
  await symlink(sessions, join(tmp, "scripts", "linked"), linkType);
  for (const [path, time] of [[old, cutoff], [updated, cutoff - 1000], [unloaded, cutoff + 1000]] as const) {
    await utimes(path, new Date(time), new Date(time));
  }
  await sweepShellScratch(tmp, sessions, now);
  expect(existsSync(old)).toBe(false);
  expect(existsSync(deleted)).toBe(false);
  expect(existsSync(unloaded)).toBe(true);
  expect(existsSync(updated)).toBe(true);
  expect(existsSync(join(tmp, "scripts", "linked"))).toBe(true);
  expect(await readFile(join(sessions, "old", "journal.jsonl"), "utf8")).toBe("keep");
});

it("does not create or clean scripts through a redirected root", async () => {
  await mkdir(join(sessions, "unrelated"), { recursive: true });
  await symlink(sessions, join(tmp, "scripts"), linkType);
  expect(() => scratch.value.directory("new")).toThrow();
  await sweepShellScratch(tmp, join(home, "missing"), Date.now() + 8 * 86400_000);
  expect(existsSync(join(sessions, "new"))).toBe(false);
  expect(existsSync(join(sessions, "unrelated"))).toBe(true);
});

it("sweeps again while the Host is alive and stops on disposal", async () => {
  await scratch.dispose();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  await mkdir(join(sessions, "s"), { recursive: true });
  await writeFile(join(sessions, "s", "journal.jsonl"), "persisted");
  scratch = createShellScratch(tmp, sessions);
  const path = scratch.value.directory("s");
  await rm(join(sessions, "s"), { recursive: true });
  // The startup sweep does real I/O and may still be running when the hour passes; that tick is
  // then skipped. Keep advancing until a sweep that started after the deletion has finished.
  await vi.waitFor(async () => {
    await vi.advanceTimersByTimeAsync(3600_000);
    expect(existsSync(path)).toBe(false);
  }, { timeout: 4_000 });
  await scratch.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it("uses journal activity and retains temporary CLI scripts until they expire", async () => {
  await mkdir(join(sessions, "recent"), { recursive: true });
  await writeFile(join(sessions, "recent", "journal.jsonl"), "recent activity");
  const recent = scratch.value.directory("recent");
  const cli = scratch.value.directory("ephemeral");
  await writeFile(join(cli, "script"), "fresh");
  await utimes(recent, new Date(0), new Date(0));
  await sweepShellScratch(tmp, sessions);
  expect.soft(existsSync(recent)).toBe(true);
  expect.soft(existsSync(join(cli, "script"))).toBe(true);
  await sweepShellScratch(tmp, sessions, Date.now() + 8 * 86400_000);
  expect(existsSync(recent)).toBe(false);
  expect(existsSync(cli)).toBe(false);
});

it("protects open Sessions and the original owner until the last nested fork leaves", async () => {
  await scratch.dispose();
  await mkdir(sessions);
  let running = true;
  scratch = createShellScratch(tmp, sessions, id => running && id === "open");
  const open = scratch.value.directory("open");
  const parent = scratch.value.directory("parent");
  const expired = scratch.value.directory("expired");
  for (const path of [open, parent, expired]) await utimes(path, new Date(0), new Date(0));
  const release = scratch.value.share("fork", "parent");
  const last = scratch.value.share("nested", "fork");
  release();
  await sweepShellScratch(tmp, sessions);
  expect(existsSync(open)).toBe(true);
  expect(existsSync(parent)).toBe(true);
  expect(existsSync(expired)).toBe(false);
  last();
  running = false;
  await sweepShellScratch(tmp, sessions);
  expect(existsSync(open)).toBe(false);
  expect(existsSync(parent)).toBe(false);
});

it("distinguishes a deleted persisted session from a CLI log directory after restart", async () => {
  await scratch.dispose();
  for (const id of ["logged", "durable"]) await mkdir(join(sessions, id), { recursive: true });
  await writeFile(join(sessions, "durable", "journal.jsonl"), "persisted");
  scratch = createShellScratch(tmp, sessions);
  const logged = scratch.value.directory("logged");
  const durable = scratch.value.directory("durable");
  await scratch.dispose();
  for (const id of ["logged", "durable"]) await rm(join(sessions, id), { recursive: true });
  scratch = createShellScratch(tmp, sessions, id => id === "durable");
  await scratch.dispose();
  expect(existsSync(durable)).toBe(true);
  await sweepShellScratch(tmp, sessions);
  expect(existsSync(logged)).toBe(true);
  expect(existsSync(durable)).toBe(false);
});
