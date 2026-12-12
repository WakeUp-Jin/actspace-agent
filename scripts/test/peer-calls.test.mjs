import assert from "node:assert/strict";
import { test } from "node:test";
import { loop, waitForPeer } from "./fixtures/peer-loop.mjs";
import { PeerCalls } from "../../packages/connections/connections/dist/calls.js";
import { empty } from "../../packages/connections/connections/dist/call-store.js";
import { HostError } from "../../packages/util/shared/dist/host-protocol/index.js";

function executor() {
  const sessions = new Set(), tasks = new Map(), permissions = [], runs = [];
  return {
    sessions, tasks, permissions, runs,
    async ensure(_, id) { sessions.add(id); },
    async submit(sid, call, mode) {
      assert.ok(sessions.has(sid));
      const taskId = "task-" + call.callId;
      runs.push([call.callId, mode]);
      tasks.set(call.callId, { state: "running", taskId });
      return taskId;
    },
    async inspect(_, id) { return tasks.get(id) ?? null; },
    async permission(sid, mode) { permissions.push([sid, mode]); },
    async cancel(_, id) { Object.assign(tasks.get(id), { state: "done", result: empty() }); },
    finish(id) {
      const result = empty();
      result.outcome = "completed";
      result.reply = "complete reply · 结束";
      result.usage.requests = 2;
      Object.assign(tasks.get(id), { state: "done", result });
    },
  };
}
async function setup(t) {
  const { a, b, pairingId, close } = await loop();
  t.after(close);
  assert.notEqual(a.root, b.root);
  assert.notEqual(a.desktop, b.desktop);
  const exec = executor();
  b.service.calls.setExecutor(exec);
  const binding = { pairingId, ownerHostId: a.hostId, spaceId: "spc_alpha", memberId: "alpha", hostId: b.hostId, agentId: "agt_main" };
  const make = (callId, target = binding) => ({ binding: target, callId,
    target: { hostId: target.hostId, agentId: target.agentId }, sender: "lead", input: "do it",
    context: { only: callId }, permissionMode: "full-access" });
  const request = p => a.service.peers.request(pairingId, p);
  const policy = (host, calls) => host.user("peers.setPolicy", {
    pairingId, policy: { calls, tools: false, permissionCeiling: "default" }, expectedRevision: host.settings.revision,
  });
  return { a, b, binding, make, exec, pairingId, request, policy };
}

test("same call after lost acknowledgement, conflicting payload, reverse writes and final delivery after restart", async t => {
  const { a, b, binding, make, exec, pairingId, request, policy } = await setup(t);
  const call = make("one");
  const caller = a.service.calls;
  const send = a.service.peers.request.bind(a.service.peers);
  let drop = true, limit = true;
  a.service.peers.request = async (id, p) => {
    if (p.method === "call.lookup" && limit) {
      limit = false;
      throw new HostError("LIMIT_EXCEEDED", "temporary", true);
    }
    const result = await send(id, p);
    if (p.method === "call.submit" && drop) { drop = false; throw new HostError("MAINTENANCE", "lost", true); }
    return result;
  };
  assert.equal(caller.submit(call, ["lead","review","lead"]), "one");
  await caller.flush();
  assert.equal(drop, false);
  await caller.flush();
  assert.equal(limit, false);
  assert.equal(caller.get(pairingId, "one").call.input, call.input);
  await caller.flush();
  const first = caller.get(pairingId, "one").receipt;
  assert.equal(first.taskId, "task-one");
  assert.equal((await request({ method: "call.submit", call })).sessionId, first.sessionId);
  for (const change of [{ input: "different" }, { context: null }, { permissionMode: "default" },
    { binding: { ...binding, memberId: "wrong" } }])
    await assert.rejects(request({ method: "call.submit", call: { ...call, ...change } }), { kind: "CONFLICT" });
  await assert.rejects(request({ method: "call.submit", call: { ...make("bad"), target: { ...call.target, sessionId: "wrong" } } }), { kind: "FORBIDDEN" });
  await policy(b, false);
  assert.equal((await request({ method: "call.submit", call: make("disabled") })).result.outcome, "failed");
  assert.equal((await request({ method: "call.submit", call })).taskId, first.taskId);
  await caller.dispose();
  exec.finish("one");
  await b.service.calls.flush();
  assert.equal(b.service.calls.get(pairingId, "one").pending, "result");
  const reopen = () => new PeerCalls(a.root, a.service.peers, () => undefined);
  const reboot = reopen();
  await b.service.calls.flush();
  assert.equal(reboot.get(pairingId, "one").receipt.result.reply, "complete reply · 结束");
  assert.equal(reboot.get(pairingId, "one").receipt.result.usage.requests, 2);
  await reboot.dispose();
  const last = reopen();
  t.after(() => last.dispose());
  const posted = [], woken = [];
  last.setDelivery({
    async post(id, recipient, record) { posted.push([id, recipient, record.receipt.result.reply]); },
    async wake(id) { woken.push(id); },
  });
  await last.flush();
  await last.flush();
  assert.deepEqual(posted.map(v => v.slice(1)), [["lead","complete reply · 结束"],["review","complete reply · 结束"]]);
  assert.deepEqual(woken, posted.map(v => v[0]));
  assert.equal(new Set(woken).size, 2);
  assert.deepEqual(exec.runs, [["one", "default"]]);
  assert.equal(exec.sessions.size, 1);
});

test("cancel first has one durable zero result, disable before offline backlog, rejoin separately", async t => {
  const { a, b, binding, make, exec, pairingId, request } = await setup(t);
  const calls = a.service.calls;
  const c = make("cancel");
  calls.submit(c, ["lead"]);
  calls.cancel(binding, c.callId);
  await calls.flush();
  const row = calls.get(pairingId, c.callId);
  assert.deepEqual(row.receipt.result, empty());
  assert.deepEqual(row.deliveries, []);
  assert.equal(exec.sessions.size, 0);
  assert.deepEqual(await request({ method: "call.submit", call: c }), row.receipt);
  const cancel = { method: "call.cancel", callId: c.callId, binding, digest: row.digest };
  assert.deepEqual(await request(cancel), row.receipt);
  await assert.rejects(request({ ...cancel, digest: "a".repeat(64) }), { kind: "CONFLICT" });
  const seen = [];
  const send = a.service.peers.request.bind(a.service.peers);
  let offline = true, drop = true;
  a.service.peers.request = async (id, p) => {
    if (offline) throw new HostError("MAINTENANCE","offline",true);
    seen.push(p.method);
    const ack = await send(id,p);
    if (p.method === "binding.change" && drop) { drop = false; throw new HostError("MAINTENANCE", "lost", true); }
    return ack;
  };
  for (const id of ["old1","old2"]) calls.submit(make(id), ["lead"]);
  await calls.flush();
  const changeId = calls.change(binding, "deactivate");
  await calls.flush();
  offline = false;
  await a.service.remote.reconnect(pairingId);
  await waitForPeer(() => a.service.peers.online().length, "reconnected");
  await calls.flush();
  await calls.flush();
  assert.equal(calls.changeReceipt(binding, changeId).action, "deactivate");
  assert.deepEqual(seen.filter(m => m.startsWith("call.") || m === "binding.change").slice(0,4),
    ["binding.change","binding.change","call.cancel","call.cancel"]);
  assert.equal(exec.sessions.size, 0);
  assert.deepEqual((await request({ method:"call.submit", call: make("old1") })).result, empty());
  calls.submit(make("new", { ...binding, memberId:"fresh" }), []);
  await calls.flush();
  assert.deepEqual(exec.runs, [["new","default"]]);
  assert.equal(b.service.calls.get(pairingId,"old2").receipt.result.usage.requests, 0);
});

test("reverse binding allows versioned permissions only, no cross-session writes or approval answers", async t => {
  const { a, b, binding, make, exec, pairingId, policy } = await setup(t);
  const reverse = { ...binding, ownerHostId:b.hostId, hostId:a.hostId };
  a.service.calls.setExecutor(exec);
  const remote = b.service.calls;
  const request = p => b.service.peers.request(pairingId,p);
  await assert.rejects(remote.ensure(reverse), { kind: "FORBIDDEN" });
  await policy(a,true);
  const { sessionId } = await remote.ensure(reverse);
  const change = { binding:reverse, requestId:"p", sessionId, version:0, permissionMode:"full-access" };
  const first = await remote.setPermission(change);
  assert.equal(first.permissionMode,"default");
  assert.equal(first.version,1);
  assert.deepEqual(await remote.lookupPermission(reverse,"p"), first);
  assert.deepEqual(await remote.setPermission(change), first);
  assert.equal((await remote.setPermission({ ...change,requestId:"next" })).stale,true);
  assert.deepEqual(exec.permissions,[[sessionId,"default"]]);
  await assert.rejects(request({ method:"permission.set", ...change, requestId:"bad",sessionId:"other" }), { kind:"FORBIDDEN" });
  await assert.rejects(request({ method:"permission.lookup",binding:{...reverse,memberId:"other"},requestId:"p" }), { kind:"FORBIDDEN" });
  await assert.rejects(request({ method:"approvals.decide",sessionId,kind:"once",requestId:"a" }), { kind:"FORBIDDEN" });
  remote.submit(make("reverse",reverse),[]);
  await remote.flush();
  assert.deepEqual(exec.runs,[["reverse","default"]]);
  await policy(a,false);
  remote.cancel(reverse,"reverse");
  await remote.flush();
  await remote.flush();
  assert.equal(remote.get(pairingId,"reverse").receipt.result.outcome,"cancelled");
});

test("carryover 1 and 2: bounded service failure frees the lane, pressure only retries an absent submission", async t => {
  const { a, binding, make, pairingId, exec } = await setup(t);
  const calls = a.service.calls;
  const send = a.service.peers.request.bind(a.service.peers);
  const seen = [];
  let blocked = true;
  a.service.peers.request = async (id, p) => {
    const callId = p.callId ?? p.call?.callId;
    if (callId === "bad") {
      seen.push("service");
      throw Object.assign(new Error("Service error"), { code: -32603 });
    }
    if (callId === "recover") {
      seen.push(p.method);
      if (blocked) {
        if (p.method === "call.submit") throw new HostError("MAINTENANCE", "lost before receipt", true);
        throw new HostError("LIMIT_EXCEEDED", "busy", true);
      }
    }
    return send(id,p);
  };
  calls.submit(make("bad"), ["lead"]);
  calls.submit(make("recover"), []);
  for (let n = 0; n < 6; n++) await calls.flush();
  assert.deepEqual(seen.slice(0,4), ["service","service","service","call.submit"]);
  assert.equal(calls.get(pairingId,"bad").receipt.result.error,"Service error");
  assert.ok(seen.slice(4).every(m => m === "call.lookup"));
  assert.deepEqual(calls.get(pairingId,"recover").call,make("recover"));
  assert.equal(exec.runs.length,0);
  blocked = false;
  await calls.flush();
  assert.deepEqual(seen.slice(-2),["call.lookup","call.submit"]);
  assert.deepEqual(exec.runs,[["recover","default"]]);
  assert.equal(calls.get(pairingId,"recover").receipt.taskId,"task-recover");
  assert.throws(() => calls.submit({ ...make("too-big"), input: "长".repeat(262144) }, []), {kind:"LIMIT_EXCEEDED"});
  assert.equal(calls.get(pairingId,"too-big"),undefined);
  assert.equal(calls.status(binding).pending,0);
});

test("cancel tombstone survives executor restart and lost response without creating the target", async t => {
  const { a, b, binding, make, pairingId, request, exec } = await setup(t);
  const call = make("cancel-early");
  a.service.calls.submit(call,["lead"]);
  a.service.calls.cancel(binding,call.callId);
  const send = a.service.peers.request.bind(a.service.peers);
  a.service.peers.request = async (id,p) => {
    const result = await send(id,p);
    if (p.method === "call.cancel") throw new HostError("MAINTENANCE","lost",true);
    return result;
  };
  await a.service.calls.flush();
  await b.service.calls.dispose();
  const restarted = new PeerCalls(b.root,b.service.peers,() => undefined);
  t.after(() => restarted.dispose());
  restarted.setExecutor(exec);
  const saved = restarted.get(pairingId,call.callId);
  assert.equal(saved.pending,"result");
  assert.deepEqual(saved.receipt.result,empty());
  assert.deepEqual(await request({method:"call.submit",call}),saved.receipt);
  await restarted.flush();
  assert.equal(restarted.get(pairingId,call.callId).pending,null);
  assert.deepEqual(a.service.calls.get(pairingId,call.callId).receipt,saved.receipt);
  assert.equal(exec.sessions.size,0);
  assert.equal(exec.runs.length,0);
});

test("binding role and archive receipts preserve the running head, close the queue and reject impostors", async t => {
  const { a,b,binding,make,exec,request,pairingId } = await setup(t);
  const calls = a.service.calls;
  const archived = [];
  exec.archive = async (sid, value) => archived.push([sid,value]);
  calls.submit(make("head"),[]);
  calls.submit(make("waiting"),[]);
  await calls.flush();
  await b.service.calls.flush();
  const sessionId = calls.address(binding).sessionId;
  assert.deepEqual(exec.runs,[["head","default"]]);
  assert.equal(calls.status(binding).running,1);
  assert.equal(calls.status(binding).queued,1);
  const seen = [];
  calls.setMemberHandler(async p => { seen.push(p.requestId); return { requestId:p.requestId }; });
  const message = {method:"member.message",sessionId,binding,callId:"head",requestId:"letter",payload:{text:"hi"}};
  await b.service.calls.send(message);
  await b.service.calls.flush();
  await b.service.calls.send(message);
  await b.service.calls.flush();
  assert.deepEqual(seen,["letter"]);
  assert.throws(() => b.service.calls.send({...message,payload:null}),{kind:"CONFLICT"});
  await assert.rejects(b.service.peers.request(pairingId,{...message,method:"board.update",binding:{...binding,memberId:"other"}}),{kind:"FORBIDDEN"});
  await assert.rejects(request({...message,method:"board.update"}),{kind:"FORBIDDEN"});
  calls.submit(make("unsent"),[]);
  const change = calls.change(binding,"hand");
  await calls.flush();
  const receipt = calls.changeReceipt(binding,change);
  assert.deepEqual(receipt.kept,["head"]);
  assert.deepEqual(receipt.cancelled,["waiting"]);
  assert.deepEqual(await request({method:"binding.change",binding,action:"hand",requestId:change}),receipt);
  assert.equal(calls.get(pairingId,"unsent").receipt.result.outcome,"cancelled");
  assert.equal(calls.get(pairingId,"waiting").receipt.result.outcome,"cancelled");
  assert.throws(() => calls.change({...binding,memberId:"two",agentId:"agt_two"},"hand"),{kind:"FORBIDDEN"});
  exec.finish("head");
  await calls.flush();
  assert.equal(calls.get(pairingId,"head").receipt.result.outcome,"completed");
  assert.equal(calls.get(pairingId,"head").sender,"lead");
  assert.equal(calls.get(pairingId,"head").call,undefined);
  calls.change(binding,"agent");
  calls.change(binding,"archive");
  calls.change(binding,"restore");
  await calls.flush();
  assert.deepEqual(archived,[[sessionId,true],[sessionId,false]]);
  assert.equal(exec.sessions.size,1);
});

test("versioned local approval sync and reverse permission writes share a serial order", async t => {
  const { a,b,binding,make,exec,pairingId,request } = await setup(t);
  const caller = a.service.calls, target = b.service.calls;
  caller.submit(make("active"),[]);
  await caller.flush();
  const sessionId = caller.address(binding).sessionId;
  Object.assign(exec.tasks.get("active"), {state:"approval",approvalIds:["approval"]});
  await target.flush();
  assert.deepEqual(caller.status(binding).approvalIds,["approval"]);
  const input = {binding,callId:"active",sessionId,requestId:"decision",approvalId:"approval",decision:"full-access",permissionMode:"full-access"};
  const committed = [];
  const commit = async v => { committed.push(v); };
  const [decision, change] = await Promise.all([
    target.commitApproval(input,commit),
    caller.setPermission({binding,sessionId,callId:"active",requestId:"other",permissionMode:"auto-review",version:0}),
  ]);
  assert.equal(decision.permissionMode,"default");
  assert.equal(decision.version,1);
  assert.equal(change.stale,true);
  assert.deepEqual(await target.commitApproval(input,commit),decision);
  assert.deepEqual(committed,[decision]);
  await assert.rejects(target.commitApproval({...input,decision:"deny"},commit),{kind:"CONFLICT"});
  await assert.rejects(target.commitApproval({...input,requestId:"fake",approvalId:"missing"},commit),{kind:"FORBIDDEN"});
  await assert.rejects(request({...input,method:"permission.set",version:1}),{kind:"FORBIDDEN"});
  assert.deepEqual(await caller.lookupPermission(binding,input.requestId),decision);
  const newer = await caller.setPermission({binding,sessionId,callId:"active",requestId:"next",permissionMode:"full-access",version:1});
  await target.flush();
  assert.equal(newer.version,2);
  assert.deepEqual(caller.permission(binding),newer);
  assert.deepEqual(exec.permissions,[[sessionId,"default"]]);
});
