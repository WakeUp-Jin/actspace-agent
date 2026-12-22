import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionWriterLease } from "@actspace/session-persistence-jsonl/writer-lease";
import { expect, it, onTestFinished } from "vitest";
import { acquireDesktopLauncher, readHostOwner, verifyHostOwner } from "../index.js";

async function dataRoot() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "host-lock-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}
async function hostLock(root: string, options: { runtimeId?: string; processStartedAt?: () => number } = {}) {
  const lease = await SessionWriterLease.acquire({ sessionDir: join(root, "host-admin"), sessionId: "host", runtimeId: "desktop", ...options });
  onTestFinished(() => lease.dispose());
  return lease;
}

it("reads the Host lock as its owner, and verifies the record only while that process holds it", async () => {
  const root = await dataRoot();
  expect(await readHostOwner(root)).toBeUndefined();
  const lease = await hostLock(root);
  const owner = (await readHostOwner(root))!;
  expect(owner).toEqual({ dataRoot: root, launch: "desktop", pid: process.pid, startedAt: lease.owner.startedAt, holderId: lease.owner.nonce });
  expect(await verifyHostOwner(owner)).toBe(true);
  for (const changed of [{ holderId: "changed" }, { startedAt: owner.startedAt + 1 }, { launch: "manual" as const }, { pid: owner.pid + 1 }]) {
    expect(await verifyHostOwner({ ...owner, ...changed })).toBe(false);
  }
  await lease.dispose();
  expect(await readHostOwner(root)).toBeUndefined();
  expect(await verifyHostOwner(owner)).toBe(false);
});

it("does not verify a record whose process started at another time, even when the lock still says so", async () => {
  const root = await dataRoot();
  await hostLock(root, { processStartedAt: () => 1234 });
  const owner = (await readHostOwner(root))!;
  expect(owner).toMatchObject({ pid: process.pid, startedAt: 1234 });
  expect(await verifyHostOwner(owner)).toBe(false);
});

it("refuses a lock in the Host's place that no Host launch wrote", async () => {
  const root = await dataRoot();
  await hostLock(root, { runtimeId: "someone-else" });
  await expect(readHostOwner(root)).rejects.toMatchObject({ code: "SESSION_WRITER_LOCKED" });
});

it("holds one launcher lock per data root whichever path names it, apart from the Host lock", async () => {
  const root = await dataRoot();
  const data = join(root, "actual"), alias = join(root, "alias");
  await mkdir(data); await symlink(data, alias, "junction");
  const launcher = await acquireDesktopLauncher(alias);
  onTestFinished(() => launcher.dispose());
  await expect(acquireDesktopLauncher(data)).rejects.toMatchObject({ code: "SESSION_WRITER_LOCKED" });
  expect(await readHostOwner(data)).toBeUndefined();
  await launcher.dispose();
  await (await acquireDesktopLauncher(data)).dispose();
});
