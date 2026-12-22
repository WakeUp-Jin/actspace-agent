import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { HostAdmin, requestHostAdmin } from "../admin.js";

// How the admin queue notices a request (perf-backlog S10): the directory reports the change, and a timer
// looks once a second for file systems that report nothing. `looks` counts listings of the queue directory.
const queue = vi.hoisted(() => ({ looks: 0, last: undefined as Promise<unknown> | undefined, watch: undefined as (() => unknown) | undefined }));
vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const readdir = (...args: Parameters<typeof actual.readdir>) => {
    const listing = actual.readdir(...args);
    if (String(args[0]).endsWith("host-admin")) { queue.looks += 1; queue.last = listing; }
    return listing;
  };
  return { ...actual, readdir };
});
vi.mock("node:fs", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, watch: (...args: Parameters<typeof actual.watch>) => queue.watch ? queue.watch() : actual.watch(...args) };
});

const roots: string[] = [];
const admins: HostAdmin[] = [];
afterEach(async () => {
  vi.useRealTimers();
  queue.watch = undefined;
  for (const admin of admins.splice(0)) await admin.close();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
async function opened(dispatch: ConstructorParameters<typeof HostAdmin>[1] = async request => request.command) {
  const root = await mkdtemp(join(tmpdir(), "host-admin-queue-")); roots.push(root);
  const admin = new HostAdmin(root, dispatch); admins.push(admin);
  await admin.open();
  queue.looks = 0;
  return { root, admin };
}
/** The queue's timer only moves when the test moves it. Everything else keeps real time. */
const holdTimer = () => vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
/** The latest look at an empty queue is over: after its listing, nothing but the event loop's turn is left. */
const lookOver = async () => { await queue.last; await new Promise(resolve => setImmediate(resolve)); };

it("looks at an idle queue when it starts and then once a second, and only lists the directory", async () => {
  const { admin } = await opened();
  const owned = vi.spyOn(admin, "assertOwned");
  holdTimer();
  admin.start();
  await lookOver();
  await vi.advanceTimersByTimeAsync(999);
  expect(queue.looks).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(queue.looks).toBe(2);
  await admin.stopPolling();
  // The lock is re-read before a request is handled, not to find out that there is none.
  expect(owned).not.toHaveBeenCalled();
});

it("answers a request that was waiting before the queue started", async () => {
  const { root, admin } = await opened();
  const answer = requestHostAdmin(root, "status");
  while (!(await readdir(join(root, "host-admin"))).some(name => name.endsWith(".request.json"))) await new Promise(resolve => setTimeout(resolve, 10));
  holdTimer();
  admin.start();
  expect(await answer).toBe("status");
});

it("answers a request when its file appears, without waiting for the timer", async () => {
  const { root, admin } = await opened();
  holdTimer();
  admin.start();
  expect(await requestHostAdmin(root, "status")).toBe("status");
});

it("answers nothing once its lock belongs to another holder", async () => {
  const { root, admin } = await opened();
  admin.start();
  expect(await requestHostAdmin(root, "status")).toBe("status");
  const directory = join(root, "host-admin"), lock = join(directory, ".writer-lock", "owner.json");
  await writeFile(lock, JSON.stringify({ ...JSON.parse(await readFile(lock, "utf8")), nonce: randomUUID() }));
  const nonce = randomUUID();
  await writeFile(join(directory, `${nonce}.request.json`), JSON.stringify({ nonce, command: "status", createdAt: Date.now() }), { mode: 0o600 });
  await new Promise(resolve => setTimeout(resolve, 300));
  expect(await readdir(directory)).not.toContain(`${nonce}.response.json`);
});

it("answers a request that arrives while another is being handled, without waiting for the timer", async () => {
  let second: Promise<unknown> | undefined;
  const { root, admin } = await opened(async request => {
    if (request.command === "status") {
      second = requestHostAdmin(root, "devices");
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return request.command;
  });
  holdTimer();
  admin.start();
  expect(await requestHostAdmin(root, "status")).toBe("status");
  expect(await second).toBe("devices");
});

it("is woken by request files only, and by nothing once it is stopped", async () => {
  const { root, admin } = await opened();
  holdTimer();
  admin.start();
  const appear = async (kind: "request" | "response") => {
    await writeFile(join(root, "host-admin", `${randomUUID()}.${kind}.json`), "{}");
    await new Promise(resolve => setTimeout(resolve, 100));
  };
  // The one look is the look at start. The Host's own answers change the directory too: a look for each
  // would repeat without pause while an answer cannot be written.
  await appear("response");
  expect(queue.looks).toBe(1);
  await admin.stopPolling();
  await appear("request");
  expect(queue.looks).toBe(1);
});

it.each([
  ["cannot be watched", () => { throw Object.assign(new Error("no watches left"), { code: "ENOSPC" }); }],
  ["stops being watched", () => {
    const watcher = Object.assign(new EventEmitter(), { close() {} });
    queueMicrotask(() => watcher.emit("error", Object.assign(new Error("directory handle lost"), { code: "EPERM" })));
    return watcher;
  }],
])("finds a request with the timer where the directory %s", async (_, watch) => {
  const { root, admin } = await opened();
  queue.watch = watch;
  admin.start();
  expect(await requestHostAdmin(root, "status")).toBe("status");
});
