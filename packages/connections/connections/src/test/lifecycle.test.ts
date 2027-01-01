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
  const supports = vi.fn((_host:string, _method:string) => true);
  const forwarding = new Forwarding(
    {
      call, supports,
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
    event, start, supports,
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
  expect(two.subscriptionId).toBe(one.subscriptionId);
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
  expect(f.publish.mock.lastCall?.[0].payload.event.cursor).toBe(5);
  expect(f.publish.mock.lastCall?.[0].payload.event.value).toEqual({ kind: "resync-required", reason: "reconnected" });
  await f.forwarding.dispose();
  expect(f.off).toHaveBeenCalledTimes(2);
});
it("closes upstream on disconnect and never forwards a second hop or local paths", async () => {
  const f = setup(),
    c = caller("c");
  for (const method of ["hosts.call", "auth.local", "artifacts.resolvePath", "host.restart"])
    await expect(f.forwarding.call({ ...observe, method }, c.context)).rejects.toThrow();
  await expect(f.forwarding.call(observe, {
    ...c.context, peer: { hostId: "other", pairingId: "peer", direction: "initiator" },
  })).rejects.toMatchObject({ kind: "FORBIDDEN" });
  expect(f.call).not.toHaveBeenCalled();
  await f.forwarding.call(observe, c.context);
  c.close();
  expect(f.call).toHaveBeenLastCalledWith("server", "sessions.unobserve", { subscriptionId: "1" });
  await f.forwarding.dispose();
});
it("registers the connection methods and forwarding route and withdraws all on disposal without contacting any host", async () => {
  const root = await mkdtemp(join(tmpdir(), "connections-"));
  const deleteMethod = vi.fn(),
    add = vi.fn(() => deleteMethod);
  const methods: import("@actspace/host-methods").Registry = { add, publish: vi.fn() };
  const create = () => createConnections(
    methods,
    {
      root,
      epoch: "entry",
      appVersion: "5.2.1",
      settings: {
        port: () => ({ readConfig: vi.fn(), writeConfig: vi.fn(), afterCommit: fn => fn(), get: vi.fn(), set: vi.fn(), delete: vi.fn() }),
        read: vi.fn(),
        revision: "0",
        commit: vi.fn(),
        current: { models: { connections: {} } },
      },
    },
  );
  const service = create();
  try {
    await service.open();
    expect(manifest.behaviors[0].entryId).toBe("connections");
    expect(service.remote.list()).toEqual([]);
    const route = methods.forward;
    expect(create).toThrow("Duplicate forwarding route");
    expect(methods.forward).toBe(route);
    expect(add).toHaveBeenCalledTimes(13);
    expect(methods.forward).toBeTypeOf("function");
  } finally {
    await service.dispose();
    await rm(root, { recursive: true, force: true });
  }
  expect(deleteMethod).toHaveBeenCalledTimes(13);
  expect(methods.forward).toBeUndefined();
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
    appVersion: "5.2.1",
    settings: {
      port: () => ({ readConfig: vi.fn(), writeConfig: vi.fn(), afterCommit: fn => fn(), get: vi.fn(), set: vi.fn(), delete: vi.fn() }),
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

it.each(["agents.watch", "spaces.watchList", "spaces.observe"] as const)(
  "orders a new %s owner behind the last owner's in-flight cleanup", async method => {
    const { ForwardOwnership } = await import("../forward-ownership.js");
    const stop = Promise.withResolvers<unknown>();
    const call = vi.fn(async (): Promise<unknown> => ({ ok: true, value: [] }));
    const watches = new ForwardOwnership({ generation: () => 1, subscribe: vi.fn(), subscribeEvents: vi.fn(), call });
    const start = (owner: string) => watches.call({ host: "h", link: 1, owner }, method,
      method === "spaces.observe" ? { spaceId: "s" } : { enabled: true }, () => true);
    await start("one");
    call.mockReturnValueOnce(stop.promise);
    watches.cleanup(lease => lease.owner === "one");
    const next = start("two");
    expect(call).toHaveBeenCalledTimes(2);
    stop.resolve({ ok: true });
    await next;
    expect(call).toHaveBeenCalledTimes(3);
    expect(call).toHaveBeenLastCalledWith("h", method, method === "spaces.observe" ? { spaceId: "s" } : { enabled: true });
  },
);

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

it("keeps five under-limit sources over 32 MiB together through reply and subsequent deltas", async () => {
  const f = setup(), views = ["a","b","c","d","e"].map(caller);
  const pending = views.map(({context}, i) => {
    f.call.mockResolvedValueOnce({...f.start(i+1),snapshot:{output:null}});
    return f.forwarding.call({...observe,params:{sessionId:context.connectionId}},context);
  });
  const message = "x".repeat(512*1024-1024);
  let cursor = 7;
  for (const [i, {context}] of views.entries()) {
    for (let frame=0; frame<(i===4 ? 1 : 16); frame++) {
      f.event("server",{...f.start(i+1),cursor:++cursor,value:{kind:"live",event:{
        kind:"assistant-delta",sessionId:context.connectionId,agentRunId:"r",turnId:"t",requestId:"q",messageId:"m",message,
      }}});
    }
  }
  await Promise.all(pending);
  expect(f.publish).not.toHaveBeenCalled();
  for (const view of views.reverse()) view.reply();
  f.emit(5,73);
  const events = f.publish.mock.calls.map(([e,owner])=>[owner,e.payload.event.value.kind,e.payload.event.cursor]);
  expect(events.filter(([owner])=>owner==="e")).toEqual([["e","live",72],["e","session-changed",73]]);
  expect(events.filter(([,kind])=>kind==="live")).toHaveLength(65);
  expect(f.call).toHaveBeenCalledTimes(5);
  await f.forwarding.dispose();
});

it("charges the source bytes at the 8 MiB boundary before and after receiving a snapshot", async () => {
  const f = setup(), a = caller("a"), b = caller("b");
  const first = f.forwarding.call(observe,a.context);
  const second = f.forwarding.call(observe,b.context);
  const send = (id:number, cursor:number, extra:number) => {
    const delta = {...f.start(id),cursor,value:{kind:"live",event:{
      kind:"assistant-delta",sessionId:"s",agentRunId:"r",turnId:"t",requestId:"q",messageId:"m",message:"",
    }}} satisfies HostEvent;
    delta.value.event.message = "x".repeat(512*1024 + extra - Buffer.byteLength(JSON.stringify(delta)));
    f.event("server",delta);
  };
  for (let cursor=4; cursor<19; cursor++) {
    send(1,cursor,0);
    send(2,cursor,0);
  }
  await Promise.all([first,second]);
  send(1,19,0);
  send(2,19,1);
  await f.forwarding.call(output,a.context);
  a.reply(); b.reply();
  const events = f.publish.mock.calls.map(([e,owner])=>[owner,e.payload.event.value.kind,e.payload.event.cursor]);
  expect(events).toEqual([...Array.from({length:16},(_,i)=>["a","live",4+i]),["b","resync-required",19]]);
  expect(f.call.mock.calls.filter(([,method])=>method==="sessions.unobserve"))
    .toEqual([["server","sessions.unobserve",{subscriptionId:"2"}]]);
  await f.forwarding.dispose();
});

it("limits admission before opening upstream while preserving a silent Host and every accepted session", async () => {
  const f = setup(), silent = caller("silent");
  const sessions = Array.from({length:257},(_,i)=>caller(`s${i}`));
  const pending = sessions.map(({context})=>f.forwarding.call({...observe,params:{sessionId:context.connectionId}},context));
  const admitted = f.call.mock.calls.length;
  f.call.mockResolvedValueOnce({...f.start(258),snapshot:{output:null}});
  const host = f.forwarding.call({hostId:"server",method:"host.observe",params:{}},silent.context);
  for (let i=1; i<=admitted; i++) f.emit(i,7+i);
  const outcomes = await Promise.allSettled(pending);
  await host;
  silent.reply();
  f.event("server",{...f.start(258),cursor:265,value:{kind:"hand-tools-changed",digest:"z"}});
  expect(f.publish.mock.calls.map(([e,owner])=>[owner,e.payload.event.value.kind,e.payload.event.cursor]))
    .toEqual([["silent","hand-tools-changed",265]]);
  expect(admitted).toBeGreaterThanOrEqual(5);
  expect(admitted).toBeLessThan(sessions.length);
  expect(outcomes.filter(r=>r.status==="fulfilled")).toHaveLength(admitted);
  for (const r of outcomes.slice(admitted)) expect(r).toMatchObject({status:"rejected",reason:{kind:"LIMIT_EXCEEDED"}});
  expect(f.call).toHaveBeenCalledTimes(admitted+1);
  const next = caller("next");
  await expect(f.forwarding.call(observe,next.context)).rejects.toMatchObject({kind:"LIMIT_EXCEEDED"});
  for (const {context,reply} of sessions.slice(0,admitted)) {
    reply();
    await f.forwarding.call({...output,params:{...output.params,sessionId:context.connectionId}},context);
    reply();
  }
  expect(f.publish.mock.calls.slice(1).map(([e,owner])=>[owner,e.payload.event.cursor]))
    .toEqual(sessions.slice(0,admitted).map(({context},i)=>[context.connectionId,8+i]));
  f.call.mockRejectedValueOnce(Error("offline"));
  await expect(f.forwarding.call(observe,next.context)).rejects.toThrow("offline");
  await f.forwarding.call(observe,next.context);
  await f.forwarding.dispose();
});

it.each([false,true])("isolates 4097 adjacent deltas while two snapshots open (ID reused: %s)", async reused => {
  const f = setup(), a = caller("a"), b = caller("b");
  const other = reused ? {...f.start(1),generation:2} : f.start(2);
  f.call.mockResolvedValueOnce({...f.start(1),snapshot:{output:null}})
    .mockResolvedValueOnce({...other,snapshot:{output:null}});
  const first = f.forwarding.call(observe,a.context);
  const second = f.forwarding.call(observe,b.context);
  for (let i=0;i<4097;i++) f.emit(1,4+i);
  const next = (cursor:number) => f.event("server",{...other,cursor,value:{kind:"session-changed"}});
  if (reused) next(4);
  const [,view] = await Promise.all([first,second]);
  expect(view).toMatchObject({snapshot:{output:null}});
  expect(f.publish).not.toHaveBeenCalled();
  a.reply(); b.reply(); next(5);
  expect(f.publish.mock.calls.map(([e,owner])=>[owner,e.payload.event.value.kind,e.payload.event.cursor]))
    .toEqual([["a","resync-required",4100],...(reused?[["b","session-changed",4]]:[]),["b","session-changed",5]]);
  expect(f.call).toHaveBeenLastCalledWith("server","sessions.unobserve",{subscriptionId:"1"});
  expect(f.call.mock.calls.filter(([,method])=>method==="sessions.unobserve")).toHaveLength(1);
  await f.forwarding.dispose();
});

for (const topic of ["host","sessions","spaces"] as const) {
  const open = {hostId:"server",method:topic+".observe",params:topic==="sessions"?{sessionId:"s"}:topic==="spaces"?{spaceId:"s"}:{}};
  const stop = topic+".unobserve";
  it("refuses "+topic+" before opening when the paired release is unavailable", async () => {
    const f=setup();
    f.supports.mockImplementation((_host,m)=>m!==stop);
    await expect(f.forwarding.call(open,caller("a").context)).rejects.toMatchObject({kind:"MISSING_CAPABILITY"});
    expect(f.call).not.toHaveBeenCalled();
    await f.forwarding.dispose();
  });
  it("retries synchronous "+stop+" failure after disconnect", async () => {
    vi.useFakeTimers();
    const f=setup(), a=caller("a");
    try {
      f.call.mockResolvedValueOnce(topic==="spaces"?{ok:true,value:{}}:{...f.start(1),snapshot:{output:null}});
      await f.forwarding.call(open,a.context); a.reply();
      f.call.mockImplementationOnce(()=>{throw Error("sync");});
      a.close();
      await vi.advanceTimersByTimeAsync(650);
      expect(f.call.mock.calls.filter(([,m])=>m===stop)).toHaveLength(2);
      f.emit(1);
      expect(f.publish).not.toHaveBeenCalled();
    } finally { await f.forwarding.dispose(); vi.useRealTimers(); }
  });
}

it("retries release without accepting further events for that route or losing the other view", async () => {
  const f = setup(), a = caller("a"), b = caller("b");
  const view = await f.forwarding.call(observe, a.context);
  await f.forwarding.call(observe, b.context);
  a.reply(); b.reply();
  const cancel = {hostId:"server",method:"sessions.unobserve",params:{subscriptionId:view.subscriptionId,generation:view.generation}};
  f.call.mockRejectedValueOnce(new Error("busy"));
  await expect(f.forwarding.call(cancel,a.context)).rejects.toThrow("busy");
  f.emit(1); f.emit(2);
  await f.forwarding.call(cancel,a.context);
  expect(f.call.mock.calls.filter(call => call[1] === "sessions.unobserve")).toHaveLength(2);
  await f.forwarding.call(output,b.context); b.reply();
  expect(f.publish.mock.calls.map(call => call[1])).toEqual(["b"]);
  await f.forwarding.dispose();
});

it("rejects late snapshots and discards old epochs even when upstream reuses both ID and generation", async () => {
  const f = setup(), a = caller("a");
  const pending = f.forwarding.call(observe, a.context);
  f.reconnect();
  await expect(pending).rejects.toMatchObject({ kind: "CONFLICT" });
  const current = { ...f.start(1), epoch: "renewed", sourceEpoch: "renewed" };
  f.call.mockResolvedValueOnce({ ...current, snapshot: { output: { runId: "r", revision: 0 } } });
  const next = f.forwarding.call(observe, a.context);
  f.emit(1, 100);
  f.event("server", { ...current, cursor: 4, value: { kind: "session-changed" } });
  await expect(next).resolves.toMatchObject({ epoch: "entry", sourceEpoch: "renewed" });
  a.reply();
  f.emit(1, 101);
  f.event("server", { ...current, cursor: 5, value: { kind: "session-changed" } });
  expect(f.publish.mock.calls.map(([topic]) => topic.payload.event.cursor)).toEqual([4, 5]);
  await f.forwarding.dispose();
});

it("buffers the first adjacent delta, ignores a late reused ID and preserves the last source cursor", async () => {
  const f = setup(), a = caller("a");
  const early = f.forwarding.call(observe, a.context);
  f.emit(1,4);
  await early;
  await f.forwarding.call(output,a.context);
  expect(f.publish).not.toHaveBeenCalled();
  a.reply();
  f.reconnect();
  expect(f.publish.mock.calls.map(call => call[0].payload.event.cursor)).toEqual([4,4]);
  f.call.mockResolvedValueOnce({...f.start(1),generation:2,snapshot:{output:{runId:"r",revision:0}}});
  const next = f.forwarding.call(observe,a.context);
  f.emit(1,10);
  f.event("server",{...f.start(1),generation:2,cursor:5,value:{kind:"session-changed"}});
  await next; a.reply();
  f.emit(1,11);
  expect(f.publish.mock.calls.map(call => call[0].payload.event.cursor)).toEqual([4,4,5]);
  await f.forwarding.dispose();
});

it("waits for the actual profile before rebuilding hand membership and watching subsequent changes", async () => {
  let active = false;
  let ready!: () => void, change!: (event:{ type:string; members: unknown[] }) => void;
  let listChange!: (event: unknown) => void;
  const first = {location:"server",serverMode:"hand",agentId:"imported",address:{hostId:"remote",agentId:"agt_main"},binding:{hostId:"remote",agentId:"agt_main",pairingId:"p",spaceId:"sp"}};
  const unwatch = vi.fn(), syncServerAgents = vi.fn();
  const space = {
    list: vi.fn(async () => [{id:"sp",state:"active"}]),
    get: async () => ({space:{state:"active"},members:[first]}),
    observeAll: (listener:typeof listChange) => { listChange = listener; return unwatch; },
    observe: (_id:string,listener:typeof change) => { change = listener; return unwatch; },
  };
  const root = await mkdtemp(join(tmpdir(),"peer-"));
  const service = createConnections({
    add: () => () => {}, publish(){},
    onProfileReady: fn => { ready = () => fn([]); return () => {}; },
  },{
    root,epoch:"e",appVersion:"2.7",
    services: () => active ? {space,roster:{syncServerAgents,observe:vi.fn(()=>()=>{})}} : {},
    settings:{port:()=>({readConfig: vi.fn(),writeConfig: vi.fn(),afterCommit: vi.fn(),get:vi.fn(),set:vi.fn(),delete:vi.fn()})},
  } as unknown as import("../plugin.js").ConnectionOptions);
  try {
    await service.open();
    expect(space.list).not.toHaveBeenCalled();
    active = true;
    ready(); ready();
    await vi.waitFor(() => expect(service.handSpaces.handSpacesOf("p")).toEqual(["sp"]));
    expect(service.handSpaces.handSpacesOf("other-pairing")).toEqual([]);
    expect(space.list).toHaveBeenCalledOnce();
    expect(syncServerAgents).not.toHaveBeenCalled(); // An offline link cannot supply a complete list.
    listChange({type:"updated",summary:{id:"sp",state:"active",awaitingDecision:1}});
    expect(service.handSpaces.handSpacesOf("p")).toEqual(["sp"]);
    change({type:"members-changed",members:[{...first,address:{...first.address,agentId:"agt_second"}}]});
    expect(service.handSpaces.handSpacesOf("p")).toEqual([]);
    change({type:"members-changed",members:[first]});
    expect(service.handSpaces.handSpacesOf("p")).toEqual(["sp"]);
    listChange({type:"removed",id:"sp"});
    expect(service.handSpaces.handSpacesOf("p")).toEqual([]);
    expect(space.list).toHaveBeenCalledOnce();
  } finally { await service.dispose(); await rm(root,{recursive:true,force:true}); }
  expect(unwatch).toHaveBeenCalledTimes(2);
});

it("retries a failed release even after downstream disconnect and leaves another client attached", async () => {
  vi.useFakeTimers();
  const f=setup(), a=caller("a"), b=caller("b");
  try {
    await f.forwarding.call(observe,a.context);
    await f.forwarding.call(observe,b.context);
    a.reply(); b.reply();
    f.call.mockRejectedValueOnce(Error("transient")); a.close();
    await vi.advanceTimersByTimeAsync(300);
    const cancelled = f.call.mock.calls.filter(call=>call[1]==="sessions.unobserve");
    expect(cancelled).toEqual(Array.from({length:2},()=>["server","sessions.unobserve",{subscriptionId:"1"}]));
    f.emit(2);
    await f.forwarding.call(output,b.context); b.reply();
    expect(f.publish.mock.calls.map(call=>call[1])).toEqual(["b"]);
    await vi.advanceTimersByTimeAsync(60000);
    expect(f.publish).toHaveBeenCalledOnce();
  } finally { await f.forwarding.dispose(); vi.useRealTimers(); }
});

it("maps output pause to one upstream generation and releases its baseline after reply", async () => {
  const f = setup(), a = caller("desktop"), b = caller("phone");
  const view = await f.forwarding.call(observe, a.context);
  await f.forwarding.call(observe, b.context);
  a.reply(); b.reply();
  f.emit(1); f.emit(2);
  const params = { subscriptionId: view.subscriptionId, generation: view.generation, sessionId: "s", runId: "r" };
  const pause = { hostId: "server", method: "sessions.pauseOutput", params };
  await expect(f.forwarding.call(pause, b.context)).rejects.toThrow();
  await expect(f.forwarding.call({ ...pause, params: { ...params, sessionId: "other" } }, a.context)).rejects.toThrow();
  await f.forwarding.call(pause, a.context);
  expect(f.call).toHaveBeenLastCalledWith("server", "sessions.pauseOutput", { ...params, subscriptionId: "1", generation: 1 });
  expect(f.publish).not.toHaveBeenCalled();
  a.reply();
  expect(f.publish).toHaveBeenCalledOnce();
  await f.forwarding.dispose();
});
