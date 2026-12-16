import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fixture, until } from "./paired-services.mjs";

const shell = process.platform === "win32" ? "pwsh" : "bash";
const revision = async side => (await side.call("settings.getV4")).revision;
async function sharing(side, pairingId, tools, calls = true) {
  const policy = { calls, tools, permissionCeiling: "default" };
  assert.deepEqual(await side.call("peers.setPolicy", { pairingId, policy, expectedRevision: await revision(side) }), policy);
}
const read = server => ({ action: "call", server, tool: "read_file", args: { path: "marker" } });

// Tool input and model replies stay on the two fixture loopback ports.
async function team(t, tool = false) {
  let next, sequence = 0, hold;
  const f = await fixture(t, false, stream => {
    const { emit, finish, end, streams } = stream;
    streams.push(stream);
    if (hold && JSON.stringify(stream.messages).includes("first")) { hold(stream); hold = undefined; return; }
    if (!next || !JSON.stringify(stream.messages).includes("fixture " + next.id)) return end("done");
    const { id, input } = next;
    stream.submission = id;
    next = undefined;
    emit({ role: "assistant", tool_calls: [{ index: 0, id, type: "function",
      function: { name: "remote_hand", arguments: JSON.stringify(input) } }] });
    emit({}, "tool_calls");
    finish();
  }, true, tool);
  const { owner, executor, connectionId } = f;
  for (const [side, marker] of [[owner, "alpha"], [executor, "beta"]])
    await writeFile(join(side.workspace, "marker"), marker);
  async function invoke(side, input, options = {}) {
    const sessionId = options.sessionId ?? (await side.call("sessions.create", { workspaceId: "main" })).sessionId;
    if (options.full) await side.call("sessions.update", { sessionId, patch: { permissionMode: "full-access" } });
    const id = "hand-" + ++sequence;
    const before = f.streams.length;
    next = { id, input };
    await side.call("tasks.submit", { sessionId, submissionId: id, content: "fixture " + id });
    const first = await until(() => f.streams.slice(before).find(s => s.submission === id), "request " + id);
    const definitions = first.tools.filter(t => t.function.name === "remote_hand");
    assert.equal(definitions.length, 1);
    assert.ok(first.tools.every(t => !t.function.name.includes("__")));
    if (options.approve) {
      const pending = await until(async () => (await side.call("approvals.list", { sessionId }))[0], "manual hand approval");
      assert.equal(pending.origin.serverName, input.server);
      assert.equal(pending.origin.tool, input.tool);
      assert.equal(pending.toolName, "remote_hand");
      assert.equal(pending.handCommand, input.tool === shell ? input.args.command : undefined);
      assert.equal(pending.handIntent, options.expectedIntent);
      await options.approve(pending, side, sessionId);
    }
    const last = await until(() => f.streams.slice(before + 1).find(s => s.messages.some(m => m.tool_call_id === id)), "model result " + id);
    const events = await until(async () => {
      const rows = await side.journal(sessionId);
      return rows.some(e => e.type === "tool/result" && e.data.callId === id) ? rows : null;
    }, "completed hand turn");
    assert.ok(!JSON.stringify(events).includes('"handCommand":'), "display command must not be journaled");
    assert.ok(!JSON.stringify(events).includes('"handIntent":'), "display intent must not be journaled");
    const calls = events.filter(e => e.type === "tool/call" && e.data.name === "remote_hand");
    const call = calls.at(-1)?.data;
    assert.ok(call?.callId);
    assert.equal(call.callId, id);
    assert.equal(calls.filter(e => e.data.callId === id).length, 1);
    const requestIds = events.filter(e => e.type === "permission/asked" && e.data.callId === id).map(e => e.data.requestId);
    const matching = events.filter(e => e.data?.callId === id || (e.type === "permission/decided" && requestIds.includes(e.data.requestId)));
    const results = matching.filter(e => e.type === "tool/result");
    assert.equal(results.length, 1);
    const result = results[0].data;
    const order = matching.map(e => e.type).filter(type => type.startsWith("tool/") || type.startsWith("permission/"));
    assert.ok(order.indexOf("tool/call") < order.indexOf("tool/result"));
    t.diagnostic(JSON.stringify({ id: call.callId, tool: call.tool, server: call.server, args: call.args.args, order, status: result.status, code: result.failure?.code }));
    if (input.action === "call") {
      assert.equal(call.tool, input.tool);
      assert.equal(call.server, input.server);
      assert.equal(call.args.args, "[REDACTED]");
    } else assert.equal(call.tool, undefined);
    return { sessionId, call, result, order, definition: definitions[0], output: JSON.stringify(last.messages.find(m => m.tool_call_id === id).content) };
  }
  const enable = async enabled => owner.call("hosts.setHandEnabled", { connectionId, enabled, expectedRevision: await revision(owner) });
  return { ...f, invoke, enable, pauseMember: () => new Promise(resolve => { hold = resolve; }) };
}

test("V3 hand: real forward and reverse model calls, pairing limit and reconnect", { timeout: 120000 }, async t => {
  const { owner, executor, connectionId, enable, invoke, attempts } = await team(t);
  await enable(true);
  const first = await invoke(owner, read("executor"));
  assert.equal(first.result.status, "completed", first.result.summary);
  assert.match(first.output, /beta/);
  assert.deepEqual(await owner.call("peers.policy", { pairingId: connectionId }), { calls: false, tools: false, permissionCeiling: "default" });
  const blocked = await invoke(executor, read("owner"));
  assert.equal(blocked.result.status, "failed");
  await sharing(owner, connectionId, true, false);
  const reverse = await invoke(executor, read("owner"));
  assert.equal(reverse.result.status, "completed", reverse.result.summary);
  assert.match(reverse.output, /alpha/);
  assert.deepEqual(reverse.definition, blocked.definition);
  const outside = join(owner.dataRoot, "..", "outside.txt");
  const write = { action: "call", server: "owner", tool: "write_file", args: { path: outside, content: "cap" } };
  const checked = await invoke(executor, write, { full: true, approve: async (pending, side, sessionId) => {
    await assert.rejects(readFile(outside), { code: "ENOENT" });
    await side.call("approvals.decide", { requestId: pending.requestId, sessionId, kind: "once" });
  } });
  assert.equal(checked.result.status, "completed", checked.result.summary);
  assert.equal(await readFile(outside, "utf8"), "cap");
  assert.deepEqual(checked.order.filter(x => x.startsWith("permission/")), ["permission/asked", "permission/decided"]);
  await owner.call("hosts.reconnect", { connectionId });
  await until(async () => (await owner.call("hosts.handList"))[0]?.toolsState === "ready", "catalog after reconnect");
  const again = await invoke(owner, read("executor"));
  assert.equal(again.result.status, "completed");
  assert.deepEqual(again.definition, first.definition);
  const slow = { action: "call", server: "executor", tool: shell, args: {
    command: shell === "pwsh"
      ? "Add-Content -LiteralPath 'runs' -Value 'x' -NoNewline -Encoding ASCII; Start-Sleep -Seconds 3; Write-Output 'recovered'"
      : "printf x >> runs; sleep 3; printf recovered",
    intent: "Count fixture executions token-abcdefgh",
    sandbox_permissions: "require_escalated", justification: "Write an isolated fixture counter.",
  } };
  const counter = () => readFile(join(executor.workspace, "runs"), "utf8");
  const resumed = await invoke(owner, slow, { expectedIntent: "Count fixture executions [REDACTED]", approve: async (pending, side, sessionId) => {
    assert.ok(!JSON.stringify(pending).includes("token-abcdefgh"));
    await side.call("approvals.decide", { requestId: pending.requestId, sessionId, kind: "once" });
    await until(() => counter().catch(() => null), "tool running before disconnect");
    await sharing(executor, connectionId, false);
    await owner.call("hosts.reconnect", { connectionId });
  } });
  const sequence = (await attempts()).filter(s => s.startsWith(resumed.call.callId + " "));
  t.diagnostic(JSON.stringify(sequence));
  assert.deepEqual(sequence.map(s => s.split(" ")[1]), ["hand.evaluate", "hand.call", "hand.result"]);
  assert.equal(resumed.result.status, "completed", resumed.result.summary);
  assert.match(resumed.output, /recovered/);
  assert.equal(await counter(), "x");
  assert.equal((await invoke(owner, read("executor"))).result.status, "failed");
});

test("V3 hand: a concurrent catalog reader cannot swallow a live change", { timeout: 120000 }, async t => {
  const { owner, executor, enable, invoke } = await team(t, true);
  await enable(true);
  const list = { action: "list", server: "executor", limit: 50 };
  const before = await invoke(owner, list);
  assert.match(before.output, /Fixture 1/);
  await writeFile(join(executor.dataRoot, "..", "replace"), "2");
  const catalog = await executor.call("hand.tools", {});
  assert.equal(catalog.tools.find(tool => tool.name === "hand_fixture").description, "Fixture 2");
  // The owner keeps its existing connection throughout the lender's 200 ms debounce.
  await new Promise(resolve => setTimeout(resolve, 1200));
  const after = await invoke(owner, list);
  assert.match(after.output, /Fixture 2/);
  assert.deepEqual(after.definition, before.definition);
});

test("V3 hand: reconnect replaces a pending tool, new approval runs once and large output is session scoped", { timeout: 120000 }, async t => {
  const { owner, executor, enable, invoke, connectionId, attempts } = await team(t, true);
  const marker = name => join(executor.dataRoot, "..", name);
  await enable(true);
  const list = await invoke(owner, { action: "list" });
  assert.match(list.output, /executor/);
  const tools = await invoke(owner, { action: "list", server: "executor", limit: 50 });
  assert.match(tools.output, /hand_fixture/);
  const action = { action: "call", server: "executor", tool: "hand_fixture", args: {} };
  const large = await invoke(owner, action, { approve: async (old, side, sessionId) => {
    await writeFile(marker("replace"), "2");
    await side.call("hosts.reconnect", { connectionId });
    await until(async () => (await readFile(marker("version"), "utf8")) === "2" &&
      (await side.call("hosts.handList"))[0].toolsState === "ready", "replacement registration");
    const decide = requestId => side.call("approvals.decide", { sessionId, requestId, kind: "once" });
    await decide(old.requestId);
    const updated = await until(async () => (await side.call("approvals.list", { sessionId }))
      .find(p => p.requestId !== old.requestId), "new approval after replacing tool");
    assert.equal(updated.callId, old.callId);
    assert.ok(updated.handDigest && updated.handDigest !== old.handDigest);
    await assert.rejects(readFile(marker("executed")), { code: "ENOENT" });
    await decide(updated.requestId);
  } });
  assert.deepEqual(large.order, ["tool/call", "permission/asked", "permission/decided", "permission/asked", "permission/decided", "tool/result"]);
  assert.equal(large.result.status, "completed", large.result.summary);
  assert.equal(await readFile(marker("executed"), "utf8"), "2");
  const trace = (await attempts()).filter(s => s.includes(" hand.call "));
  assert.equal(trace.length, 2);
  assert.notEqual(trace[0], trace[1]);
  t.diagnostic(JSON.stringify(trace));
  const id = large.output.match(/out_[a-f0-9-]{36}_[A-Za-z0-9_-]+/)?.[0];
  assert.ok(id, "saved output announced to the model");
  const page = { action: "read_output", server: "executor", id, offset: 1, length: 4 };
  const same = { sessionId: large.sessionId };
  assert.match((await invoke(owner, page, same)).output, /😀/);
  assert.match((await invoke(owner, { ...page, offset: 5, length: 6 }, same)).output, /调用/);
  assert.equal((await invoke(owner, page)).result.status, "failed");
});

test("V3 hand: only the default member lends to the coordinator, keep A and cancel B once", { timeout: 120000 }, async t => {
  const f = await team(t);
  const { owner, executor, spaceId, agentId, coordinatorId } = f;
  const extra = await executor.value("agents.create", { name: "Agent Two" });
  const second = await until(async () => (await owner.value("agents.list", { scope: "imported" }))
    .find(a => a.server?.hostId === executor.hostId && a.id !== agentId), "second imported agent " + extra.id);
  await owner.value("spaces.addMember", { spaceId, agentId: second.id });
  assert.equal((await owner.call("spaces.setServerMode", { spaceId, agentId: second.id, mode: "hand" })).ok, false);
  assert.equal((await f.invoke(owner, read("executor"), { sessionId: coordinatorId })).result.status, "failed");
  const paused = f.pauseMember();
  const a = await f.send("first");
  const running = await paused;
  assert.equal(running.tools.some(tool => tool.function.name === "remote_hand"), false);
  const b = await f.send("second");
  await until(async () => {
    const { remote } = await f.member();
    return remote.queued === 1 && remote.running === 1;
  }, "one running, one queued");
  await owner.value("spaces.setServerMode", { spaceId, agentId, mode: "hand" });
  const notices = async () => (await f.coordinator()).filter(e => e.type === "agent/inbox/spliced" &&
    e.data.operation === "enqueue" && JSON.stringify(e.data).includes(b.callId));
  await until(async () => (await notices()).length, "role cancellation notification");
  running.end("A complete");
  await until(async () => (await f.results()).length, "A completes");
  assert.deepEqual((await f.results()).map(r => r.outcome), ["done"]);
  assert.deepEqual((await executor.journal(await f.session())).filter(e => e.type === "user/message").map(e => e.data.content), ["first"]);
  const detail = await owner.value("spaces.get", { spaceId });
  assert.equal(detail.members.find(m => m.agentId === second.id).serverMode, "agent");
  assert.equal((await f.invoke(owner, read("executor"), { sessionId: coordinatorId })).result.status, "completed");
  // Another Space can use the same connection, but its non-default member grants no hand access.
  const other = await owner.value("spaces.create", { name: "Other team", memberAgentIds: [second.id] });
  const denied = await f.invoke(owner, read("executor"), { sessionId: other.space.coordinator.sessionId });
  assert.equal(denied.result.failure.code, "SERVER_UNAVAILABLE");
  assert.equal((await notices()).length, 1);
  t.diagnostic(JSON.stringify({ running: a.callId, cancelled: b.callId, notifications: 1 }));
});
