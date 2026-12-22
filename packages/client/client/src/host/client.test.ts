import { HOST_LIMITS, HOST_PROTOCOL } from "@actspace/shared/host-protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient, type HostSocket } from "./client.js";
import { notification } from "./notification.js";

it("accepts a library change only for a single Space", () => {
  const position = { epoch: "e", sourceEpoch: "e", sourceHostId: "h", subscriptionId: "global", generation: 1, cursor: 1 };
  const payload = { type: "change", spaceId: "sp", change: { type: "library-changed" } };
  expect(notification({ ...position, value: { kind: "spaceChanged", payload } }, "e")).toBe(true);
  expect(notification({ ...position, value: { kind: "spacesChanged", payload } }, "e")).toBe(false);
});

const initial = { observation: { snapshot: { historyGeneration: 0 } } };
class Socket implements HostSocket {
  readyState = 1; sent: string[] = []; listeners = new Map<string, Set<(event: { data?: unknown }) => void>>();
  send(value: string) { this.sent.push(value); }
  close() { this.readyState = 3; this.emit("close", {}); }
  addEventListener(type: string, listener: (event: { data?: unknown }) => void) { const listeners = this.listeners.get(type) ?? new Set(); listeners.add(listener); this.listeners.set(type, listeners); }
  removeEventListener(type: string, listener: (event: { data?: unknown }) => void) { this.listeners.get(type)?.delete(listener); }
  emit(type: string, event: { data?: unknown }) { this.listeners.get(type)?.forEach(listener => { listener(event); }); }
  reply(result: unknown) { this.emit("message", { data: JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(this.sent.at(-1)!).id, result }) }); }
}
describe("Host request deadlines", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it.each([
    ["computerUse.select", 42_700],
    ["computerUse.select", 2_000 + 29_000 + 119_500],
    ["computerUse.resume", 2_000 + 29_000],
  ] as const)("accepts %s after %i ms of admission, inspection and any picker delay without retrying", async (method, elapsedMs) => {
    const socket = new Socket(), client = new HostClient(socket);
    const pending = client.call(method, { sessionId: "s" }, undefined, undefined);
    vi.advanceTimersByTime(elapsedMs);
    const state = { status: "waiting", title: "A" };
    socket.reply(state);
    await expect(pending).resolves.toEqual(state);
    expect(socket.sent).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ["computerUse.select", 165_000],
    ["computerUse.resume", 45_000],
    ["computerUse.pause", 30_000],
    ["computerUse.stop", 30_000],
    ["computerUse.getState", 30_000],
    ["tasks.submit", 30_000],
  ] as const)("times out %s after %i ms without retrying", async (method, timeoutMs) => {
    const socket = new Socket(), client = new HostClient(socket);
    const start = Date.now();
    const pending = client.call(method, { sessionId: "s" });
    vi.advanceTimersToNextTimer();
    await expect(pending).rejects.toThrow("Host request timed out");
    expect(Date.now() - start).toBe(timeoutMs);
    expect(socket.sent).toHaveLength(1);
  });

  it.each(["computerUse.select", "computerUse.resume"] as const)("leaves routed %s on the ordinary deadline", async method => {
    const socket = new Socket(), client = new HostClient(socket);
    const pending = client.call(method, { sessionId: "s" }, undefined, { targetHostId: "other" });
    const start = Date.now();
    vi.advanceTimersToNextTimer();
    await expect(pending).rejects.toThrow("Host request timed out");
    expect(Date.now() - start).toBe(30_000);
    expect(socket.sent).toHaveLength(1);
  });

  it("sends stop immediately during selection and releases the pending picker on disconnect", async () => {
    const socket = new Socket(), client = new HostClient(socket);
    const selection = client.call("computerUse.select", { sessionId: "s" });
    const stop = client.call("computerUse.stop", { sessionId: "s" });
    expect(socket.sent.map(frame => JSON.parse(frame).method)).toEqual(["computerUse.select", "computerUse.stop"]);
    socket.reply({ status: "idle", reason: "cancelled" });
    await expect(stop).resolves.toMatchObject({ status: "idle" });
    socket.close();
    await expect(selection).rejects.toThrow("connection lost");
    expect(vi.getTimerCount()).toBe(0);
  });
});

it("refuses a changed Host identity before transmitting credentials", async () => {
  const socket = new Socket(), client = new HostClient(socket);
  const authentication = client.authenticate({ expectedHostId: "known", token: "secret" });
  socket.reply({ protocol: HOST_PROTOCOL, programVersion: "2", state: "ready", limits: HOST_LIMITS, capabilities: { "auth.resume": 1, "sessions.observe": 1, "sessions.page": 1, "payloads.read": 1 }, hostId: "other", epoch: "e" });
  await expect(authentication).rejects.toThrow("identity changed");
  expect(socket.sent.join("")).not.toContain("secret");
});
it("retains validated attachment indices but ignores malformed rejection details", async () => {
  const socket = new Socket(), client = new HostClient(socket);
  const valid = { code: "invalid_utf8", index: 1 };
  const total = { code: "total_text_too_large", counts: [160000, 120000] };
  for (const attachment of [valid, total, { ...valid, index: -1 }, { ...total, counts: ["x"] }, { ...valid, code: "unknown" }]) {
    const pending = client.call("tasks.submit", { sessionId: "s", submissionId: "one", content: "hello" });
    const { id } = JSON.parse(socket.sent.at(-1)!);
    const error = { code: -32000, message: "invalid attachment", data: { kind: "FORBIDDEN", attachment } };
    socket.emit("message", { data: JSON.stringify({ jsonrpc: "2.0", id, error }) });
    await expect(pending).rejects.toMatchObject({ kind: "FORBIDDEN", attachment: attachment === valid || attachment === total ? attachment : undefined });
  }
  socket.close();
});

it("rejects unacknowledged mutations on disconnect without resubmission", async () => {
  const socket = new Socket(), client = new HostClient(socket);
  const pending = client.call("tasks.submit", { sessionId: "session", submissionId: "one", content: "hello" });
  socket.close(); await expect(pending).rejects.toThrow("acknowledgement may be unknown");
  await expect(client.call("tasks.submit", {})).rejects.toThrow("connection lost"); expect(socket.sent).toHaveLength(1);
});
it("keeps a local observation scope across adjacent events without tagging the wire or the next generation", async () => {
  const socket = new Socket(), client = new HostClient(socket), scope = Symbol("forward");
  const auth = client.authenticate({token:"test"});
  socket.reply({protocol:HOST_PROTOCOL,programVersion:"2",state:"ready",limits:HOST_LIMITS,
    capabilities:{"auth.resume":1,"sessions.observe":1},hostId:"h",epoch:"e"});
  await Promise.resolve(); socket.reply({hostId:"h",deviceId:"d"}); await auth;
  const scopes: (symbol | undefined)[] = [];
  client.subscribe((_event, tag)=>scopes.push(tag));
  for (const generation of [1,2]) {
    const position = {epoch:"e",sourceHostId:"h",sourceEpoch:"e",generation,subscriptionId:"s",cursor:0};
    const result = client.call("sessions.observe",{sessionId:"s"},generation===1 ? scope : undefined);
    const request = JSON.parse(socket.sent.at(-1)!);
    expect(request).toEqual({jsonrpc:"2.0",id:request.id,method:"sessions.observe",params:{sessionId:"s"}});
    socket.reply({...position,snapshot:initial});
    for (const cursor of [1,2]) socket.emit("message",{data:JSON.stringify({jsonrpc:"2.0",method:"host.event",
      params:{...position,cursor,value:{kind:"session-changed"}}})});
    await result;
    await new Promise(resolve=>setTimeout(resolve,0));
  }
  expect(scopes).toEqual([scope,scope,undefined,undefined]);
  client.close();
});

it("reassembles paged replies while delivering notifications in wire order", async () => {
  class PagedSocket extends Socket {
    payloads = new Map<string, string>();
    override send(value: string) {
      super.send(value); const request = JSON.parse(value);
      if (request.method === "payloads.read") {
        const json = this.payloads.get(request.params.payloadId)!;
        queueMicrotask(() => this.emit("message", { data: JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { id: request.params.payloadId, part: request.params.part, parts: Math.ceil(json.length / 32768), text: json.slice(request.params.part * 32768, (request.params.part + 1) * 32768) } }) }));
      }
    }
    payload(id: string, value: unknown) {
      const json = JSON.stringify(value); this.payloads.set(id, json);
      this.emit("message", { data: JSON.stringify({ jsonrpc: "2.0", method: "host.payload", params: { id, parts: Math.ceil(json.length / 32768), characters: json.length } }) });
    }
  }
  const socket = new PagedSocket(), client = new HostClient(socket);
  const auth = client.authenticate({ token: "test" });
  socket.reply({ protocol: HOST_PROTOCOL, programVersion: "2", state: "ready", limits: HOST_LIMITS, capabilities: { "auth.resume": 1, "sessions.observe": 1, "sessions.page": 1, "payloads.read": 1 }, hostId: "h", epoch: "e" });
  await Promise.resolve(); socket.reply({ hostId: "h", deviceId: "d" }); await auth;
  const received: number[] = []; client.subscribe(event => received.push(event.cursor));
  const observe = client.call("sessions.observe", { sessionId: "s" });
  socket.reply({ epoch: "e", sourceHostId: "h", sourceEpoch: "e", generation: 1, subscriptionId: "s", cursor: 0, snapshot: initial }); await observe;
  const invalid = client.call("sessions.page", { sessionId: "s" });
  socket.reply({ snapshot: {} });
  await expect(invalid).rejects.toMatchObject({ kind: "INCOMPATIBLE_PROTOCOL" });
  const pending = client.call("sessions.page", { sessionId: "s" });
  const requestId = JSON.parse(socket.sent.at(-1)!).id;
  const text = "中文🙂".repeat(200000);
  socket.payload("reply", { jsonrpc: "2.0", id: requestId, result: { text, snapshot: { historyGeneration: 1 } } });
  socket.payload("event", { jsonrpc: "2.0", method: "host.event", params: { epoch: "e", sourceHostId: "h", sourceEpoch: "e", generation: 1, subscriptionId: "s", cursor: 1, value: { kind: "live", event: { sessionId: "s", agentRunId: "r", turnId: "t", kind: "run-state", message: text } } } });
  socket.emit("message", { data: JSON.stringify({ jsonrpc: "2.0", method: "host.event", params: { epoch: "e", sourceHostId: "h", sourceEpoch: "e", generation: 1, subscriptionId: "s", cursor: 2, value: { kind: "session-changed" } } }) });
  expect(await pending).toEqual({ text, snapshot: { historyGeneration: 1 } });
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(received).toEqual([1, 2]); client.close();
});

it("authenticates locally, checks both subscription generations and discards retired notifications", async () => {
  const socket = new Socket(), client = new HostClient(socket, 30000, "test-client-42");
  const auth = client.authenticate({ localToken: "local" });
  expect(JSON.parse(socket.sent[0]!).params.programVersion).toBe("test-client-42");
  socket.reply({ protocol: HOST_PROTOCOL, programVersion: "2", state: "ready", limits: HOST_LIMITS,
    capabilities: { "auth.local": 1, "host.observe": 1, "host.unobserve": 1, "tasks.submit": 2 }, hostId: "h", epoch: "e" });
  await Promise.resolve();
  expect(JSON.parse(socket.sent[1]!)).toMatchObject({ method: "auth.local", params: { token: "local" } });
  socket.reply({ hostId: "h", deviceId: "local" }); await auth;
  await expect(client.call("tasks.submit")).rejects.toMatchObject({ kind: "MISSING_CAPABILITY" });
  const outer = { epoch: "e", sourceEpoch: "e", sourceHostId: "h", subscriptionId: "outer", generation: 1, cursor: 0 };
  const inner = { epoch: "e", sourceEpoch: "upstream", sourceHostId: "remote", subscriptionId: "inner", generation: 2, cursor: 4 };
  const observe = client.call("host.observe"); socket.reply({ ...outer, snapshot: {} }); await observe;
  const target = { targetHostId: "remote" };
  const forward = client.call("sessions.observe", { sessionId: "s" }, undefined, target);
  expect(JSON.parse(socket.sent.at(-1)!)).toMatchObject({ method: "sessions.observe", params: { sessionId: "s" }, ...target });
  socket.reply({ ...inner, generation: 3, snapshot: { observation: { snapshot: { historyGeneration: -1 } } } });
  await expect(forward).rejects.toMatchObject({ kind: "INCOMPATIBLE_PROTOCOL" });
  const valid = client.call("sessions.observe", { sessionId: "s" }, undefined, target);
  socket.reply({ ...inner, snapshot: initial }); await valid;
  const stale = client.call("sessions.observe", { sessionId: "s" }, undefined, target);
  socket.reply({ ...inner, generation: 1, snapshot: initial });
  await expect(stale).rejects.toMatchObject({ kind: "CONFLICT" });
  // A direct unsubscribe of an unknown ID is idempotent and cannot retire a forwarded view.
  const unrelated = client.call("host.unobserve", { subscriptionId: "inner" });
  socket.reply(null); await unrelated;
  const received: number[] = []; const kinds: string[] = [];
  client.subscribe(event => {
    received.push(event.cursor);
    if (event.value.kind === "hostEvent") kinds.push(event.value.payload.event.value.kind);
  });
  const emit = (cursor: number, change = {}) => socket.emit("message", { data: JSON.stringify({ jsonrpc: "2.0", method: "host.event", params: {
    ...outer, cursor, value: { kind: "hostEvent", payload: { hostId: "remote", event: { ...inner, cursor: cursor + 4, value: { kind: "session-changed" }, ...change } } }
  } }) });
  const agent = { schemaVersion: 1, id: "agt_main", name: "Main", description: "", avatar: 1, model: null,
    scope: "global", origin: "builtin", createdAt: "2026-12-12T01:00:00.000Z" };
  const changed = (record: unknown) => ({ value: { kind: "agentsChanged", payload: { type: "change", change: { type: "updated", agent: record } } } });
  for (const value of [
    { kind: "unknown-topic", calls: [] },
    { kind: "approvals", sessionId: "s", requests: [{ sessionId: "s", callId: "c", requestId: "r" }] },
    { kind: "tasks", snapshot: { sessionId: "s", paused: false, revision: 1, tasks: [{}], queue: [], runs: [] } },
    { kind: "projection", update: { sessionId: "s", throughJournalSeq: 1, event: {}, values: {} } },
    { kind: "spaceChanged", payload: { type: "change", spaceId: "sp", change: { type: "message", entry: {} } } },
    { kind: "englishLearningStateChanged", payload: { enabled: false, revision: 1, promptStatus: "off", speechStatus: "idle" } },
    { kind: "hostsChanged", payload: [{ id: "remote" }] },
    { kind: "hostHandsChanged", payload: [null] },
    { kind: "hostPairingProgress", payload: { requestId: "r", stage: "unknown", state: "completed", elapsedMs: [] } },
    { kind: "hostModelProgress", payload: { requestId: "r", stage: "restart", state: "completed", elapsedMs: [] } },
    { kind: "hostUploadProgress", payload: { sessionId: "s", submissionId: "one", bytes: 1, total: 1, state: "unknown" } },
  ]) emit(2, { value });
  emit(10, changed(agent));
  emit(9, { generation: 1 }); emit(8, { sourceEpoch: "old" }); emit(7, { sourceHostId: "wrong" });
  emit(6, { value: { kind: "live", event: {} } }); emit(5, { value: { kind: "approvals", requests: [] } });
  emit(2); emit(3, { cursor: 6 }); emit(4); emit(5, changed({ ...agent, runnable: false }));
  emit(6, { value: { kind: "tasks", snapshot: { sessionId: "s", paused: false, revision: 1, tasks: [], queue: [], runs: [] } } });
  await new Promise(resolve => setTimeout(resolve, 0));
  const release = client.call("sessions.unobserve", { subscriptionId: "inner", generation: 2 }, undefined, target);
  socket.reply({}); await release; emit(7);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(received).toEqual([2, 4, 5, 6]);
  expect(kinds).toEqual(["session-changed", "session-changed", "agentsChanged", "tasks"]);
  const subscribe = async (generation: number) => {
    const next = client.call("sessions.observe", { sessionId: "s" }, undefined, target);
    socket.reply({ ...inner, generation, snapshot: initial }); await next;
  };
  await subscribe(3);
  const reset = { cursor: inner.cursor, generation: 3, value: { kind: "resync-required", reason: "reconnected" } };
  emit(7, { ...reset, sourceEpoch: "wrong" });
  emit(7, { ...reset, generation: 2 });
  emit(7, { cursor: inner.cursor, generation: 3 });
  emit(7, reset);
  emit(8, reset);
  emit(9, { generation: 3 });
  const direct = (cursor: number, value: object) => socket.emit("message", { data: JSON.stringify({
    jsonrpc: "2.0", method: "host.event", params: { ...outer, cursor, value },
  }) });
  direct(10, { kind: "sessions-changed" });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(received.slice(4)).toEqual([7, 10]);
  await subscribe(4);
  emit(11, { generation: 3 });
  emit(12, { generation: 4 });
  direct(13, { kind: "resync-required", reason: "overflow" });
  direct(14, { kind: "sessions-changed" });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(received.slice(4)).toEqual([7, 10, 12, 13]);
  expect(kinds.slice(4)).toEqual(["resync-required", "session-changed"]);
  client.close();
});

it("only classifies declared Host error kinds as protocol errors", async () => {
  const socket = new Socket(), client = new HostClient(socket);
  const request = (kind: string) => {
    const promise = client.call("host.hello");
    socket.emit("message", { data: JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(socket.sent.at(-1)!).id,
      error: { message: "rejected", data: { kind, retryable: true } } }) });
    return promise;
  };
  await expect(request("CONFLICT")).rejects.toMatchObject({ kind: "CONFLICT", retryable: true });
  await expect(request("undeclared")).rejects.not.toHaveProperty("kind");
  client.close();
});
