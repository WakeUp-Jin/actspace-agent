import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, fork } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { Worker } from "node:worker_threads";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { HostAdmin, ServiceSettings } from "../../packages/host/agent-host/dist/index.js";
import { readHostOwner } from "../../packages/host/host-lock/dist/index.js";
import { HostClient } from "../../packages/client/client/dist/host/client.js";

const cli = resolve(process.env.ACTSPACE_HOST_TEST_CLI ?? "apps/cli/dist/cli.js");
const exec = promisify(execFile);
const desktopChildren = new WeakMap();

async function start(t, { root, mode, prepare, mock = true } = {}) {
  if (!root) {
    root = await realpath(await mkdtemp(join(tmpdir(), "actspace-desktop-child-")));
    // A test can restart this host more than once. A timed-out restart may
    // still own SQLite files when the first after-hook tries to remove them.
    const instances = [];
    desktopChildren.set(t, instances);
    t.after(async () => {
      for (const { child, exited } of instances) {
        if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
        await exited;
      }
      await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    });
  }
  const home = join(root, "data");
  const env = { ...process.env, HOME: root, USERPROFILE: root, ACTSPACE_HOME: home, ACTSPACE_DESKTOP_DATA_DIR: join(root, "app") };
  if (prepare) { await mkdir(home, { recursive: true }); await prepare(home, env); }
  t.signal.throwIfAborted();
  const execArgv = mode ? ["--import", new URL("./fixtures/service-startup.mjs", import.meta.url).href] : [];
  if (mode) env.ACTSPACE_TEST_STARTUP = mode;
  const child = fork(cli, ["host", "serve", "--desktop", "--replace", ...(mock ? ["--mock"] : []), "--config", join(home, "host.json")], { env, execArgv, silent: true });
  let logs = "";
  for (const pipe of [child.stdout, child.stderr]) pipe.on("data", bytes => { logs += bytes; });
  const exited = once(child, "exit");
  desktopChildren.get(t).push({ child, exited });
  const token = randomUUID();
  const message = once(child, "message").then(([value]) => value);
  child.send({ kind: "start", token });
  const lock = join(home, "host-admin", ".writer-lock");
  return { root, child, home, env, token, logs: () => logs, exited, message, lock };
}

async function authenticated(t, instance, state) {
  const ready = await Promise.race([instance.message, instance.exited.then(() => { throw new Error(instance.logs()); })]);
  assert.equal(ready.kind, "listening", JSON.stringify(ready) + instance.logs());
  assert.equal(ready.state, state, instance.logs());
  const socket = new WebSocket("ws://127.0.0.1:" + ready.port + "/rpc");
  await once(socket, "open");
  const client = new HostClient(socket, 10000, "other-client-version");
  t.after(() => client.close());
  await client.authenticate({ localToken: instance.token });
  assert.equal(client.hello.epoch, ready.epoch);
  return client;
}

test("timeout does not release a live writer's lease", { timeout: 15000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "actspace-stuck-service-"));
  const child = fork(new URL("./fixtures/stuck-service.mjs", import.meta.url), [], {
    env: { ...process.env, HOME: root, ACTSPACE_HOME: root, ACTSPACE_DESKTOP_DATA_DIR: join(root, "app") },
  });
  const exited = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
    await exited;
    await rm(root, { recursive: true, force: true });
  });
  const [reply] = await Promise.race([once(child, "message"), exited]);
  assert.equal(reply.kind, "timeout");
  assert.equal((await readHostOwner(root))?.pid, child.pid);
  const competitor = new HostAdmin(root, async () => ({}));
  await assert.rejects(competitor.open(), { code: "SESSION_WRITER_LOCKED" });
  assert.equal(child.exitCode, null);
  child.send("exit");
  assert.equal((await exited)[0], 0);
  await competitor.open();
  assert.equal(competitor.owner.pid, process.pid);
  await competitor.close();
});

test("disconnect after locking but before readiness", { timeout: 20000 }, async t => {
  const { child, home, lock, exited, message } = await start(t, { mode: "pause" });
  assert.equal((await Promise.race([message, exited])).kind, "inside-boot");
  assert.equal((await readHostOwner(home))?.pid, child.pid);
  child.disconnect();
  await exited;
  await assert.rejects(stat(lock), { code: "ENOENT" });
});

test("teardown stops a pending restart before removing its shared directory", { timeout: 30000 }, async t => {
  let pending;
  await t.test("leave the second child inside boot", async run => {
    const first = await start(run, { mode: "pause" });
    assert.equal((await Promise.race([first.message, first.exited])).kind, "inside-boot");
    first.child.disconnect();
    await first.exited;
    pending = await start(run, { root: first.root, mode: "pause" });
    assert.equal((await Promise.race([pending.message, pending.exited])).kind, "inside-boot");
  });
  assert.ok(pending.child.exitCode !== null || pending.child.signalCode !== null);
  await assert.rejects(stat(pending.root), { code: "ENOENT" });
});

test("the recovery inventory and CLI build version survive a failure importing the Runtime entry", { timeout: 20000 }, async t => {
  const service = await start(t, { mode: "runtime" });
  const client = await authenticated(t, service, "blocked");
  assert.equal(client.hello.programVersion, "integration-42");
  assert.equal((await client.call("plugins.getBundles")).hostRunning, false);
  service.child.disconnect();
  await service.exited;
  assert.doesNotMatch(service.logs(), /synthetic-private-marker/);
});

// Three complete launches including a real Git bundle on the Windows filesystem.
test("an import failure in Node tool ports still permits recovery and offline inspection", { timeout: process.platform === "win32" ? 90000 : 30000 }, async t => {
  const service = await start(t, { mode: "ports", prepare: async home => {
    const { ensureRepo, runGit } = await import("../../packages/harness-evolution/harness-repo/dist/index.js");
    const { repo } = await ensureRepo(home);
    const bundle = join(repo, "bundles/texts");
    await mkdir(join(bundle, "context"), { recursive: true });
    await writeFile(join(bundle, "package.json"), JSON.stringify({ name: "texts", version: "1", type: "module", description: "fixture" }));
    await writeFile(join(bundle, "patch.yml"), "[]\n");
    await writeFile(join(bundle, "context/system.md"), "---\nmode: append\n---\nFixture\n");
    await writeFile(join(repo, "harness.yml"), "bundles:\n  - texts\noverrides: []\n");
    await runGit(repo, ["add", "--", "bundles", "harness.yml"]);
    await runGit(repo, ["commit", "-m", "fixture"]);
  } });
  const client = await authenticated(t, service, "blocked");
  const status = await client.call("recovery.status");
  assert.equal(status.state, "blocked");
  const inventory = await client.call("plugins.getBundles");
  assert.equal(inventory.hostRunning, false);
  assert.equal(inventory.bundles.find(item => item.name === "texts")?.enabled, true);
  await client.call("recovery.disable", { expectedRevision: status.revision, bundle: "texts" });
  const inspect = async connection => (await connection.call("plugins.getBundles")).bundles.find(item => item.name === "texts");
  assert.equal((await inspect(client)).enabled, false);
  assert.equal(client.supports("plugins.setBundleEnabled"), false);
  service.child.disconnect();
  await service.exited;
  assert.doesNotMatch(JSON.stringify([status, inventory, service.logs()]), /synthetic-private-marker/);
  const normal = await start(t, { root: service.root });
  const live = await authenticated(t, normal, "ready");
  assert.equal((await inspect(live)).enabled, false);
  const { revision } = await live.call("recovery.status");
  const result = await live.call("plugins.setBundleEnabled", { bundle: "texts", enabled: true, expectedRevision: revision });
  assert.equal(result.application, "restart-required", JSON.stringify(result));
  assert.equal((await inspect(live)).enabled, true);
  normal.child.disconnect();
  await normal.exited;
  const restarted = await start(t, { root: service.root });
  const ready = await authenticated(t, restarted, "ready");
  assert.equal((await inspect(ready)).enabled, true);
  const disk = JSON.parse(await readFile(join(service.home, "service-settings.json"), "utf8"));
  assert.deepEqual(disk.disabledBundles, []);
  restarted.child.disconnect();
  await restarted.exited;
});

test("disable a broken plugin over the recovery gateway and restart with the same import fault", { timeout: 45000 }, async t => {
  const mode = "optional";
  const service = await start(t, { mode, prepare: async home => {
    const settings = await ServiceSettings.open(home, async () => {});
    await settings.commit(settings.revision, ["tools"], draft => { draft.settings.tools.plugins = { "english-learning": true }; });
    await settings.dispose();
  } });
  const client = await authenticated(t, service, "blocked");
  const status = await client.call("recovery.status");
  assert.equal(status.plugins.find(p => p.id === "english-learning").enabled, true);
  await client.call("recovery.disable", { expectedRevision: status.revision, pluginId: "english-learning" });
  assert.deepEqual(await client.call("host.restart", { epoch: client.hello.epoch }), { accepted: true, restart: "desktop" });
  await service.exited;
  assert.doesNotMatch(JSON.stringify([status, service.logs()]), /synthetic-private-marker/);
  const next = await start(t, { root: service.root, mode });
  const ready = await authenticated(t, next, "ready");
  assert.notEqual(ready.hello.epoch, client.hello.epoch);
  assert.equal((await ready.call("recovery.status")).plugins.find(p => p.id === "english-learning").loaded, false);
  assert.equal((await ready.call("plugins.getBundles")).hostRunning, true);
  next.child.disconnect();
  await next.exited;
});

async function configureDesktopModel(home, env, baseUrl) {
  const config = join(home, "host.json");
  const workspace = join(dirname(home), "workspace");
  await mkdir(workspace);
  await writeFile(config, JSON.stringify({ schemaVersion: 1, dataRoot: home, listen: { address: "127.0.0.1", port: 0 },
    allowedOrigins: [], workspaces: [{ id: "main", name: "Main", path: workspace }] }));
  await exec(process.execPath, [cli, "model", "add", "--config", config, "--provider", "fixture", "--type", "openai-completions",
    "--base-url", baseUrl, "--model", "fixture", "--key", "fixture-only"], { env });
}

test("desktop service forks a submitted upload into a separately owned downloadable artifact", { timeout: 30000 }, async t => {
  const service = await start(t, { prepare: async (home, env) => {
    await configureDesktopModel(home, env, "http://127.0.0.1:1");
  } });
  const client = await authenticated(t, service, "ready");
  const { sessionId } = await client.call("sessions.create", { workspaceId: "main" });
  const bytes = Buffer.from("fork fixture"), name = "附件.txt";
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const { id: uploadId } = await client.call("uploads.begin", { sessionId, name, size: bytes.length, sha256 });
  await client.call("uploads.write", { sessionId, uploadId, offset: 0, data: bytes.toString("base64"), sha256 });
  await client.call("uploads.finish", { sessionId, uploadId });
  await client.call("tasks.submit", { sessionId, submissionId: "with-file", content: "hello", uploadIds: [uploadId] });
  let state;
  for (let i = 0; i < 100; i++) {
    state = (await client.call("tasks.command", { sessionId, op: "snapshot" })).snapshot.runs[0]?.state;
    if (state === "completed" || state === "failed") break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(state, "completed", service.logs());
  const page = async id => (await client.call("sessions.page", { sessionId: id })).window.events;
  const parent = await page(sessionId);
  const newSessionId = randomUUID();
  await client.call("sessions.fork", { sessionId, newSessionId, boundarySeq: parent.at(-1).seq });
  const attachment = events => events.find(event => event.type === "user/message").data.content.find(block => block.type === "artifact").artifact.artifactId;
  assert.equal(attachment(parent), uploadId);
  const artifactId = attachment(await page(newSessionId));
  assert.notEqual(artifactId, uploadId);
  const child = { sessionId: newSessionId, artifactId };
  const info = await client.call("artifacts.describe", child);
  assert.equal(info.name, name);
  assert.equal(info.sha256, sha256);
  const chunk = await client.call("artifacts.read", { ...child, offset: 0, length: 100 });
  assert.deepEqual(Buffer.from(chunk.data, "base64"), bytes);
  await assert.rejects(client.call("artifacts.describe", { sessionId, artifactId }));
  assert.equal((await client.call("artifacts.describe", { sessionId, artifactId: uploadId })).name, name);
  service.child.disconnect();
  assert.equal((await service.exited)[0], 0, service.logs());
});

test("desktop records the selected connection when two relays offer the same model", { timeout: 90000 }, async t => {
  const service = await start(t, { mock: false });
  const client = await authenticated(t, service, "ready");
  const add = async label => {
    const { revision } = await client.call("settings.getV4");
    const saved = await client.call("modelConnections.create", {
      expectedRevision: revision, templateId: "custom", protocol: "openai-completions", label,
      baseUrl: "http://127.0.0.1:1/v1", apiKey: "fixture-only", models: [{ apiModel: "fixture-chat" }],
    });
    assert.equal(saved.ok, true, saved.error?.message);
    return saved.connectionId;
  };
  const a = await add("甲");
  const b = await add("乙");
  assert.notEqual(a, b);
  const { models } = await client.call("models.listUsable", { purpose: "chat" });
  const { sessionId } = await client.call("sessions.create", { workspaceId: "main" });
  const expected = [];
  for (const id of [a, b]) {
    const model = models.find(m => m.connectionId === id);
    assert.equal(model?.apiModel, "fixture-chat");
    await client.call("tasks.command", { sessionId, op: "configure", configuration: { model: model.key } });
    expected.push([model.key, id]);
  }
  service.child.disconnect();
  assert.equal((await service.exited)[0], 0, service.logs());
  const journal = await readFile(join(service.home, "sessions", sessionId, "journal.jsonl"), "utf8");
  const selections = journal.trim().split("\n").map(line => JSON.parse(line)).filter(event => event.type === "session/model-set");
  assert.deepEqual(selections.map(({ data }) => [data.selection.model, data.selection.connectionId]), expected);
});

test("desktop exposes browser tools to the Agent after opt-in and restart", { timeout: 90000 }, async t => {
  const { startAgentProvider } = await import("./fixtures/agent-provider.mjs");
  const { promise, resolve: received } = Promise.withResolvers();
  const provider = await startAgentProvider({ onRequest(_entry, body) {
    if (body.tools?.length) received(body.tools.map(tool => tool.function.name).filter(name => name.startsWith("browser_")));
  } });
  t.after(() => provider.close());
  const service = await start(t, { mock: false, prepare: async (home, env) => {
    await configureDesktopModel(home, env, provider.baseUrl);
    const settings = await ServiceSettings.open(home, async () => {});
    try {
      await settings.commit(settings.revision, ["tools"], draft => { draft.settings.tools.plugins = { "browser-tools": true }; });
    } finally { await settings.dispose(); }
    env.ABB_SUPPORT_DIR = join(home, "browser");
    env.ABB_CHROME_MANIFEST_PATH = join(home, "standalone.json");
  } });
  const client = await authenticated(t, service, "ready");
  const catalog = (await client.call("recovery.status")).plugins;
  assert.equal(catalog.find(row => row.id === "browser-tools")?.loaded, true);
  const { sessionId } = await client.call("sessions.create", { workspaceId: "main" });
  await client.call("tasks.submit", { sessionId, submissionId: "tools", content: "desktop tool inventory" });
  const names = await promise;
  assert.ok(names.includes("browser_help") && names.includes("browser_tabs"), JSON.stringify(names));
  assert.equal(new Set(names).size, 11);
  service.child.disconnect();
  assert.equal((await service.exited)[0], 0, service.logs());
});

test("parent disconnect during an active turn cancels the request before a new owner starts", { timeout: 45000 }, async t => {
  const provider = createServer();
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(() => { provider.closeAllConnections(); provider.close(); });
  const received = once(provider, "request");
  const service = await start(t, { mock: false, prepare: async (home, env) => {
    await configureDesktopModel(home, env, "http://127.0.0.1:" + provider.address().port + "/v1");
  } });
  const client = await authenticated(t, service, "ready");
  const { sessionId } = await client.call("sessions.create", { workspaceId: "main" });
  await client.call("tasks.submit", { sessionId, submissionId: "active", content: "wait" });
  const [request, response] = await received;
  request.resume();
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.write(": waiting\n\n");
  const closed = once(response, "close");
  assert.ok((await client.call("tasks.command", { sessionId, op: "snapshot" })).snapshot.runs.some(r => r.state === "running"));
  service.child.disconnect();
  await closed;
  assert.equal((await service.exited)[0], 0, service.logs());
  await assert.rejects(stat(service.lock), { code: "ENOENT" });
  const session = join(service.home, "sessions", sessionId);
  await assert.rejects(stat(join(session, ".writer-lock")), { code: "ENOENT" });
  const journal = (await readFile(join(session, "journal.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.ok(journal.some(event => event.type === "plugin/actspace.agent-service/run" &&
    event.data.op === "finish" && event.data.outcome === "interrupted"));
  const next = await start(t, { root: service.root, mock: false });
  const ready = await authenticated(t, next, "ready");
  const snapshot = (await ready.call("tasks.command", { sessionId, op: "snapshot" })).snapshot;
  assert.equal(snapshot.runs[0].state, "interrupted");
  assert.equal(snapshot.tasks.filter(task => task.submissionId === "active").length, 1);
  next.child.disconnect();
  await next.exited;
});

test("desktop IPC disconnect before readiness releases the directory", { timeout: 15000 }, async t => {
  const { child, lock, exited } = await start(t);
  child.disconnect();
  await exited;
  await assert.rejects(stat(lock), { code: "ENOENT" });
});

test("desktop owns the directory until its parent disconnects", { timeout: 30000 }, async t => {
  const { child, home, env, lock, exited, token, logs, message } = await start(t);
  const ready = await Promise.race([message, exited.then(() => { throw new Error(logs()); })]);
  assert.equal(ready.kind, "listening", JSON.stringify(ready) + logs());
  assert.equal(ready.address, "127.0.0.1");
  assert.equal(ready.owner.pid, child.pid);
  assert.equal(ready.owner.dataRoot, await realpath(home));
  assert.equal(ready.state, "ready", logs());
  assert.ok(!JSON.stringify([ready, child.spawnargs]).includes(token));
  const socket = new WebSocket("ws://127.0.0.1:" + ready.port + "/rpc");
  await once(socket, "open");
  const client = new HostClient(socket);
  t.after(() => client.close());
  const auth = await client.authenticate({ localToken: token });
  assert.equal(auth.token, undefined);
  assert.equal(client.hello.epoch, ready.epoch);
  // A Host and the main Harness share routes. Only the Host registers administration.
  assert.equal(client.hello.capabilities["models.listUsable"], 1);
  assert.deepEqual(await client.call("models.listUsable", { purpose: "chat" }), { models: [] });
  for (const flags of [["--persist"], ["--resume", "existing"]]) {
    await assert.rejects(exec(process.execPath, [cli, "run", "--input", "hello", "--mock", ...flags], { env }), /服务正在运行/);
  }
  for (const relative of ["harness/agent-migration.json", "plugins/subscription/state.json"]) {
    await assert.rejects(readFile(join(home, relative)), { code: "ENOENT" });
  }
  const recovery = await client.call("recovery.status");
  assert.equal(recovery.state, "ready");
  assert.ok(recovery.plugins.some(row => row.loaded));
  assert.equal(recovery.plugins.find(row => row.id === "agent-host")?.loaded, true);
  assert.equal(recovery.plugins.some(row => row.id === "desktop-app"), false);
  assert.equal(recovery.lastGoodRevision, recovery.revision);
  child.disconnect();
  const [code] = await exited;
  assert.equal(code, 0, logs());
  await assert.rejects(stat(lock), { code: "ENOENT" });
  assert.ok(!logs().includes(token));
});

test("service distribution runs the SQLite statistics worker and the plugin TypeScript compiler", { timeout: 15000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "actspace-service-assets-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = createRequire(createRequire(cli).resolve("@actspace/runtime"));
  const worker = new Worker(join(dirname(runtime.resolve("@actspace/stats-read-model")), "usage-read-model-worker.js"), { workerData: { dataRoot: root } });
  try {
    const response = once(worker, "message");
    worker.postMessage({ id: "sync", type: "sync", sources: [], catalog: [] });
    const [reply] = await response;
    assert.equal(reply.id, "sync");
    assert.equal(reply.ok, true, reply.error);
  } finally { await worker.terminate(); }
  const pluginManager = createRequire(runtime.resolve("@actspace/plugin-manager"));
  const ts = pluginManager("typescript");
  const result = ts.transpileModule("const x: number = 2", { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  assert.match(result.outputText, /const x = 2/);
});

for (const enabled of [false, true]) test(`computer-use desktop admission (enabled=${enabled})`, { timeout: 45000 }, async t => {
  const service = await start(t, { prepare: async (home, env) => {
    await configureDesktopModel(home, env, "http://127.0.0.1:1");
    const settings = await ServiceSettings.open(home, async () => {});
    await settings.commit(settings.revision, ["tools", "models"], ({ settings: { tools, models } }) => {
      if (enabled) tools.plugins = { "computer-use": true };
      models.overrides = { [models.taskBindings.defaultChat]: { input: ["text", "image"] } };
    });
    await settings.dispose();
  } });
  const client = await authenticated(t, service, "ready");
  const expected = process.platform === "darwin" && enabled;
  const registration = (await client.call("recovery.status")).plugins.find(plugin => plugin.id === "computer-use");
  assert.equal(registration.enabled, enabled);
  assert.equal(registration.loaded, expected);
  const { sessionId } = await client.call("sessions.create", { workspaceId: "main" });
  assert.equal(client.supports("computerUse.getState"), expected);
  for (const name of ["computerUse.permissions", "computerUse.resetApplications"])
    assert.equal(client.supports(name), process.platform === "darwin");
  for (const name of ["computerUse.applicationRequest", "computerUse.decideApplication"])
    assert.equal(client.supports(name), expected);
  if (expected) assert.equal((await client.call("computerUse.getState", { sessionId })).status, "idle");
  else await assert.rejects(client.call("computerUse.getState", { sessionId }));
  await assert.rejects(client.call("computerUse.resume", { sessionId, forged: true }));
  await client.call("tasks.submit", { sessionId, submissionId: "test", content: "hello" });
  let result;
  for (let i = 0; i < 120; i++) {
    result = (await client.call("tasks.command", { sessionId, op: "snapshot" })).snapshot.runs[0]?.state;
    if (["completed", "failed"].includes(result)) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(result, "completed", service.logs());
  const events = (await client.call("sessions.page", { sessionId })).window.events;
  const toolNames = events.find(event => event.type === "request/tools")?.data.tools.map(tool => tool.name);
  assert.ok(toolNames?.length);
  assert.equal(toolNames.includes("computer_use"), expected, JSON.stringify(toolNames) + service.logs());
  service.child.disconnect();
  assert.equal((await service.exited)[0], 0, service.logs());
});
