import { it, expect, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createConnections } from "../plugin.js";
import { Forwarding } from "../forward.js";
import { manifest } from "../manifest.js";
import type { HostEvent } from "@actspace/shared/host-protocol";
import type { Caller } from "@actspace/host-methods";

function caller(connectionId: string) {
  const after: (() => void)[] = [],
    close: (() => void)[] = [];
  const context: Caller = {
    connectionId,
    deviceId: connectionId,
    afterReply: (f) => after.push(f),
    onClose: (f) => close.push(f),
  };
  return {
    context,
    reply: () =>
      after.splice(0).forEach((f) => {
        f();
      }),
    close: () =>
      close.splice(0).forEach((f) => {
        f();
      }),
  };
}
function setup() {
  let generation = 1,
    id = 0;
  let event!: (host: string, e: HostEvent) => void, changed!: () => void;
  const off = vi.fn(),
    publish = vi.fn();
  const start = (n: number) => ({
    subscriptionId: String(n),
    generation: 1,
    epoch: "remote",
    sourceHostId: "server",
    sourceEpoch: "remote",
    cursor: 3,
  });
  const call = vi.fn(async (_host: string, m: string) =>
    m === "sessions.observe"
      ? { ...start(++id), snapshot: { output: { runId: "r", revision: 2 } } }
      : m === "sessions.output"
        ? { next: 2 }
        : null,
  );
  const forwarding = new Forwarding(
    {
      call,
      generation: () => generation,
      subscribeEvents: (f) => {
        event = f;
        return off;
      },
      subscribe: (f) => {
        changed = f;
        return off;
      },
    },
    { add: vi.fn(), publish },
    "entry",
  );
  return {
    forwarding,
    call,
    publish,
    off,
    emit: (id: number, cursor = 5) => event("server", { ...start(id), cursor, value: { kind: "session-changed" } }),
    reconnect: () => {
      generation++;
      changed();
    },
  };
}
const observe = { hostId: "server", method: "sessions.observe", params: { sessionId: "s" } };
const output = {
  hostId: "server",
  method: "sessions.output",
  params: { sessionId: "s", runId: "r", afterRevision: 0 },
};
it("keeps two views separate through baseline, stale events, cancellation and reconnect", async () => {
  const f = setup(),
    a = caller("desktop"),
    b = caller("phone");
  const one = await f.forwarding.call(observe, a.context),
    two = await f.forwarding.call(observe, b.context);
  expect(one).toMatchObject({
    generation: 1,
    epoch: "entry",
    sourceEpoch: "remote",
    sourceHostId: "server",
    cursor: 3,
  });
  expect(two).toMatchObject({ generation: 2 });
  a.reply();
  b.reply();
  f.emit(1);
  f.emit(2);
  expect(f.publish).not.toHaveBeenCalled();
  await f.forwarding.call(output, a.context);
  expect(f.publish).not.toHaveBeenCalled();
  a.reply();
  expect(f.publish).toHaveBeenCalledTimes(1);
  expect(f.publish).toHaveBeenLastCalledWith(
    expect.objectContaining({
      kind: "hostEvent",
      payload: {
        hostId: "server",
        event: expect.objectContaining({ epoch: "entry", sourceEpoch: "remote", cursor: 5, generation: 1 }),
      },
    }),
    "desktop",
  );
  const cancel = {
    hostId: "server",
    method: "sessions.unobserve",
    params: { subscriptionId: one.subscriptionId, generation: one.generation },
  };
  await expect(f.forwarding.call(cancel, b.context)).rejects.toMatchObject({ kind: "FORBIDDEN" });
  await expect(
    f.forwarding.call({ ...cancel, params: { ...cancel.params, generation: 2 } }, a.context),
  ).rejects.toMatchObject({ kind: "FORBIDDEN" });
  await f.forwarding.call(cancel, a.context);
  expect(f.call).toHaveBeenLastCalledWith("server", "sessions.unobserve", { subscriptionId: "1" });
  f.emit(1, 6);
  f.emit(2, 4);
  await f.forwarding.call(output, b.context);
  b.reply();
  expect(f.publish).toHaveBeenCalledTimes(2);
  expect(f.publish.mock.lastCall?.[1]).toBe("phone");
  f.reconnect();
  f.emit(2, 8);
  expect(f.publish).toHaveBeenCalledTimes(3);
  expect(f.publish.mock.lastCall?.[0].payload.event.value).toEqual({ kind: "resync-required", reason: "reconnected" });
  await f.forwarding.dispose();
  expect(f.off).toHaveBeenCalledTimes(2);
});
it("closes upstream on disconnect and never forwards a second hop or local paths", async () => {
  const f = setup(),
    c = caller("c");
  for (const method of ["hosts.call", "auth.local", "artifacts.resolvePath", "host.restart"])
    await expect(f.forwarding.call({ ...observe, method }, c.context)).rejects.toThrow();
  expect(f.call).not.toHaveBeenCalled();
  await f.forwarding.call(observe, c.context);
  c.close();
  expect(f.call).toHaveBeenLastCalledWith("server", "sessions.unobserve", { subscriptionId: "1" });
  await f.forwarding.dispose();
});
it("registers ten connection methods and withdraws all on disposal without contacting any host", async () => {
  const root = await mkdtemp(join(tmpdir(), "connections-"));
  const deleteMethod = vi.fn(),
    add = vi.fn(() => deleteMethod);
  const service = createConnections(
    { add, publish: vi.fn() },
    {
      root,
      epoch: "entry",
      settings: {
        port: () => ({ get: vi.fn(), set: vi.fn(), delete: vi.fn() }),
        read: vi.fn(),
        revision: "0",
        commit: vi.fn(),
        current: { models: { connections: {} } },
      },
    },
  );
  try {
    await service.open();
    expect(manifest.behaviors[0].entryId).toBe("connections");
    expect(service.remote.list()).toEqual([]);
    expect(add).toHaveBeenCalledTimes(10);
  } finally {
    await service.dispose();
    await rm(root, { recursive: true, force: true });
  }
  expect(deleteMethod).toHaveBeenCalledTimes(10);
});

it("sends a model change with the target revision and reports only to its local caller", async () => {
  const { install } = await import("@actspace/host-methods");
  const root = await mkdtemp(join(tmpdir(), "target-model-"));
  const methods = new Map(),
    publish = vi.fn();
  const registry = {
    hostId: "entry",
    publish,
    add: (key: string, _version: number, run: unknown) => {
      methods.set(key, run);
      return () => {
        methods.delete(key);
      };
    },
  };
  const service = createConnections(registry, {
    root,
    epoch: "entry",
    settings: {
      port: () => ({ get: vi.fn(), set: vi.fn(), delete: vi.fn() }),
      read: vi.fn(),
      revision: "local",
      commit: vi.fn(),
      current: { models: { connections: {} } },
    },
  });
  const local = vi.fn();
  const dispose = install(registry, (on) =>
    on("modelConnections.applyRemote", { requestId: "s", hostId: "s", source: (v) => v === null }, local),
  );
  try {
    const apply = methods.get("modelConnections.applyRemote");
    const input = { requestId: "r", hostId: "server", source: null, expectedRevision: "target-5" };
    const c = caller("local-desktop").context;
    const send = vi
      .spyOn(service.remote, "call")
      .mockResolvedValue({ requestId: "r", stage: "write", state: "completed", elapsedMs: [2] });
    await expect(apply(input, caller("unrelated").context)).rejects.toMatchObject({ kind: "FORBIDDEN" });
    expect(send).not.toHaveBeenCalled();
    await expect(apply(input, c)).resolves.toMatchObject({ state: "completed" });
    expect(send).toHaveBeenCalledWith("server", "modelConnections.applyRemote", input);
    expect(local).not.toHaveBeenCalled();
    expect(publish.mock.calls.map(([e, id]) => [id, e.payload.state])).toEqual([
      ["local-desktop", "running"],
      ["local-desktop", "completed"],
    ]);
    const { HostError } = await import("@actspace/shared/host-protocol");
    send.mockRejectedValueOnce(new HostError("CONFLICT", "stale"));
    await expect(apply(input, c)).rejects.toMatchObject({ kind: "CONFLICT" });
    expect(send).toHaveBeenCalledTimes(2);
    await apply({ ...input, hostId: "entry" }, c);
    expect(local).toHaveBeenCalledOnce();
  } finally {
    dispose();
    await service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it("keeps private transfers separate on one upstream and aborts work on disconnect", async () => {
  const f = setup(),
    a = caller("a"),
    b = caller("b");
  const call = (method: string, params: object, c = a) =>
    f.forwarding.call({ hostId: "server", method, params }, c.context);
  f.call.mockResolvedValueOnce({ writeId: "w", offset: 0 });
  await call("workspaces.beginMarkdownWrite", { workspaceRoot: "/test", relativePath: "a.md" });
  await expect(call("workspaces.writeMarkdownChunk", { writeId: "w" }, b)).rejects.toMatchObject({ kind: "FORBIDDEN" });
  await expect(call("workspaces.writeMarkdownFile", { writeId: "w" }, b)).rejects.toMatchObject({ kind: "FORBIDDEN" });
  f.call.mockResolvedValueOnce({ enabled: true, speechStatus: "idle", queuedSegments: 0 });
  await call("englishLearning.setTarget", { enabled: true, sessionId: "s" });
  await expect(call("englishLearning.readSpeech", { clipId: "clip" }, b)).rejects.toMatchObject({ kind: "CONFLICT" });
  a.close();
  expect(f.call).toHaveBeenCalledWith("server", "workspaces.abortMarkdownWrite", { writeId: "w" });
  expect(f.call).toHaveBeenCalledWith("server", "englishLearning.setTarget", { enabled: false, sessionId: null });
  await expect(call("englishLearning.finishSpeech", { clipId: "clip" }, b)).rejects.toMatchObject({
    kind: "FORBIDDEN",
  });
  await f.forwarding.dispose();
});

it("keeps upload progress and playback notifications on the originating connection", async () => {
  const { ForwardOwnership } = await import("../forward-ownership.js");
  const owner = { owner: "a", host: "h", link: 1 };
  let finish!: () => void;
  const ack = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const shared = new ForwardOwnership({
    generation: () => 1,
    subscribe: vi.fn(),
    subscribeEvents: vi.fn(),
    call: async (_, method) => (method === "tasks.submit" ? ack : { enabled: true }),
  });
  const payload = { sessionId: "s", submissionId: "submit", total: 12, bytes: 12, state: "submitting" as const };
  const event = { kind: "hostUploadProgress" as const, payload };
  const pending = shared.call(owner, "tasks.submit", { ...payload, uploadIds: ["id"] }, () => true);
  expect(shared.accepts("h", "a", event)).toBe(true);
  expect(shared.accepts("h", "b", event)).toBe(false);
  finish();
  await pending;
  expect(shared.accepts("h", "a", event)).toBe(false);
  await shared.call(owner, "englishLearning.previewSpeech", {}, () => true);
  const ready = {
    kind: "speechReady" as const,
    payload: { clipId: "clip", mediaType: "audio/mpeg" as const, sha256: "digest", size: 10, expiresAt: 42 },
  };
  expect(shared.accepts("h", "a", ready)).toBe(true);
  expect(shared.accepts("h", "b", ready)).toBe(false);
  shared.cleanup(() => true);
  expect(shared.accepts("h", "a", ready)).toBe(false);
});

it("releases a shared roster, Space list or detail listener only when its last owner leaves", async () => {
  const { ForwardOwnership } = await import("../forward-ownership.js");
  const call = vi.fn(async () => ({ ok: true, value: [] }));
  const watches = new ForwardOwnership({ generation: () => 1, subscribe: vi.fn(), subscribeEvents: vi.fn(), call });
  const a = { host: "h", link: 1, owner: "a" },
    b = { ...a, owner: "b" };
  const active = () => true;
  for (const method of ["agents.watch", "spaces.watchList", "spaces.observe"] as const) {
    const detail = method === "spaces.observe";
    const start = detail ? { spaceId: "s" } : { enabled: true };
    const stop = detail ? "spaces.unobserve" : method;
    const params = detail ? { spaceId: "s" } : { enabled: false };
    const event = detail
      ? ({ kind: "spaceChanged", payload: { type: "resync", spaceId: "s" } } as const)
      : method === "agents.watch"
        ? ({ kind: "agentsChanged", payload: { type: "resync" } } as const)
        : ({ kind: "spacesChanged", payload: { type: "resync" } } as const);
    call.mockClear();
    await watches.call(a, method, start, active);
    expect(watches.accepts("h", "a", event)).toBe(true);
    expect(watches.accepts("h", "b", event)).toBe(false);
    await watches.call(b, method, start, active);
    expect(call).toHaveBeenCalledTimes(2);
    await watches.call(a, stop, params, active);
    expect(call).toHaveBeenCalledTimes(2);
    expect(watches.accepts("h", "a", event)).toBe(false);
    expect(watches.accepts("h", "b", event)).toBe(true);
    expect(watches.accepts("h", "b", { kind: "spaceChanged", payload: { type: "resync", spaceId: "other" } })).toBe(
      false,
    );
    watches.cleanup((lease) => lease.owner === "b");
    expect(call).toHaveBeenLastCalledWith("h", stop, params);
    expect(call).toHaveBeenCalledTimes(3);
    expect(watches.accepts("h", "b", event)).toBe(false);
  }
  await expect(watches.call(a, "agents.watch", { enabled: false, extra: true }, active)).rejects.toThrow(
    "Invalid watch",
  );
});
