import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { readHostOwner } from "../index.js";

const release = vi.hoisted(() => ({ path: "" }));
vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    async lstat(path: string) {
      const info = await fs.lstat(path);
      if (path === release.path) await fs.rm(path, { recursive: true });
      return info;
    },
  };
});

it("recognizes release between the directory check and the owner read, but rejects an incomplete lock", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "admin-release-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "host-admin", ".writer-lock");
  await mkdir(path, { recursive: true });
  await expect(readHostOwner(root)).rejects.toMatchObject({ code: "SESSION_WRITER_LOCKED" });
  await writeFile(join(path, "owner.json"), "invalid");
  await expect(readHostOwner(root)).rejects.toMatchObject({ code: "SESSION_WRITER_LOCKED" });
  release.path = path;
  await expect(readHostOwner(root)).resolves.toBeUndefined();
});

it("waits for a lock whose directory is removed, or whose owner is written, a moment after the other step", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "admin-settle-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "host-admin", ".writer-lock");
  await mkdir(path, { recursive: true });
  const removed = new Promise<void>((resolve, reject) => setTimeout(() => void rm(path, { recursive: true }).then(resolve, reject), 150));
  await expect(readHostOwner(root)).resolves.toBeUndefined();
  await removed;

  await mkdir(path);
  const owner = { sessionDir: join(root, "host-admin"), sessionId: "host", runtimeId: "manual", pid: 42, startedAt: 1234, nonce: "00000000-0000-4000-8000-000000000000" };
  const written = new Promise<void>((resolve, reject) => setTimeout(() => void writeFile(join(path, "owner.json"), JSON.stringify(owner)).then(resolve, reject), 150));
  await expect(readHostOwner(root)).resolves.toEqual({ dataRoot: root, launch: "manual", pid: 42, startedAt: 1234, holderId: owner.nonce });
  await written;
});
