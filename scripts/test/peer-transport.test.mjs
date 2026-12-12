import assert from "node:assert/strict";
import test from "node:test";
import { loop, waitForPeer } from "./fixtures/peer-loop.mjs";
import { formatConnectionCode } from "../../packages/util/shared/dist/host-protocol/index.js";

const roster = id => ({
  observe: () => () => {},
  syncServerAgents: async () => {},
  list: async () => [{ id, scope: "global", name: id, model: null, description: "", avatar: 1, runnable: true }],
});
const defaults = { calls: false, tools: false, permissionCeiling: "default" };
const enabled = { ...defaults, calls: true, tools: true };
const set = (side, pairingId, policy, expectedRevision = side.settings.revision) =>
  side.user("peers.setPolicy", { pairingId, policy, expectedRevision });
const get = (side, pairingId) => side.user("peers.policy", { pairingId });

test("one paired socket, distinct directions, device-only methods and subscription policy", async t => {
  const { a, b, pairingId, close } = await loop({ rosterA: roster("A"), rosterB: roster("B") });
  t.after(close);
  assert.deepEqual(a.service.peers.online(), [{ hostId: b.hostId, pairingId, direction: "acceptor" }]);
  assert.deepEqual(b.service.peers.online(), [{ hostId: a.hostId, pairingId, direction: "initiator" }]);
  assert.equal(b.service.remote.list().length, 0);
  assert.equal(a.auth.list().length, 0);
  assert.equal(b.auth.list().find(d => d.id === pairingId)?.serviceHostId, a.hostId);
  assert.deepEqual(await get(a, pairingId), defaults);
  assert.deepEqual(await get(b, pairingId), enabled);
  const watch = { method: "roster.watch" };
  const forbidden = { kind: "FORBIDDEN" };
  await assert.rejects(a.user("peer.ready", {}), forbidden);
  await assert.rejects(b.user("peer.request", watch), forbidden);
  assert.equal((await a.service.peers.request(pairingId, watch))[0].agentId, "B");
  await assert.rejects(b.service.peers.request(pairingId, watch), forbidden);
  const stale = a.settings.revision;
  assert.deepEqual(await set(a, pairingId, enabled), enabled);
  await assert.rejects(set(a, pairingId, defaults, stale), { kind: "CONFLICT" });
  assert.equal((await b.service.peers.request(pairingId, watch))[0].agentId, "A");
  for (const method of ["approvals.decide", "peers.setPolicy", "sessions.page", "hosts.remove"]) {
    await assert.rejects(b.service.peers.request(pairingId, { method }), forbidden);
    await assert.rejects(a.service.remote.call(b.hostId, "peer.request", { method }), forbidden);
  }
  await set(a, pairingId, defaults);
  await assert.rejects(b.service.peers.request(pairingId, watch), forbidden);
  assert.equal(await b.service.peers.request(pairingId, { method: "roster.unwatch" }), null);
});

test("tools check the current pairing ceiling and switch, including after redial and repair", async t => {
  const calls = [];
  const hand = {
    tools: async () => ({ tools: [], digest: "one", sandbox: true, workspaceRoot: "fixture" }),
    evaluate: async (id, _, read) => { calls.push({ id, read }); return { decision: "allow" }; },
    cancel: async () => ({ cancelled: false }),
  };
  const { a, b, pairingId, pair, close } = await loop({ optionsB: { hand } });
  t.after(close);
  const invoke = (method, params = {}) => a.service.remote.call(b.hostId, method, params);
  assert.equal((await invoke("hand.tools")).digest, "one");
  await waitForPeer(() => a.service.hands.servers().some(s => s.digest === "one"), "tool directory");
  const input = { sessionId: "s", callId: "c", toolName: "read", arguments: {}, permissionMode: "full-access" };
  assert.equal((await invoke("hand.evaluate", input)).decision, "allow");
  assert.equal(calls[0].id, pairingId);
  assert.equal(calls[0].read(), "default");
  await set(b, pairingId, { ...enabled, permissionCeiling: "full-access" });
  assert.equal(calls[0].read(), "full-access");
  await set(b, pairingId, defaults);
  assert.throws(calls[0].read, { kind: "FORBIDDEN" });
  await waitForPeer(() => !a.service.hands.servers().some(s => s.sharing || s.tools.length), "withdraw tools");
  await assert.rejects(invoke("hand.tools"), { kind: "FORBIDDEN" });
  await assert.rejects(invoke("hand.evaluate", input), { kind: "FORBIDDEN" });
  assert.equal(calls.length, 1);
  assert.equal((await invoke("hand.cancel", { sessionId: "s", callId: "one" })).cancelled, false);
  await set(a, pairingId, enabled);
  assert.deepEqual((await b.settings.port("remote").readConfig("peerPolicies"))[pairingId], defaults);
  await a.service.remote.reconnect(pairingId);
  await waitForPeer(() => a.service.peers.online().some(p => p.pairingId === pairingId), "redial");
  assert.deepEqual(await get(a, pairingId), enabled);
  await assert.rejects(invoke("hand.tools"), { kind: "FORBIDDEN" });
  await a.user("hosts.remove", { connectionId: pairingId, expectedRevision: a.settings.revision });
  await waitForPeer(() => b.auth.list().some(d => d.revoked && d.id === pairingId), "device revocation");
  for (const side of [a, b]) {
    assert.equal(side.service.peers.identity(pairingId), undefined);
    await assert.rejects(get(side, pairingId), { kind: "NOT_FOUND" });
  }
  const next = await pair();
  assert.notEqual(next, pairingId);
  assert.deepEqual(await get(a, next), defaults);
  assert.deepEqual(await get(b, next), enabled);
});

test("reverse tools use the paired socket and reject unbound grants", async t => {
  const invocations = [];
  const state = [];
  const hand = {
    tools: async () => ({ tools: [], digest: "reverse", sandbox: true, workspaceRoot: "fixture" }),
    evaluate: async (id, _, get) => { invocations.push([id, get()]); return { decision: "allow" }; },
    call: async (id, p, get) => { invocations.push([id, get()]); return { callId: p.callId }; },
    cancel: async (id, p) => ({ cancelled: id === pairingId && p.callId === "c" }),
    result: async () => ({ found: false }),
    deviceConnected: id => state.push(["online", id]),
    deviceDisconnected: id => state.push(["offline", id]),
  };
  const { a, b, pairingId, close } = await loop({ optionsA: { hand } });
  t.after(close);
  const invoke = (method, params = {}) => b.service.peers.request(pairingId, { method, params });
  const denied = { kind: "FORBIDDEN" };
  await assert.rejects(invoke("hand.tools"), denied);
  await set(a, pairingId, { ...defaults, tools: true });
  assert.equal((await invoke("hand.tools")).digest, "reverse");
  const input = { sessionId: "s", callId: "c", toolName: "read", arguments: {}, permissionMode: "full-access" };
  const ref = { sessionId: "s", callId: "c" };
  const call = { ...input, ...ref, turnId: "t", stepId: "st", evaluationId: "one", decision: { kind: "unneeded", digest: "action" } };
  assert.equal((await invoke("hand.evaluate", input)).decision, "allow");
  assert.equal((await invoke("hand.call", call)).callId, "c");
  await assert.rejects(invoke("hand.call", { ...call, approved: true }), /Reverse service operation failed/);
  await assert.rejects(invoke("hand.call", { ...call, sessionGrant: { suggestionId: "grant" } }), /Reverse service operation failed/);
  assert.deepEqual(invocations, [[pairingId, "default"], [pairingId, "default"]]);
  assert.equal((await invoke("hand.result", ref)).found, false);
  await set(a, pairingId, defaults);
  assert.deepEqual(await invoke("hand.result", ref), { found: false });
  await assert.rejects(invoke("hand.readOutput", { sessionId: "s", id: "out" }), denied);
  assert.equal((await invoke("hand.cancel", ref)).cancelled, true);
  await a.service.remote.reconnect(pairingId);
  await waitForPeer(() => state.length === 3, "hand reconnection");
  assert.deepEqual(state, [["online", pairingId], ["offline", pairingId], ["online", pairingId]]);
});

test("both services reload offline pairing policy and retire an unannounced old pairing on repair", async t => {
  const { a, b, pairingId, close } = await loop();
  t.after(close);
  await set(a, pairingId, enabled);
  await set(b, pairingId, defaults);
  await close();
  const receiver = await b.restart();
  t.after(() => receiver.close());
  assert.equal(receiver.service.peers.online().length, 0);
  assert.deepEqual(await get(receiver, pairingId), defaults);
  const dialer = await a.restart();
  t.after(() => dialer.close());
  await waitForPeer(() => dialer.service.peers.online().some(p => p.pairingId === pairingId), "restart");
  assert.deepEqual(await get(dialer, pairingId), enabled);
  await receiver.close();
  await waitForPeer(() => !dialer.service.peers.online().length, "offline");
  assert.deepEqual(await get(dialer, pairingId), enabled);
  await dialer.user("hosts.remove", { connectionId: pairingId, expectedRevision: dialer.settings.revision });
  const returned = await receiver.restart();
  t.after(() => returned.close());
  assert.deepEqual(await get(returned, pairingId), defaults);
  const { id } = await dialer.user("hosts.addByCode", {
    expectedRevision: dialer.settings.revision,
    code: formatConnectionCode({ kind: "direct", host: "127.0.0.1", port: returned.port,
      code: (await returned.auth.createPairCode()).code }),
  });
  await waitForPeer(() => returned.service.peers.online().some(p => p.pairingId === id), "repair");
  assert.notEqual(id, pairingId);
  assert.equal(returned.auth.list().find(d => d.id === pairingId).revoked, true);
  await assert.rejects(get(returned, pairingId), { kind: "NOT_FOUND" });
  assert.deepEqual(await get(returned, id), enabled);
  assert.deepEqual(await get(dialer, id), defaults);
});

test("a revoked device stays revoked while its server is offline across a restart", async t => {
  const { a, b, pairingId, close } = await loop();
  t.after(close);
  await set(a, pairingId, enabled);
  await b.auth.revoke(pairingId);
  await waitForPeer(() => a.service.remote.list()[0].state === "revoked", "revoke");
  await close();
  const revived = await a.restart();
  t.after(() => revived.close());
  assert.equal(revived.service.remote.list()[0].state, "revoked");
  assert.equal(revived.service.peers.identity(pairingId), undefined);
  assert.equal(await revived.settings.port("remote").get(b.hostId), undefined);
  await assert.rejects(get(revived, pairingId), { kind: "NOT_FOUND" });
  await assert.rejects(revived.service.remote.reconnect(pairingId), { kind: "REVOKED" });
});
