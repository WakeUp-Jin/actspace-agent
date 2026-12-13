import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { foldSubagentTree } from "@actspace/shared/runtime-v2";
import { RemotePanels } from "../remote-hosts/panels";
import { RemoteSessionCache } from "../remote-hosts/session-cache";
import { DesktopRpc } from "../service";

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "history-cache-")); });
afterEach(async () => { if (root) await rm(root, { recursive: true, force: true }); });

const host = "peer", sessionId = "s", input = { sessionId };
const page = (throughJournalSeq, historyGeneration = 0) => ({
  sessionId, snapshot: { sessionId, historyGeneration, throughJournalSeq, metadata: { title: "version " + throughJournalSeq } },
  window: { events: [{ seq: throughJournalSeq }] },
});
function offline(rpc: DesktopRpc) {
  return new RemoteSessionCache(rpc, root).read("sessions.page", input, host, { hostId: host, state: "offline" });
}

it.each([undefined, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])("rejects an invalid history generation %s", async generation => {
  const invalid = page(99);
  invalid.snapshot.historyGeneration = generation;
  const rpc = new DesktopRpc({ call: vi.fn().mockResolvedValue(invalid) });
  const cache = new RemoteSessionCache(rpc, root);
  await cache.snapshot(host, sessionId, page(20));
  await expect(cache.read("sessions.page", input, host)).rejects.toThrow("历史已变更");
  await expect(cache.snapshot(host, sessionId, invalid)).resolves.toBe(false);
  await expect(offline(rpc)).resolves.toEqual(page(20));
});

it.each(["read", "snapshot"])("keeps an edited history from a %s across restart despite late pre-edit replies", async source => {
  const original = page(44), edited = page(32, 1);
  original.snapshot.updatedAt = "2026-12-12T14:17:26.270Z";
  edited.snapshot.updatedAt = "2026-12-12T14:17:26.889Z";
  edited.window.events.unshift({ seq: 19, type: "session/rewound", time: "2026-12-12T14:17:26.675Z" });
  const held = Promise.withResolvers();
  const rpc = new DesktopRpc({ call: vi.fn().mockResolvedValueOnce(original)
    .mockReturnValueOnce(held.promise).mockResolvedValueOnce(edited) });
  const cache = new RemoteSessionCache(rpc, root);
  const read = () => cache.read("sessions.page", input, host);
  await read();
  const late = read(), generation = cache.generation(host);
  if (source === "read") await read();
  else await cache.snapshot(host, sessionId, edited, cache.generation(host));
  await expect(offline(rpc)).resolves.toEqual(edited);
  held.resolve(original);
  await expect(late).rejects.toThrow("历史已变更");
  await cache.snapshot(host, sessionId, original, generation);
  await expect(offline(rpc)).resolves.toEqual(edited);
});

it("accepts a newer generation even after clock rollback with no rewind marker in the page", async () => {
  const rpc = new DesktopRpc({ call: vi.fn() });
  const cache = new RemoteSessionCache(rpc, root);
  const original = page(240), revised = page(150, 2);
  original.snapshot.updatedAt = "2026-12-12T14:17:26.270Z";
  revised.snapshot.updatedAt = "2026-12-12T14:17:25.889Z";
  for (const value of [original, revised, original]) await cache.snapshot(host, sessionId, value);
  await expect(offline(rpc)).resolves.toEqual(revised);
});

it("distinguishes a rewind from appends in the same millisecond", async () => {
  const rpc = new DesktopRpc({ call: vi.fn() });
  const cache = new RemoteSessionCache(rpc, root);
  const original = page(44), edited = page(32, 1), advanced = page(33, 1);
  const time = "2026-12-12T14:17:26.675Z";
  for (const p of [original, edited, advanced]) p.snapshot.updatedAt = time;
  for (const p of [edited, advanced]) p.window.events.unshift({ seq: 19, type: "session/rewound", time });
  for (const value of [original, edited, original, advanced, edited]) await cache.snapshot(host, sessionId, value);
  await expect(offline(rpc)).resolves.toEqual(advanced);
});

it.each(["head", "earlier", "snapshot"])("invalidates every cursor on a new %s even with identical times and positions", async source => {
  const old = page(136, 1), fresh = page(136, 2);
  const earlier = { sessionId, beforeSeq: 45 }, offlinePeer = { hostId: host, state: "offline" };
  const gate = Promise.withResolvers();
  const call = vi.fn().mockResolvedValue(old);
  const rpc = new DesktopRpc({ call });
  const cache = new RemoteSessionCache(rpc, root);
  await cache.read("sessions.page", input, host);
  await cache.read("sessions.page", earlier, host);
  await cache.read("sessions.page", earlier, "other");
  call.mockReturnValueOnce(gate.promise).mockResolvedValue(fresh);
  const pending = cache.read("sessions.page", earlier, host);
  if (source === "snapshot") await cache.snapshot(host, sessionId, fresh);
  else await cache.read("sessions.page", source === "earlier" ? earlier : input, host);
  gate.resolve(old);
  await expect(pending).rejects.toThrow("历史已变更");
  const reopened = new RemoteSessionCache(rpc, root);
  await reopened.snapshot(host, sessionId, old);
  await expect(reopened.read("sessions.page", source === "earlier" ? input : earlier, host, offlinePeer)).rejects.toThrow();
  await expect(reopened.read("sessions.page", source === "earlier" ? earlier : input, host, offlinePeer)).resolves.toEqual(fresh);
  await expect(reopened.read("sessions.page", earlier, "other", { hostId: "other", state: "offline" })).resolves.toEqual(old);
  await reopened.read("sessions.page", earlier, host);
  await expect(reopened.read("sessions.page", earlier, host, offlinePeer)).resolves.toEqual(fresh);
});

it.each([0, 3])("keeps concurrent panel and preview reads on first learning generation %i", async first => {
  const gate = Promise.withResolvers();
  const head = page(1, first), preview = { sessionId, model: "first" };
  const rpc = new DesktopRpc({ call: async (method, params) => {
    if (method === "sessions.page") return head;
    await gate.promise;
    if (method === "sessions.getPreview") return preview;
    const { panel } = params;
    return panel === "background-tasks" ? { panel, sessionId, tasks: [] }
      : { panel, sessionId, tree: foldSubagentTree([]), runningCount: 0 };
  } });
  const rewrite = vi.fn(ref => panels.forgetSession(ref));
  const cache = new RemoteSessionCache(rpc, root, rewrite);
  const panels = new RemotePanels(rpc, Date.now, cache);
  const ref = { hostId: host, sessionId };
  const pending = Promise.all([panels.backgroundTasks(ref), panels.subagents(ref),
    cache.read("sessions.getPreview", input, host)]);
  if (first === 0) await expect(cache.read("sessions.page", input, host)).resolves.toEqual(head);
  await expect(cache.snapshot(host, sessionId, head)).resolves.toBe(true);
  if (first !== 0) await expect(cache.read("sessions.page", input, host)).resolves.toEqual(head);
  gate.resolve();
  await expect(pending).resolves.toEqual([[], [], preview]);
  expect(rewrite).not.toHaveBeenCalled();
  const cold = new RemoteSessionCache(rpc, root);
  await expect(cold.read("sessions.getPreview", input, host, { hostId: host, state: "offline" })).resolves.toEqual(preview);
  await cache.snapshot(host, sessionId, page(1, first + 1));
  expect(rewrite).toHaveBeenCalledExactlyOnceWith(ref);
});

it("keeps an already returned preview when the first snapshot arrives", async () => {
  const preview = { sessionId, model: "first" };
  const rpc = new DesktopRpc({ call: vi.fn().mockResolvedValue(preview) });
  const cache = new RemoteSessionCache(rpc, root);
  await cache.read("sessions.getPreview", input, host);
  await cache.snapshot(host, sessionId, page(10, 3));
  await expect(new RemoteSessionCache(rpc, root).read("sessions.getPreview", input, host, { hostId: host, state: "offline" })).resolves.toEqual(preview);
});

it("rejects an initially unversioned preview that spans a real rewrite", async () => {
  const gate = Promise.withResolvers();
  const rpc = new DesktopRpc({ call: vi.fn().mockReturnValueOnce(gate.promise) });
  const cache = new RemoteSessionCache(rpc, root);
  const pending = cache.read("sessions.getPreview", input, host);
  await cache.snapshot(host, sessionId, page(100, 3));
  await cache.snapshot(host, sessionId, page(50, 4));
  gate.resolve({ sessionId, model: "old" });
  await expect(pending).rejects.toThrow("历史已变更");
});

it("drops cached previews and late preview replies when the session changes generation", async () => {
  const gate = Promise.withResolvers();
  const call = vi.fn().mockResolvedValueOnce({ sessionId, model: "old" }).mockReturnValueOnce(gate.promise);
  const rpc = new DesktopRpc({ call });
  const cache = new RemoteSessionCache(rpc, root);
  await cache.snapshot(host, sessionId, page(100));
  await cache.read("sessions.getPreview", input, host);
  const pending = cache.read("sessions.getPreview", input, host);
  await cache.snapshot(host, sessionId, page(50, 1));
  gate.resolve({ sessionId, model: "old" });
  await expect(pending).rejects.toThrow("历史已变更");
  await expect(new RemoteSessionCache(rpc, root).read("sessions.getPreview", input, host, { hostId: host, state: "offline" })).rejects.toThrow();
});

it("keeps the highest revision within one history when an old page and initial snapshot arrive last", async () => {
  const pending = Promise.withResolvers();
  const call = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValueOnce(page(19));
  const rpc = new DesktopRpc({ call });
  const cache = new RemoteSessionCache(rpc, root);
  const old = cache.read("sessions.page", input, host);
  await cache.read("sessions.page", input, host);
  pending.resolve(page(1));
  await expect(old).resolves.toEqual(page(1));
  await expect(offline(rpc)).resolves.toEqual(page(19));
  const reopened = new RemoteSessionCache(rpc, root);
  await reopened.snapshot(host, sessionId, page(2));
  await expect(offline(rpc)).resolves.toEqual(page(19));
  await reopened.snapshot(host, sessionId, page(20));
  await expect(offline(rpc)).resolves.toEqual(page(20));
  expect(call).toHaveBeenCalledTimes(2);
});

it("rejects late snapshots after removal, including after adding the same host again", async () => {
  const rpc = new DesktopRpc({ call: vi.fn() });
  const cache = new RemoteSessionCache(rpc, root);
  const before = cache.generation(host);
  await cache.snapshot(host, sessionId, page(1), before);
  await cache.remove(host);
  await cache.snapshot(host, sessionId, page(9), before);
  expect(await readdir(join(root, "remote-session-cache"))).toEqual([]);
  await cache.snapshot(host, sessionId, page(2), cache.generation(host));
  await cache.snapshot(host, sessionId, page(10), before);
  await expect(offline(rpc)).resolves.toEqual(page(2));
});
