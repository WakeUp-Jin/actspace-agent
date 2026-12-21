import { afterEach, expect, it } from "vitest";
import { mkdir, mkdtemp, readdir, readFile, rm, appendFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { HostUploads } from "../uploads.js";
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
async function fixture() { const root = await mkdtemp(join(tmpdir(), "host-upload-")); roots.push(root); return { root, store: new HostUploads(root) }; }
it("rejects oversized declarations and corrupt chunks without advancing the acknowledged offset", async () => {
  const { store } = await fixture();
  await expect(store.begin({ deviceId: "d", sessionId: "s", name: "huge", size: 21 * 1024 * 1024, sha256: hash("") })).rejects.toThrow();
  const item = await store.begin({ deviceId: "d", sessionId: "s", name: "file", size: 3, sha256: hash("abc") });
  await expect(store.write("d", "s", item.id, 0, Buffer.from("abc").toString("base64"), hash("bad"))).rejects.toThrow();
  expect((await store.status("d", "s", item.id)).offset).toBe(0);
  await store.write("d", "s", item.id, 0, Buffer.from("xyz").toString("base64"), hash("xyz"));
  await expect(store.finish("d", "s", item.id)).rejects.toThrow();
  await expect(store.pin("d", "s", [item.id], "task")).rejects.toThrow();
});
it("resumes acknowledged offsets after restart, retries identically and rejects conflicting bytes", async () => {
  const { root, store } = await fixture();
  const item = await store.begin({ deviceId: "d", sessionId: "s", name: "sample.txt", size: 6, sha256: hash("abcdef") });
  await store.write("d", "s", item.id, 0, Buffer.from("abc").toString("base64"), hash("abc"));
  await appendFile(join(root, item.id, "content"), "unacknowledged");
  const recovered = new HostUploads(root);
  expect((await recovered.status("d", "s", item.id)).offset).toBe(3);
  await expect(recovered.status("other", "s", item.id)).rejects.toThrow("ownership");
  expect((await recovered.write("d", "s", item.id, 0, Buffer.from("abc").toString("base64"), hash("abc"))).offset).toBe(3);
  await expect(recovered.write("d", "s", item.id, 0, Buffer.from("xyz").toString("base64"), hash("xyz"))).rejects.toThrow("differs");
  await recovered.write("d", "s", item.id, 3, Buffer.from("def").toString("base64"), hash("def"));
  await recovered.finish("d", "s", item.id);
  await recovered.pin("d", "s", [item.id], "submit");
  expect(await recovered.read("s", item.id, 0, 10)).toEqual({ data: Buffer.from("abcdef").toString("base64"), sha256: hash("abcdef"), size: 6 });
  await expect(recovered.read("other", item.id, 0, 10)).rejects.toThrow("not found");
});
it("protects pinned content from cleanup and abort, rejects ownership and incomplete pins", async () => {
  const { root } = await fixture(); let now = 0;
  const store = new HostUploads(root, () => now);
  const item = await store.begin({ deviceId: "d", sessionId: "s", name: "empty.txt", size: 0, sha256: hash("") });
  await expect(store.finish("other", "s", item.id)).rejects.toThrow("ownership");
  await expect(store.pin("d", "s", [item.id], "task")).rejects.toThrow("incomplete");
  await store.finish("d", "s", item.id);
  await store.pin("d", "s", [item.id], "task");
  const orphan = await store.begin({ deviceId: "d", sessionId: "s", name: "orphan.txt", size: 0, sha256: hash("") });
  now = 90_000_000; await store.cleanup();
  await expect(store.finish("d", "s", orphan.id)).rejects.toThrow("not found");
  await expect(store.abort("d", "s", item.id)).rejects.toThrow("cannot be deleted");
  expect((await store.read("s", item.id, 0, 1)).size).toBe(0);
});
it("counts only a device's unpinned uploads against its staging quota across pin, abort, restart, reconcile and cleanup", async () => {
  const { root } = await fixture(); let now = 0;
  const store = new HostUploads(root, () => now);
  const big = (uploads: HostUploads, deviceId = "d") => uploads.begin({ deviceId, sessionId: "s", name: "big.bin", size: 20 * 1024 * 1024, sha256: hash("") });
  const staged = [];
  for (let index = 0; index < 9; index++) staged.push(await big(store));
  const small = await store.begin({ deviceId: "d", sessionId: "s", name: "small.txt", size: 3, sha256: hash("abc") });
  await expect(big(store)).rejects.toMatchObject({ kind: "LIMIT_EXCEEDED" });
  await big(store, "other");

  await store.write("d", "s", small.id, 0, Buffer.from("abc").toString("base64"), hash("abc"));
  await store.finish("d", "s", small.id); await store.pin("d", "s", [small.id], "task");
  const tenth = await big(store);
  await expect(big(store)).rejects.toMatchObject({ kind: "LIMIT_EXCEEDED" });
  await store.abort("d", "s", tenth.id);
  await big(store);
  await expect(big(store)).rejects.toMatchObject({ kind: "LIMIT_EXCEEDED" });

  const reopened = new HostUploads(root, () => now);
  await expect(big(reopened)).rejects.toMatchObject({ kind: "LIMIT_EXCEEDED" });
  await reopened.abort("d", "s", staged[0]!.id);
  // The task behind the pin never became durable, so the 3-byte upload is staged again.
  await reopened.reconcilePins(async () => false);
  await expect(big(reopened)).rejects.toMatchObject({ kind: "LIMIT_EXCEEDED" });
  now = 90_000_000; await reopened.cleanup();
  for (let index = 0; index < 10; index++) await big(reopened);
  await expect(big(reopened)).rejects.toMatchObject({ kind: "LIMIT_EXCEEDED" });
});
it("blocks a pinned upload whose content was altered after it was verified", async () => {
  const { root, store } = await fixture();
  const item = await store.begin({ deviceId: "d", sessionId: "s", name: "note.txt", size: 6, sha256: hash("abcdef") });
  await store.write("d", "s", item.id, 0, Buffer.from("abcdef").toString("base64"), hash("abcdef"));
  await store.finish("d", "s", item.id); await store.pin("d", "s", [item.id], "task");
  expect(await store.resolve("s", item.id)).toEqual({ path: join(root, item.id, "content"), mediaType: "application/octet-stream" });
  expect(Buffer.from((await store.read("s", item.id, 2, 3)).data, "base64").toString()).toBe("cde");
  await writeFile(join(root, item.id, "content"), "abcdeX");
  await expect(store.read("s", item.id, 2, 3)).rejects.toMatchObject({ kind: "RECOVERY_BLOCKED" });
  await expect(store.resolve("s", item.id)).rejects.toMatchObject({ kind: "RECOVERY_BLOCKED" });
  await expect(store.readForSession("s", item.id)).rejects.toMatchObject({ kind: "RECOVERY_BLOCKED" });
  await writeFile(join(root, item.id, "content"), "abcdef");
  expect(Buffer.from((await store.readForSession("s", item.id)).bytes).toString()).toBe("abcdef");
  expect(await store.readForSession("s", item.id)).toMatchObject({ fileName: "note.txt" });
});
it("reconciles orphan pins against durable tasks before staging cleanup", async () => {
  const { root } = await fixture(); let now = 0;
  const uploads = new HostUploads(root, () => now);
  const create = async (pin: string) => {
    const upload = await uploads.begin({ deviceId: "d", sessionId: "s", name: "file", size: 0, sha256: hash("") });
    await uploads.finish("d", "s", upload.id); await uploads.pin("d", "s", [upload.id], pin); return upload;
  };
  const committed = await create("committed"), orphan = await create("orphan");
  await uploads.reconcilePins(async (_session, id) => id === "committed"); now = 90_000_000; await uploads.cleanup();
  expect((await uploads.describe("s", committed.id)).complete).toBe(true);
  await expect(uploads.describe("s", orphan.id)).rejects.toThrow("not found");
});
it("leaves entries it did not create in the uploads directory alone, however old", async () => {
  const { root } = await fixture(); let now = 0;
  const uploads = new HostUploads(root, () => now);
  const stale = await uploads.begin({ deviceId: "d", sessionId: "s", name: "file", size: 1, sha256: hash("a") });
  // A file manager leaves files like this in any directory it shows.
  await writeFile(join(root, ".DS_Store"), "x");
  await mkdir(join(root, "notes"));
  now = Date.now() + 90_000_000;
  await uploads.cleanup();
  await uploads.reconcilePins(async () => true);
  expect((await readdir(root)).sort()).toEqual([".DS_Store", "notes", "unsettled.json"]);
  await expect(uploads.status("d", "s", stale.id)).rejects.toThrow("not found");
  expect((await uploads.begin({ deviceId: "d", sessionId: "s", name: "file", size: 1, sha256: hash("a") })).offset).toBe(0);
});

/** The uploads the store still has to look at: staged ones, and pinned ones whose task is not known to be in the ledger. */
const listed = async (root: string) => (JSON.parse(await readFile(join(root, "unsettled.json"), "utf8")) as { ids: string[] }).ids.sort();
async function pinned(store: HostUploads, submission: string) {
  const upload = await store.begin({ deviceId: "d", sessionId: "s", name: "file", size: 0, sha256: hash("") });
  await store.finish("d", "s", upload.id); await store.pin("d", "s", [upload.id], submission);
  return upload.id;
}
/** What the Host does with the uploads before it serves. `asked` is the submissions it looked up in the ledger, each of which opens a Session. */
async function restart(root: string, inLedger: (submission: string) => boolean = () => true, now = Date.now) {
  const store = new HostUploads(root, now), asked: string[] = [];
  await store.cleanup();
  await store.reconcilePins(async (_session, submission) => { asked.push(submission); return inLedger(submission); });
  return { store, asked: asked.sort() };
}
it("looks up a pin at the next start only while its submission is unconfirmed, and never opens a confirmed upload again", async () => {
  const { root, store } = await fixture();
  const confirmed = await pinned(store, "confirmed"), accepted = await pinned(store, "accepted"), lost = await pinned(store, "lost");
  const staged = await store.begin({ deviceId: "d", sessionId: "s", name: "file", size: 0, sha256: hash("") });
  // Nothing pins the staged upload, so it stays listed: cleanup still has to find it.
  await store.confirm([confirmed, staged.id]);
  expect(await listed(root)).toEqual([accepted, lost, staged.id].sort());
  // A confirmed upload is not read again, so a state file nothing can parse goes unnoticed.
  await writeFile(join(root, confirmed, "state.json"), "{");

  const first = await restart(root, submission => submission === "accepted");
  expect(first.asked).toEqual(["accepted", "lost"]);
  expect((await first.store.describe("s", accepted)).complete).toBe(true);
  await expect(first.store.describe("s", lost)).rejects.toThrow("not found");
  // The task behind `lost` never reached the ledger: the upload is staged again, and still listed.
  expect(await listed(root)).toEqual([lost, staged.id].sort());
  expect((await restart(root)).asked).toEqual([]);
});
it.each([
  ["is missing", (path: string) => rm(path)],
  ["cannot be parsed", (path: string) => writeFile(path, "{")],
  ["has a version this one does not know", (path: string) => writeFile(path, JSON.stringify({ version: 2, ids: [] }))],
])("looks up every pin once when the list of unsettled uploads %s", async (_case, damage) => {
  const { root, store } = await fixture();
  const kept = await pinned(store, "kept"), gone = await pinned(store, "gone");
  await store.confirm([kept, gone]);
  await writeFile(join(root, ".DS_Store"), "x");
  await damage(join(root, "unsettled.json"));

  const first = await restart(root, submission => submission === "kept");
  expect(first.asked).toEqual(["gone", "kept"]);
  expect((await first.store.describe("s", kept)).complete).toBe(true);
  expect(await listed(root)).toEqual([gone]);
  expect((await restart(root)).asked).toEqual([]);
});
it("lists a confirmed upload again when another submission pins it or its task may leave the ledger", async () => {
  const { root } = await fixture(); let now = 0;
  const store = new HostUploads(root, () => now);
  const shared = await pinned(store, "first"), rewound = await pinned(store, "rewound"), untouched = await pinned(store, "untouched");
  await store.confirm([shared, rewound, untouched]);
  expect(await listed(root)).toEqual([]);
  await store.pin("d", "s", [shared], "second");
  // Names that are not uploads come from task content and are ignored.
  await store.unsettle([rewound, "not-an-upload"]);
  expect(await listed(root)).toEqual([shared, rewound].sort());

  const first = await restart(root, submission => submission === "first", () => now);
  expect(first.asked).toEqual(["first", "rewound", "second"]);
  // `shared` keeps the pin of the task that is in the ledger. `rewound` has none left and goes once it is a day old.
  expect(await listed(root)).toEqual([rewound]);
  now = 90_000_000; await first.store.cleanup();
  expect((await readdir(root)).sort()).toEqual([shared, untouched, "unsettled.json"].sort());
  expect(await listed(root)).toEqual([]);
});
it("drops a listed upload that is gone, and removes one without a state file once it is a day old", async () => {
  const { root } = await fixture(); let now = Date.now();
  const store = new HostUploads(root, () => now);
  const begin = () => store.begin({ deviceId: "d", sessionId: "s", name: "file", size: 1, sha256: hash("a") });
  const gone = await begin(), bare = await begin(), aborted = await begin();
  // A begin that stopped after listing the upload, and one that stopped before writing its state.
  await rm(join(root, gone.id), { recursive: true });
  await rm(join(root, bare.id, "state.json"));
  // Removing an upload leaves its name on the list until the list is next written.
  await store.abort("d", "s", aborted.id);
  expect(await listed(root)).toEqual([gone.id, bare.id, aborted.id].sort());

  const reopened = new HostUploads(root, () => now);
  await reopened.cleanup();
  expect(await listed(root)).toEqual([bare.id]);
  now += 90_000_000; await reopened.cleanup();
  expect(await readdir(root)).toEqual(["unsettled.json"]);
  expect(await listed(root)).toEqual([]);
});
it("keeps what a start that was cut short had already looked up", async () => {
  const { root, store } = await fixture();
  const submissions = ["a", "b", "c", "d", "e"];
  for (const submission of submissions) await pinned(store, submission);
  let now = 0;
  const asked: string[] = [];
  // Each lookup opens a Session, which can take seconds. The list is written as the check goes, about once a second.
  await expect(new HostUploads(root, () => now).reconcilePins(async (_session, submission) => {
    if (asked.length === 3) throw new Error("cut short");
    asked.push(submission); now += 1_000;
    return true;
  })).rejects.toThrow("cut short");
  const next = await restart(root);
  expect(next.asked).toHaveLength(2);
  expect([...asked, ...next.asked].sort()).toEqual(submissions);
});
