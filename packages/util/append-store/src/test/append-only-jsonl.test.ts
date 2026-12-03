import { afterEach, expect, it } from "vitest";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppendOnlyJsonl, appendRowChecksum, type AppendLease, type AppendOnlyJsonlOptions } from "../append-only-jsonl.js";

type Item = { readonly n: number; readonly note?: string };
const logs: AppendOnlyJsonl<Item>[] = [];
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(logs.splice(0).map(log => log.close()));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function root(): Promise<string> { const dir = await mkdtemp(join(tmpdir(), "append-store-")); roots.push(dir); return dir; }
async function create(dir: string, options: Partial<AppendOnlyJsonlOptions<Item>> = {}): Promise<{ log: AppendOnlyJsonl<Item>; items: Item[] }> {
  const log = new AppendOnlyJsonl<Item>({ root: dir, fileName: "items.jsonl", ...options });
  logs.push(log);
  const items: Item[] = [];
  await log.open(item => { items.push(item); });
  return { log, items };
}

it("starts empty without a file, then replays what was appended", async () => {
  const dir = await root();
  const first = await create(dir);
  expect(first.log.count).toBe(0);
  expect(await first.log.append({ n: 1 })).toBe(1);
  expect(await first.log.append({ n: 2 }, (item, seq) => first.items.push({ ...item, note: `seq${seq}` }))).toBe(2);
  await first.log.close();
  const second = await create(dir);
  expect(second.items).toEqual([{ n: 1 }, { n: 2 }]);
  expect(second.log.count).toBe(2);
});

it("queues concurrent appends in call order", async () => {
  const dir = await root();
  const { log } = await create(dir);
  const seqs = await Promise.all([1, 2, 3, 4, 5].map(n => log.append({ n })));
  expect(seqs).toEqual([1, 2, 3, 4, 5]);
  const lines = (await readFile(log.path, "utf8")).trim().split("\n").map(line => JSON.parse(line) as { seq: number; record: Item; checksum: string });
  expect(lines.map(row => row.record.n)).toEqual([1, 2, 3, 4, 5]);
  expect(lines.every(row => row.checksum === appendRowChecksum(row.seq, row.record))).toBe(true);
});

it("saves a partial tail line as evidence and cuts it off", async () => {
  const dir = await root();
  const first = await create(dir);
  await first.log.append({ n: 1 });
  await first.log.close();
  const path = first.log.path;
  await writeFile(path, await readFile(path, "utf8") + '{"partial":');
  const second = await create(dir);
  expect(second.items).toEqual([{ n: 1 }]);
  expect(await readFile(path, "utf8")).toMatch(/\n$/);
  const evidence = await readdir(join(dir, "recovery"));
  expect(evidence).toHaveLength(1);
  expect(await readFile(join(dir, "recovery", evidence[0]!), "utf8")).toContain('{"partial":');
  await second.log.append({ n: 2 });
  expect(second.log.count).toBe(2);
});

it("refuses a complete row whose checksum or sequence does not match, and stays failed", async () => {
  const dir = await root();
  const first = await create(dir);
  await first.log.append({ n: 1, note: "a" });
  await first.log.close();
  await writeFile(first.log.path, (await readFile(first.log.path, "utf8")).replace('"a"', '"b"'));
  const broken = new AppendOnlyJsonl<Item>({ root: dir, fileName: "items.jsonl" });
  logs.push(broken);
  await expect(broken.open()).rejects.toThrow("cannot be recovered");
  expect(broken.failure).toBeInstanceOf(Error);
  await expect(broken.append({ n: 2 })).rejects.toThrow("cannot be recovered");
});

it("rejects a row that validate refuses, on replay and on append, without failing the store on append", async () => {
  const dir = await root();
  const validate = (item: Item, seq: number): void => { if (item.n !== seq) throw new Error(`n must equal seq ${seq}`); };
  const { log } = await create(dir, { validate });
  await expect(log.append({ n: 5 })).rejects.toThrow("n must equal seq 1");
  expect(log.failure).toBeUndefined();
  await log.append({ n: 1 });
  await log.close();
  await writeFile(log.path, (await readFile(log.path, "utf8")).replace(/^.*$/m, JSON.stringify({ seq: 1, record: { n: 9 }, checksum: appendRowChecksum(1, { n: 9 }) })));
  const again = new AppendOnlyJsonl<Item>({ root: dir, fileName: "items.jsonl", validate });
  logs.push(again);
  await expect(again.open()).rejects.toThrow("cannot be recovered");
});

it("works without a lease and calls an injected lease on open, append and close", async () => {
  const dir = await root();
  const calls: string[] = [];
  const lease: AppendLease = { assertOwned: async () => { calls.push("assert"); }, dispose: async () => { calls.push("dispose"); } };
  const { log } = await create(dir, { acquireLease: async () => { calls.push("acquire"); return lease; } });
  await log.append({ n: 1 });
  await log.close();
  expect(calls).toEqual(["acquire", "assert", "assert", "dispose"]);
  const bare = await create(dir);
  expect(bare.items).toHaveLength(1);
});

it("maps a lease that cannot be acquired to a locked error", async () => {
  const dir = await root();
  const log = new AppendOnlyJsonl<Item>({
    root: dir, fileName: "items.jsonl",
    acquireLease: async () => { throw new Error("held"); },
    createError: (kind, message, cause) => Object.assign(new Error(message), { kind, cause }),
  });
  await expect(log.open()).rejects.toMatchObject({ kind: "locked" });
});

it("stays failed after the lease is lost", async () => {
  const dir = await root();
  let lost = false;
  const { log } = await create(dir, { acquireLease: async () => ({ assertOwned: async () => { if (lost) throw new Error("lost"); }, dispose: async () => undefined }) });
  await log.append({ n: 1 });
  lost = true;
  await expect(log.append({ n: 2 })).rejects.toThrow("ownership lost");
  lost = false;
  await expect(log.append({ n: 3 })).rejects.toThrow("ownership lost");
  expect(log.count).toBe(1);
});

it("migrates old rows and rewrites the file atomically", async () => {
  const dir = await root();
  const path = join(dir, "items.jsonl");
  const old = [{ v: 1, n: 1 }, { v: 1, n: 2 }];
  await writeFile(path, old.map((record, i) => JSON.stringify({ seq: i + 1, record, checksum: appendRowChecksum(i + 1, record) })).join("\n") + "\n");
  const { log, items } = await create(dir, {
    migrate: raw => {
      const row = raw as { v?: number; n: number };
      return row.v === 1 ? { record: { n: row.n * 10 }, migrated: true } : { record: row as Item, migrated: false };
    },
  });
  expect(items).toEqual([{ n: 10 }, { n: 20 }]);
  expect(await readdir(dir)).not.toContain("items.jsonl.migrating");
  await log.close();
  const reread = await create(dir);
  expect(reread.items).toEqual([{ n: 10 }, { n: 20 }]);
  expect((await readFile(path, "utf8")).includes('"v"')).toBe(false);
});
