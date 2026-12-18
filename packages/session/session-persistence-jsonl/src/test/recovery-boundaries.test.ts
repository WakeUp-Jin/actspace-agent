import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { createCoreCodecRegistry, createSessionHeader } from "@actspace/session-journal";
import { afterEach, expect, it, vi } from "vitest";
import { SessionWriterLease } from "../writer-lease.js";
import { JsonlSessionStorage } from "../storage.js";
import { inspectJsonlSession } from "../jsonl-reader.js";
import { repairTornJsonlSession } from "../repair.js";

const fault = vi.hoisted(() => ({ step: "", trace: [] as string[], handoff: async () => {} }));
vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  async function hit(step: string) {
    fault.trace.push(step);
    if (fault.step === step) throw new Error(step);
  }
  return { ...fs,
    async copyFile(...args: Parameters<typeof fs.copyFile>) { await hit("copy"); return fs.copyFile(...args); },
    async rename(...args: Parameters<typeof fs.rename>) {
      await hit(String(args[0]).includes(".backup-") ? "publish-backup" : "replace");
      return fs.rename(...args);
    },
    async open(...args: Parameters<typeof fs.open>) {
      const path = String(args[0]);
      if (path.includes(".repair-")) await hit("open-prefix");
      const file = await fs.open(...args);
      if (path.includes(".repair-")) {
        const write = file.writeFile.bind(file);
        file.writeFile = async (...input) => { await hit("write-prefix"); return write(...input); };
      }
      const sync = file.sync.bind(file);
      file.sync = async () => {
        const step = path.includes(".backup-") ? "backup" : basename(path) === "recovery" ? "recovery-dir"
          : path.includes(".repair-") ? "prefix" : fault.trace.includes("replace") ? "final-dir" : "parent-dir";
        await hit(step);
        await sync();
        if (step === "prefix") await fault.handoff();
      };
      return file;
    },
  };
});
const roots: string[] = [];
async function root() {
  const path = await mkdtemp(join(tmpdir(), "writer-boundary-"));
  roots.push(path);
  return path;
}
afterEach(async () => {
  fault.step = "";
  fault.handoff = async () => {};
  vi.restoreAllMocks();
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true });
});
const steps = ["copy","backup","publish-backup","recovery-dir","parent-dir","open-prefix","write-prefix","prefix","ownership","replace","final-dir"]
  .filter(step => process.platform !== "win32" || !step.endsWith("-dir"));
it.each([...steps, "handoff", "journal-change", "success"])("protects the full journal at %s", async cut => {
  const dataRoot = await root();
  const registry = createCoreCodecRegistry();
  const storage = new JsonlSessionStorage({ dataRoot, runtimeId: "test", registry });
  const session = await storage.create(createSessionHeader({ sessionId: "s", createdAt: new Date().toISOString(), lineage: null,
    createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } }));
  await session.close();
  await storage.close();
  const path = storage.journalPath("s");
  const clean = await readFile(path);
  await appendFile(path, '{"torn":');
  const inspection = await inspectJsonlSession(path, registry, "s");
  const original = await readFile(path);
  const backup = join(dirname(path), "recovery", inspection.contentDigest + ".journal.jsonl");
  const owner = join(dirname(path), ".writer-lock", "owner.json");
  if (cut === "handoff") fault.handoff = async () => {
    await writeFile(owner, JSON.stringify({ ...JSON.parse(await readFile(owner,"utf8")), nonce: randomUUID() }));
  };
  if (cut === "journal-change") fault.handoff = () => appendFile(path, "x");
  const check = SessionWriterLease.prototype.assertOwned;
  vi.spyOn(SessionWriterLease.prototype, "assertOwned").mockImplementation(async function(this: SessionWriterLease) {
    fault.trace.push("ownership");
    if (cut === "ownership") throw new Error("lost");
    await check.call(this);
  });
  fault.trace.length = 0;
  fault.step = cut;
  const result = repairTornJsonlSession({ inspection, registry, runtimeId: "repair" });
  if (cut === "success") await expect(result).resolves.toMatchObject({ forensicPath: backup });
  else await expect(result).rejects.toThrow();
  if (cut === "success" || cut === "final-dir") {
    expect(fault.trace).toEqual(steps);
    expect(await readFile(path)).toEqual(clean);
    expect(await readFile(backup)).toEqual(original);
  } else {
    expect(await readFile(path)).toEqual(cut === "journal-change" ? Buffer.concat([original, Buffer.from("x")]) : original);
    if (steps.includes(cut)) expect(fault.trace).toEqual(steps.slice(0, steps.indexOf(cut) + 1));
    if (cut === "handoff") expect(await readFile(owner,"utf8")).toContain("nonce");
  }
});

it.each(["absent", "empty", "partial", "invalid", "published"])("never takes an unverified lock during owner publication at %s", async cut => {
  const sessionDir = await root();
  const lock = join(sessionDir, ".writer-lock");
  const path = join(lock, "owner.json");
  const opts = { sessionDir, sessionId: "s", runtimeId: "r", pid: 88, isProcessAlive: () => true, processStartedAt: () => 123000 };
  const owner = { ...opts, pid: 77, nonce: randomUUID(), startedAt: 123000 };
  const bytes = { absent: undefined, empty: "", partial: '{"pid":77', invalid: JSON.stringify({ ...owner, startedAt: null }),
    published: JSON.stringify(owner) }[cut];
  await mkdir(lock);
  if (bytes !== undefined) await writeFile(path, bytes);
  await expect(SessionWriterLease.acquire(opts)).rejects.toMatchObject({ code: "SESSION_WRITER_LOCKED" });
  if (bytes !== undefined) expect(await readFile(path, "utf8")).toBe(bytes);
  else await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
});

it("fails closed before publication, after a lost probe and on an earlier OS time for the same live writer", async () => {
  const sessionDir = await root();
  const opts = { sessionDir, sessionId: "s", runtimeId: "r", pid: 77, isProcessAlive: () => true };
  const path = join(sessionDir, ".writer-lock", "owner.json");
  await expect(SessionWriterLease.acquire({ ...opts, processStartedAt: () => undefined })).rejects.toMatchObject({code:"SESSION_WRITER_LOCKED"});
  await expect(readFile(path)).rejects.toMatchObject({code:"ENOENT"});
  const holder = await SessionWriterLease.acquire({ ...opts, processStartedAt: () => 123456 });
  try {
    for (const result of [undefined, 123000, 123456]) {
      await expect(SessionWriterLease.acquire({ ...opts, pid: 88, processStartedAt: id => id === 88 ? 210000 : result }))
        .rejects.toMatchObject({code:"SESSION_WRITER_LOCKED"});
      expect(JSON.parse(await readFile(path, "utf8")).nonce).toBe(holder.owner.nonce);
    }
  } finally { await holder.dispose(); }
});
