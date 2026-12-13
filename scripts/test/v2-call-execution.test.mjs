import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createCoreCodecRegistry } from "../../packages/session/session-journal/dist/index.js";
import { SessionStore } from "../../packages/session/session-persistence/dist/index.js";
import { JsonlSessionStorage } from "../../packages/session/session-persistence-jsonl/dist/index.js";
import { TaskLedger, taskCodecs } from "../../packages/core/agent-service/dist/index.js";
import { createCallExecutor } from "../../packages/host/agent-host/dist/call-executor.js";

const binding = { hostId: "executor", agentId: "agt_main", pairingId: "pair", ownerHostId: "owner", memberId: "member", spaceId: "space" };

test("V2 carryover 3: a real journal stops after three continuations, regardless of a later busy queue", async t => {
  const dataRoot = await mkdtemp(join(tmpdir(), "call-restart-"));
  const registry = createCoreCodecRegistry();
  for (const codec of taskCodecs) registry.register(codec);
  const storage = new JsonlSessionStorage({ dataRoot, runtimeId: "tests", registry });
  const store = new SessionStore({ registry }, storage);
  const sessionId = "visit";
  let session;
  t.after(async () => {
    await session?.close();
    await storage.close();
    await rm(dataRoot, { recursive: true, force: true });
  });
  session = await store.create({ sessionId, createdAt: new Date().toISOString(), lineage: null,
    space: { spaceId: binding.spaceId, role: "worker", binding },
    createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } });
  let ledger = await TaskLedger.open(session);
  const stops = [];
  const executor = createCallExecutor({
    registry: { hostId: binding.hostId, resolve: () => async () => ({ ok: true, value: { id: binding.agentId, scope: "global", runnable: true } }) },
    application: {
      inspectSession: async () => ({ sessionId, throughJournalSeq: session.lastSeq, ownerAgentId: binding.agentId, space: session.header.space }),
      inspectSessionEventsAfter: async (_, seq) => ({ events: session.journal.eventsAfter(seq) }),
      taskCommand: async () => ({ snapshot: ledger.snapshot() }),
      abortRun: async (_, reason, id) => stops.push([reason, id]),
      updateSessionPermissionMode: async () => {},
      submitTask: async (_, id, content) => ledger.submit(id, content),
    },
    approvals: { list: () => [] },
  });
  const call = { callId: "original", target: { hostId: binding.hostId, agentId: binding.agentId }, binding,
    input: "first", sender: "boss", permissionMode: "default" };
  const taskId = await executor.submit(sessionId, call, "default");
  const harness = { harnessId: "main", generationId: "g", revision: 1 };
  for (let attempt = 0; attempt <= 3; attempt++) {
    const pending = ledger.snapshot().queue[0];
    assert.deepEqual(await executor.inspect(sessionId, call.callId), { taskId, state: "queued" });
    await ledger.start(pending, "r" + attempt, harness, {});
    assert.deepEqual(await executor.inspect(sessionId, call.callId), { taskId, state: "running" });
    if (attempt === 2) {
      await executor.cancel(sessionId, call.callId);
      assert.deepEqual(stops, [["call-cancel", pending]]);
    }
    // Lose the scheduler before it can commit a terminal event. Re-open the JSONL from disk.
    await session.close();
    session = await store.open(sessionId);
    ledger = await TaskLedger.open(session);
    await ledger.restart();
    assert.equal(await executor.submit(sessionId, call, "default"), taskId);
  }
  assert.equal(ledger.snapshot().tasks.length, 4);
  assert.equal(ledger.snapshot().queue.length, 0);
  const next = await ledger.submit("unrelated", "not your task", null, { resumeWhenIdle: true });
  await ledger.start(next.task.taskId, "later", harness, {});
  assert.equal(ledger.snapshot().paused, false);
  const status = await executor.inspect(sessionId, call.callId);
  assert.equal(status.state, "done");
  assert.equal(status.result.outcome, "interrupted");
  assert.equal(status.result.reply, "");
  await executor.cancel(sessionId, call.callId);
  assert.equal(stops.length, 1);
  assert.equal(ledger.snapshot().runs.at(-1).state, "running");
  assert.deepEqual(session.journal.events.filter(e => e.type === "user/message").map(e => e.data.content), ["first", "not your task"]);
  await ledger.finish("later", "completed");
  const stopped = await executor.submit(sessionId, { ...call, callId: "stop" }, "default");
  await ledger.start(stopped, "stopping", harness, {});
  await ledger.stop(stopped, "stopping");
  await session.close();
  session = await store.open(sessionId);
  ledger = await TaskLedger.open(session);
  await ledger.restart();
  assert.equal(ledger.snapshot().tasks.at(-1).state, "interrupted");
  assert.equal((await executor.inspect(sessionId, "stop")).result.outcome, "cancelled");
  const afterStop = await ledger.submit("fresh", "another call", null, { resumeWhenIdle: true });
  await ledger.start(afterStop.task.taskId, "afterStop", harness, {});
  assert.equal(ledger.snapshot().runs.at(-1).state, "running");
});

import { once } from "node:events";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { setTimeout as pause } from "node:timers/promises";
import { resolve } from "node:path";
import { requestHostAdmin } from "../../packages/host/agent-host/dist/admin.js";
import { sessionFileLayout } from "../../packages/session/session-persistence-jsonl/dist/layout.js";
import { formatConnectionCode } from "../../packages/util/shared/dist/host-protocol/index.js";
import { endpoint, waitForPeer } from "./fixtures/peer-loop.mjs";

async function launch(env, config) {
  const child = spawn(process.execPath, [resolve("apps/cli/dist/cli.js"), "host", "serve", "--config", config, "--mock"],
    { env, stdio: ["ignore", "pipe", "pipe"] });
  const exited = once(child, "exit");
  let stdout = "", stderr = "";
  child.stdout.on("data", bytes => { stdout += bytes; });
  child.stderr.on("data", bytes => { stderr += bytes; });
  const kill = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
  };
  try {
    for (let i = 0; i < 1000 && child.exitCode === null; i++) {
      const ready = stdout.split("\n").find(s => s.startsWith('{"hostId"'));
      if (ready) {
        const info = JSON.parse(ready);
        assert.equal(info.state, "ready", stderr);
        return { ...info, kill };
      }
      await pause(30);
    }
    throw Error("CLI failed to start: " + stderr);
  } catch (error) { await kill(); throw error; }
}

test("real peer services: bound Agent, usage, abort, crash recovery and exactly one terminal reply", { timeout: 120000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "v2-call-agent-"));
  const dataRoot = join(root, "executor", "home");
  const workspace = join(root, "executor", "workspace");
  const desktop = join(root, "executor", "desktop");
  const env = { ...process.env, ACTSPACE_HOME: dataRoot, ACTSPACE_DESKTOP_DATA_DIR: desktop, HOME: join(root, "executor") };
  await Promise.all([dataRoot, workspace, desktop].map(path => mkdir(path, { recursive: true })));
  const config = join(dataRoot, "host.json");
  const configure = port => writeFile(config, JSON.stringify({ schemaVersion: 1, dataRoot,
    listen: { address: "127.0.0.1", port }, allowedOrigins: [], workspaces: [{ id: "main", name: "Test", path: workspace }] }));
  const ownerRoot = join(root, "owner");
  let owner = await endpoint(ownerRoot);
  let server;
  t.after(async () => {
    await owner.close();
    await server?.kill();
    await rm(root, { recursive: true, force: true });
  });
  await configure(0);
  await promisify(execFile)(process.execPath, [resolve("apps/cli/dist/cli.js"), "model", "add", "--config", config,
    "--provider", "fixture", "--type", "openai-completions", "--base-url", "http://127.0.0.1:1", "--model", "test", "--key", "fixture-only"], { env });
  server = await launch(env, config);
  await configure(server.port);
  const { code } = await requestHostAdmin(dataRoot, "pair");
  const { id: pairingId } = await owner.user("hosts.addByCode", { expectedRevision: owner.settings.revision,
    code: formatConnectionCode({ kind: "direct", host: "127.0.0.1", port: server.port, code }) });
  let { calls } = owner.service;
  const connected = () => owner.service.peers.online().some(p => p.pairingId === pairingId && p.hostId === server.hostId);
  await waitForPeer(connected, "first connection");
  const member = { ...binding, pairingId, ownerHostId: owner.hostId, hostId: server.hostId };
  const posts = [], wakes = [];
  const delivery = { async post(id, receiver, record) { posts.push([id, receiver, record.callId, record.receipt.result.reply]); },
    async wake(id) { wakes.push(id); } };
  calls.setDelivery(delivery);
  const submit = callId => calls.submit({ binding: member, target: calls.address(member), callId,
    input: callId, sender: "coordinator", permissionMode: "full-access" }, ["coordinator"]);
  const receipt = id => calls.get(pairingId, id)?.receipt;
  const until = async (id, state) => {
    for (let n = 0; n < 500; n++) {
      await calls.flush();
      const current = receipt(id);
      if (current?.state === state) return current;
      if (current?.state === "done") break;
      await pause(5);
    }
    assert.fail("Expected " + state + ", got " + JSON.stringify(calls.get(pairingId, id)));
  };
  const first = await until(submit("first"), "done");
  assert.equal(first.result.outcome, "completed", JSON.stringify(first));
  const workDir = await realpath(workspace);
  assert.equal(first.workDir, workDir);
  assert.equal(calls.workDir(member), workDir);
  const address = { hostId: member.hostId, agentId: member.agentId, sessionId: first.sessionId };
  assert.deepEqual(await calls.ensure(member), { ...address, workDir });
  assert.deepEqual(calls.address(member), address);
  assert.deepEqual(first.result.address, address);
  const reply = "Mock ActSpace Agent response.";
  assert.equal(first.result.reply, reply);
  assert.ok(first.result.usage.requests >= 1);
  const { journalPath } = sessionFileLayout(dataRoot, first.sessionId);
  const journal = async () => (await readFile(journalPath, "utf8")).split("\n").slice(0, -1).map(line => JSON.parse(line));
  const initial = await journal();
  assert.deepEqual(initial[0].space.binding, member);
  assert.equal(initial.find(e => e.data?.op === "start").data.configuration.permissionMode, "default");
  await until(submit("cancel"), "running");
  calls.cancel(member, "cancel");
  assert.equal((await until("cancel", "done")).result.outcome, "cancelled");
  await until(submit("resume"), "running");
  await server.kill();
  await waitForPeer(() => !connected(), "server exit");
  server = await launch(env, config);
  assert.equal(server.hostId, member.hostId);
  await owner.service.remote.reconnect(pairingId);
  await waitForPeer(connected, "server restart");
  const resumed = await until("resume", "done");
  assert.equal(resumed.sessionId, first.sessionId);
  assert.equal(resumed.result.outcome, "completed", JSON.stringify(resumed));
  assert.equal(resumed.result.reply, reply);
  // Carryover 4. The caller goes away during a model request. Only the
  // executor is alive when the last assistant message reaches the journal.
  const request = await until(submit("caller-restart"), "running");
  const turn = async () => {
    const rows = await journal();
    const start = rows.findIndex(e => e.data?.op === "start" && e.data.taskId === request.taskId);
    return start < 0 ? [] : rows.slice(start);
  };
  await waitForPeer(async () => (await turn()).some(e => e.type === "request/header"), "model request");
  assert.equal((await turn()).some(e => e.type === "assistant/message"), false);
  await owner.close();
  await waitForPeer(async () => (await turn()).some(e => e.data?.op === "finish"), "offline reply");
  owner = await endpoint(ownerRoot);
  assert.equal(owner.hostId, member.ownerHostId);
  calls = owner.service.calls;
  assert.equal(calls.workDir(member), workDir);
  calls.setDelivery(delivery);
  await waitForPeer(connected, "caller restart");
  const received = await until("caller-restart", "done");
  assert.equal(received.taskId, request.taskId);
  assert.equal(received.result.reply, reply);
  assert.equal(received.result.outcome, "completed");
  await calls.flush();
  assert.equal((await turn()).filter(e => e.type === "assistant/message").length, 1);
  assert.deepEqual(posts.map(([, who, id, result]) => [who, id, result]),
    [["coordinator", "first", reply], ["coordinator", "resume", reply], ["coordinator", "caller-restart", reply]]);
  assert.deepEqual(wakes, posts.map(([id]) => id));
  const rows = await journal();
  assert.equal(rows.filter(e => e.data?.op === "restart").length, 1);
  assert.deepEqual(rows.filter(e => e.type === "user/message").map(e => e.data.content), ["first", "cancel", "resume", "caller-restart"]);
});
