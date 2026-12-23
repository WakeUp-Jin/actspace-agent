import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { HostUploads } from "../uploads.js";
import type { HostRpcOptions } from "../rpc.js";
import { fixtureRpc } from "./rpc-fixture.js";

// `tasks.submit` tells the uploads when a task's attachments need no further look, so that a Host start
// only opens the Sessions of submissions that did not finish.
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
type Task = { taskId: string; submissionId: string; content: unknown; acceptedSeq: number };

async function fixture(admit?: () => (taskId: string) => void) {
  const root = await mkdtemp(join(tmpdir(), "upload-settlement-")); roots.push(root);
  const uploads = new HostUploads(root);
  // A ledger that accepts tasks in order, one Run each. An edit removes the edited Run's task and every later one.
  const tasks: Task[] = [], runs: { runId: string; taskId: string }[] = [];
  let refusal: Error | undefined, accepted = 0;
  const accept = (submissionId: string, content: unknown) => {
    if (refusal) throw refusal;
    const taskId = `task-${++accepted}`;
    tasks.push({ taskId, submissionId, content, acceptedSeq: accepted * 10 });
    runs.push({ runId: `run-${accepted}`, taskId });
    return { task: { taskId } };
  };
  const application = {
    submitTask: vi.fn(async (_session: string, submissionId: string, content: unknown) => accept(submissionId, content)),
    rewindAndSubmit: vi.fn(async (_session: string, rewind: { runId: string }, submissionId: string, content: unknown) => {
      if (refusal) throw refusal;
      const from = runs.findIndex(run => run.runId === rewind.runId);
      tasks.splice(from); runs.splice(from);
      return accept(submissionId, content);
    }),
    taskCommand: async () => ({ snapshot: { sessionId: "s", revision: accepted, tasks: [...tasks], runs: [...runs] } }),
    inspectSession: async () => ({}),
  };
  const rpc = fixtureRpc({
    application, uploads, state: () => "ready",
    computerUse: admit && { admit },
    config: { workspaces: [], providers: [], defaultModel: "local/model" },
  } as unknown as HostRpcOptions);
  return {
    uploads, application,
    refuse(error: Error) { refusal = error; },
    async upload(text: string) {
      const bytes = Buffer.from(text);
      const { id } = await uploads.begin({ deviceId: "d", sessionId: "s", name: `${text}.txt`, size: bytes.length, sha256: digest(bytes) });
      await uploads.write("d", "s", id, 0, bytes.toString("base64"), digest(bytes));
      await uploads.finish("d", "s", id);
      return id;
    },
    submit: (submissionId: string, uploadIds: string[], editedRun?: string) => rpc.dispatch("tasks.submit",
      { sessionId: "s", submissionId, content: submissionId, uploadIds, ...(editedRun ? { rewind: { runId: editedRun, expectedThroughSeq: 1 } } : {}) },
      { deviceId: "d", connectionId: "c", notify() {}, onClose() {}, afterReply() {} }),
    /** The uploads the next start has to look at. */
    listed: async () => (JSON.parse(await readFile(join(root, "unsettled.json"), "utf8")) as { ids: string[] }).ids.sort(),
    /** What the Host does with the uploads before it serves. `asked` is the submissions it looked up in the ledger. */
    async restart(now = Date.now) {
      const store = new HostUploads(root, now), asked: string[] = [];
      await store.cleanup();
      await store.reconcilePins(async (_session, submission) => { asked.push(submission); return tasks.some(task => task.submissionId === submission); });
      return { store, asked: asked.sort() };
    },
  };
}

it("passes the new task's window grant and retains both archived and replacement uploads after an edit", async () => {
  const original = vi.fn(), edited = vi.fn();
  const f = await fixture(vi.fn().mockReturnValueOnce(original).mockReturnValueOnce(edited));
  const previous = await f.upload("previous");
  await f.submit("one", [previous]);
  expect(f.application.submitTask).toHaveBeenCalledWith("s", "one", expect.anything(), undefined, original);

  const replacement = await f.upload("replacement");
  await f.submit("two", [replacement], "run-1");
  expect(f.application.rewindAndSubmit).toHaveBeenCalledWith("s", expect.objectContaining({ runId: "run-1" }), "two", expect.anything(), undefined, edited);
  expect(await f.listed()).toEqual([]);
  const { store, asked } = await f.restart(() => Date.now() + 90_000_000);
  expect(asked).toEqual([]);
  for (const [id, text] of [[previous, "previous"], [replacement, "replacement"]] as const) {
    expect((await store.describe("s", id)).complete).toBe(true);
    expect(Buffer.from((await store.read("s", id, 0, 16)).data, "base64").toString()).toBe(text);
  }
});

it("settles a task's attachments once the task is accepted, and leaves a refused submission's to the next start", async () => {
  const f = await fixture();
  const accepted = await f.upload("accepted"), refused = await f.upload("refused");
  await f.submit("one", [accepted]);
  expect(await f.listed()).toEqual([refused]);
  f.refuse(new Error("ledger unavailable"));
  await expect(f.submit("two", [refused])).rejects.toThrow("ledger unavailable");
  expect(await f.listed()).toEqual([refused]);

  const { store, asked } = await f.restart();
  expect(asked).toEqual(["two"]);
  expect((await store.describe("s", accepted)).complete).toBe(true);
  await expect(store.describe("s", refused)).rejects.toThrow("not found");
});

it("accepts the task when its attachments cannot be settled, and looks at them at the next start instead", async () => {
  const f = await fixture();
  const id = await f.upload("attached");
  vi.spyOn(f.uploads, "confirm").mockRejectedValueOnce(new Error("disk full"));
  await expect(f.submit("one", [id])).resolves.toEqual({ task: { taskId: "task-1" } });
  expect((await f.restart()).asked).toEqual(["one"]);
});

it("keeps the attachments of the Turns an edit removes, and does not look at them at the next start", async () => {
  const f = await fixture();
  const names = ["one", "two", "three"], ids: string[] = [];
  for (const name of names) { ids.push(await f.upload(name)); await f.submit(name, [ids.at(-1)!]); }
  // The edit carries no attachment of its own. The second and third task leave the ledger with their Turns.
  await f.submit("edited", [], "run-2");
  expect(await f.listed()).toEqual([]);

  // The journal the edit archived still refers to them, so they stay however old they get.
  const { store, asked } = await f.restart(() => Date.now() + 90_000_000);
  expect(asked).toEqual([]);
  for (const [index, name] of names.entries()) expect(Buffer.from((await store.read("s", ids[index]!, 0, 16)).data, "base64").toString()).toBe(name);
});

it("leaves the attachments alone when the edit is refused, and drops only the pin of the refused submission", async () => {
  const f = await fixture();
  const ids: string[] = [];
  for (const name of ["one", "two"]) { ids.push(await f.upload(name)); await f.submit(name, [ids.at(-1)!]); }
  f.refuse(Object.assign(new Error("SESSION_BUSY"), { code: "SESSION_BUSY" }));
  const added = await f.upload("new");
  await expect(f.submit("edited", [added], "run-2")).rejects.toMatchObject({ kind: "CONFLICT", message: "SESSION_BUSY" });

  const first = await f.restart();
  // `edited` never reached the ledger.
  expect(first.asked).toEqual(["edited"]);
  for (const id of ids) expect((await first.store.describe("s", id)).complete).toBe(true);
  await expect(first.store.describe("s", added)).rejects.toThrow("not found");
  expect((await f.restart()).asked).toEqual([]);
});
