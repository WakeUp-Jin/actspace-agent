import assert from "node:assert/strict";
import { verifyMemberTools } from "./fixtures/member-model.mjs";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { projectChatWindow } from "../../packages/client/client/dist/sessions/chat.js";
import { desktopRemotePage } from "../../apps/desktop/dist-electron/main/remote-hosts/projection.js";
import { HostClient } from "../../packages/client/client/dist/host/client.js";
import { requestHostAdmin } from "../../packages/host/agent-host/dist/admin.js";
import { sessionFileLayout } from "../../packages/session/session-persistence-jsonl/dist/layout.js";
import { formatConnectionCode } from "../../packages/util/shared/dist/host-protocol/index.js";

const { WebSocket } = createRequire(resolve("packages/host/agent-host/package.json"))("ws");
const cli = resolve("apps/cli/dist/cli.js");
async function until(read, why) {
  const end = Date.now() + 30_000;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await sleep(30);
  }
  assert.fail("Timeout waiting for " + why);
}

// Both processes retain their own isolated roots and port across simulated crashes.
async function instance(root, name, modelPort, faults = false) {
  const home = join(root, name);
  const dataRoot = join(home, "data");
  const workspace = join(home, "workspace");
  const desktop = join(home, "desktop");
  const env = { ...process.env, HOME: home, ACTSPACE_HOME: dataRoot, ACTSPACE_DESKTOP_DATA_DIR: desktop };
  await Promise.all([dataRoot, desktop, workspace].map(dir => mkdir(dir, { recursive: true })));
  const config = join(home, "host.json");
  const configure = port => writeFile(config, JSON.stringify({ schemaVersion: 1, dataRoot, allowedOrigins: [],
    listen: { address: "127.0.0.1", port }, workspaces: [{ id: "main", name, path: workspace }] }));
  await configure(0);
  await promisify(execFile)(process.execPath, [cli, "model", "add", "--config", config, "--provider", "fixture",
    "--type", "openai-completions", "--base-url", `http://127.0.0.1:${modelPort}/v1`, "--model", "fixture", "--key", "fixture-only"], { env });
  let proc, client, exited, port, hostId;
  const pair = async () => (await requestHostAdmin(dataRoot, "pair")).code;
  return {
    workspace, pair, get port() { return port; }, get hostId() { return hostId; },
    async start() {
      const preload = faults ? ["--import", new URL("./fixtures/space-faults.mjs", import.meta.url).href] : [];
      proc = spawn(process.execPath, [...preload, cli, "host", "serve", "--config", config, ...(name === "owner" ? ["--mock"] : [])],
        { env, stdio: ["ignore", "pipe", "pipe"] });
      exited = once(proc, "exit");
      let stdout = "", stderr = "";
      proc.stdout.on("data", chunk => { stdout += chunk; });
      proc.stderr.on("data", chunk => { stderr += chunk; });
      const line = await until(() => {
        assert.equal(proc.exitCode, null, stderr);
        return stdout.split("\n").slice(0, -1).find(row => row.startsWith('{"hostId"'));
      }, name + " service");
      const info = JSON.parse(line);
      assert.equal(info.state, "ready", stderr);
      if (port) {
        assert.equal(info.port, port);
        assert.equal(info.hostId, hostId);
      } else {
        ({ port, hostId } = info);
        await configure(port);
      }
      const ws = new WebSocket(`ws://127.0.0.1:${port}/rpc`);
      await once(ws, "open");
      client = new HostClient(ws);
      await client.authenticate({ code: await pair(), name: "Restart fixture" });
    },
    async kill() {
      if (proc && proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
      await exited;
    },
    call: (method, params, targetHostId) => client.call(method, params, undefined, targetHostId && { targetHostId }),
    async value(method, params) {
      const result = await client.call(method, params);
      assert.equal(result.ok, true, method + ": " + JSON.stringify(result.error ?? result.message));
      return result.value;
    },
    async journal(id) {
      const { journalPath } = sessionFileLayout(dataRoot, id);
      return (await readFile(journalPath, "utf8")).split("\n").slice(0, -1).map(line => JSON.parse(line));
    },
  };
}

// Gate the tail of each answer in the test process. The caller can see prefix
// deltas while the executor is still waiting for the remainder of its stream.
async function provider(reply) {
  const streams = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const bytes of req) body += bytes;
    const { messages, tools } = JSON.parse(body);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const emit = (delta, finish_reason = null) => res.write("data: " + JSON.stringify({
      id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture",
      choices: [{ index: 0, delta, finish_reason }],
      ...(finish_reason ? { usage: { prompt_tokens: 8, completion_tokens: 5, total_tokens: 13 } } : {}),
    }) + "\n\n");
    const end = content => {
      emit({ content });
      emit({}, "stop");
      res.end("data: [DONE]\n\n");
    };
    if (!tools?.length) return end("auxiliary");
    if (reply) return reply({ streams, tools, messages, emit, end, finish: () => res.end("data: [DONE]\n\n") });
    const prefix = "回复前半段-" + streams.length;
    streams.push({ messages, prefix, end });
    emit({ role: "assistant", content: prefix });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { streams, port: server.address().port, close() { server.close(); server.closeAllConnections(); } };
}

async function fixture(t, faults = false, reply) {
  const root = await mkdtemp(join(tmpdir(), "space-restart-"));
  const model = await provider(reply);
  let owner, executor;
  t.after(async () => {
    await Promise.all([owner?.kill(), executor?.kill()]);
    model.close();
    await rm(root, { force: true, recursive: true });
  });
  owner = await instance(root, "owner", model.port, faults);
  executor = await instance(root, "executor", model.port);
  await Promise.all([owner.start(), executor.start()]);
  const { revision } = await owner.call("settings.getV4");
  const code = formatConnectionCode({ kind: "direct", host: "127.0.0.1", port: executor.port, code: await executor.pair() });
  const { id: connectionId } = await owner.call("hosts.addByCode", { code, expectedRevision: revision });
  const { id: agentId } = await until(async () => (await owner.value("agents.list", { scope: "imported" }))
    .find(a => a.server?.hostId === executor.hostId && a.runnable), "published default Agent");
  const { space, members } = await owner.value("spaces.create", { name: "Test team", memberAgentIds: [agentId] });
  const spaceId = space.id;
  assert.equal(members[0].sessionId, "");
  assert.equal(members[0].address.sessionId, undefined);
  const member = async () => (await owner.value("spaces.get", { spaceId })).members[0];
  const results = async () => (await owner.value("spaces.messages", { spaceId })).entries.filter(e => e.kind === "result");
  return {
    owner, executor, streams: model.streams, connectionId, member, results, spaceId, agentId,
    attempts: async () => (await readFile(join(root, "owner", "attempts"), "utf8")).trim().split("\n"),
    send: input => owner.value("spaces.sendMember", { spaceId, agentId, input, requestId: "request-" + input }),
    stream: index => until(() => model.streams[index], "model request " + index),
    session: () => until(async () => (await member()).address.sessionId, "remote session id"),
    coordinator: () => owner.journal(space.coordinator.sessionId),
  };
}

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
