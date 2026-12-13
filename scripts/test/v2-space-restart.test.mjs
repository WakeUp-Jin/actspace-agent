import assert from "node:assert/strict";
import { verifyMemberTools } from "./fixtures/member-model.mjs";
import test from "node:test";
import { projectChatWindow } from "../../packages/client/client/dist/sessions/chat.js";
import { desktopRemotePage } from "../../apps/desktop/dist-electron/main/remote-hosts/projection.js";
import { fixture, until } from "./fixtures/paired-services.mjs";

test("Space carryover 1 and 2: service failures free the slot, busy lookups preserve the original input", { timeout: 90000 }, async t => {
  const f = await fixture(t, true);
  const bad = await f.send("bad");
  await until(async () => (await f.results()).some(r => r.outcome === "failed"), "failure after three attempts");
  assert.deepEqual(await f.attempts(), Array(3).fill(bad.callId + " submit"));
  assert.equal(f.streams.length, 0);
  const good = await f.send("recover");
  const stream = await f.stream(0);
  const attempts = await f.attempts();
  assert.deepEqual(attempts.slice(3, 7), ["submit", "limit", "absent", "submit"].map(op => good.callId + " " + op));
  stream.end("已恢复");
  await until(async () => (await f.results()).length === 2, "recovered result");
  assert.deepEqual((await f.results()).map(r => r.outcome), ["failed", "done"]);
  assert.deepEqual((await f.executor.journal(await f.session())).filter(e => e.type === "user/message").map(e => e.data.content), ["recover"]);
  assert.equal(f.streams.length, 1);
});

function assistants(events) {
  return events.filter(e => e.type === "assistant/message").map(e => typeof e.data.content === "string" ? e.data.content
    : e.data.content.filter(block => block.type === "text").map(block => block.text).join(""));
}

test("Space carryover 4: after caller crash mid-stream, one full assistant message and one coordinator delivery", { timeout: 120000 }, async t => {
  const f = await fixture(t);
  const { owner, executor } = f;
  const first = await f.send("stream");
  const stream = await f.stream(0);
  assert.match(JSON.stringify(stream.messages), /Test team/);
  const sessionId = await f.session();
  const before = await owner.call("sessions.observe", { sessionId }, executor.hostId);
  assert.deepEqual(assistants(before.snapshot.observation.window.events), []);
  const runId = before.snapshot.tasks.runs.at(-1).runId;
  const page = await until(async () => {
    const page = await owner.call("sessions.output", { sessionId, runId, afterRevision: 0 }, executor.hostId);
    return page.chunks.length && page;
  }, "streaming output visible at owner");
  assert.equal(page.chunks.map(piece => piece.text).join(""), stream.prefix);
  await owner.kill();
  const tail = "，只有一次的后半段。";
  const reply = stream.prefix + tail;
  stream.end(tail);
  await until(async () => (await executor.journal(sessionId)).some(e => e.data?.op === "finish"), "executor completion");
  await owner.start();
  await until(async () => (await f.results()).length, "result delivery on reconnect");
  assert.deepEqual(await f.send("stream"), first, "same user request resolves to the original call");
  const after = await owner.call("sessions.observe", { sessionId }, executor.hostId);
  assert.equal(after.snapshot.output, null);
  assert.deepEqual(assistants(after.snapshot.observation.window.events), [reply]);
  const history = await owner.call("sessions.page", { sessionId }, executor.hostId);
  assert.deepEqual(assistants(history.window.events), [reply]);
  for (const view of [after.snapshot.observation, history]) {
    const chat = projectChatWindow(desktopRemotePage(executor.hostId, view));
    assert.deepEqual(chat.messageBlocks.filter(block => block.kind === "assistant").map(block => block.content), [reply]);
  }
  assert.deepEqual(assistants(await executor.journal(sessionId)), [reply]);
  assert.equal(after.snapshot.tasks.runs.length, 1);
  assert.equal(f.streams.length, 1);
  assert.equal((await memberStats(f)).usage.requestCount, 1);
  assert.deepEqual((await f.results()).map(r => [r.outcome, r.preview]), [["done", reply]]);
  const mail = (await f.coordinator()).filter(e => e.type === "agent/inbox/spliced" && e.data.operation === "enqueue");
  assert.equal(mail.filter(e => JSON.stringify(e.data).includes(reply)).length, 1);
  await assert.rejects(owner.journal(sessionId), { code: "ENOENT" });
});

async function memberStats(f) {
  const stats = await f.owner.value("spaces.stats", { spaceId: f.spaceId });
  return stats.agents.find(row => row.agentId === f.agentId);
}

test("Space carryover 3: three interrupted continuations close only their own call", { timeout: 210000 }, async t => {
  const f = await fixture(t);
  const { owner, executor } = f;
  const { callId } = await f.send("interrupted");
  await f.stream(0);
  const sessionId = await f.session();
  for (let attempt = 0; attempt <= 3; attempt++) {
    await f.stream(attempt);
    await executor.kill();
    await executor.start();
    await owner.call("hosts.reconnect", { connectionId: f.connectionId });
  }
  await until(async () => (await f.results()).some(r => r.outcome === "interrupted"), "exhausted call");
  assert.equal(f.streams.length, 4, "no fourth continuation");
  const rows = await executor.journal(sessionId);
  assert.deepEqual(rows.filter(e => e.data?.op === "restart").map(e => e.data.attempt), [1, 2, 3]);
  await f.send("later");
  const later = await f.stream(4);
  const stop = await owner.value("spaces.stopMember", { spaceId: f.spaceId, agentId: f.agentId, callId });
  assert.deepEqual(stop.callIds, []);
  later.end("结束");
  await until(async () => (await f.results()).some(r => r.outcome === "done"), "later reply");
  assert.deepEqual((await f.results()).map(r => r.outcome), ["interrupted", "done"]);
  // The journal closes each in-flight model request with an empty assistant event.
  const final = await executor.journal(sessionId);
  assert.deepEqual(assistants(final), ["", "", "", "", later.prefix + "结束"]);
  assert.deepEqual(final.filter(e => e.type === "user/message").map(e => e.data.content), ["interrupted", "later"]);
  assert.equal(f.streams.length, 5);
});


test("Space tools through two CLI services and a simulated model", { timeout: 90000 },
  t => verifyMemberTools(t, fixture, until));

test("Space reverse membership can run without granting user access to history or approval", { timeout: 90000 }, async t => {
  const {owner, executor, connectionId} = await fixture(t);
  const {revision} = await owner.call("settings.getV4");
  await owner.call("peers.setPolicy", { pairingId: connectionId, expectedRevision: revision,
    policy: {calls:true, tools:false, permissionCeiling:"default"} });
  const {id:agentId} = await until(async () => (await executor.value("agents.list", {scope:"imported"}))
    .find(a => a.server?.hostId === owner.hostId && a.runnable), "reverse roster");
  const {space, members} = await executor.value("spaces.create", {name:"Reverse",memberAgentIds:[agentId]});
  assert.equal(members[0].address.sessionId, undefined);
  assert.equal(members[0].remote.connection, "online");
  const spaceId = space.id;
  await executor.value("spaces.sendMember", {spaceId,agentId,input:"回程测试",requestId:"reverse"});
  const answer = await until(async () => (await executor.value("spaces.messages", {spaceId}))
    .entries.find(m => m.kind === "result"), "reverse call result");
  assert.equal(answer.outcome, "done");
  const {members:[member]} = await executor.value("spaces.get", {spaceId});
  const {sessionId} = member.address;
  assert.ok(sessionId);
  assert.equal(member.sessionId, "");
  assert.equal(member.remote.running, 0);
  assert.equal(member.remote.approval, 0);
  assert.deepEqual(member.remote.approvalIds, []);
  assert.equal(member.output, undefined);
  assert.equal(member.observation, undefined);
  for (const [method,params] of [
    ["sessions.observe", {sessionId}], ["sessions.page", {sessionId}], ["approvals.list", {sessionId}],
    ["approvals.decide", {sessionId, requestId:"reverse", kind:"once"}],
  ]) await assert.rejects(executor.call(method, params, owner.hostId), {kind:"FORBIDDEN"}, method);
  await assert.rejects(executor.journal(sessionId), {code:"ENOENT"});
});
