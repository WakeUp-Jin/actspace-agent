import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { Worker } from "node:worker_threads";
import { promisify } from "node:util";
import { HostClient } from "../../packages/client/client/dist/host/client.js";

const cli = resolve(process.env.ACTSPACE_HOST_TEST_CLI ?? "apps/cli/dist/cli.js");
const exec = promisify(execFile);

async function start(t) {
  const root = await mkdtemp(join(tmpdir(), "actspace-desktop-child-"));
  const home = join(root, "data");
  const env = { ...process.env, HOME: root, ACTSPACE_HOME: home, ACTSPACE_DESKTOP_DATA_DIR: join(root, "app") };
  const child = fork(cli, ["host", "serve", "--desktop", "--replace", "--mock", "--config", join(home, "host.json")], { env, silent: true });
  let logs = "";
  for (const pipe of [child.stdout, child.stderr]) pipe.on("data", bytes => { logs += bytes; });
  const exited = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
    await exited;
    await rm(root, { recursive: true, force: true });
  });
  const token = randomUUID();
  const message = once(child, "message").then(([value]) => value);
  child.send({ kind: "start", token });
  const lock = join(home, "host-admin", ".writer-lock");
  return { child, home, env, token, logs: () => logs, exited, message, lock };
}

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
  const recovery = await client.call("recovery.status");
  assert.equal(recovery.state, "ready");
  assert.ok(recovery.plugins.some(row => row.loaded));
  assert.equal(recovery.lastGoodRevision, recovery.revision);
  child.disconnect();
  const [code] = await exited;
  assert.equal(code, 0, logs());
  await assert.rejects(stat(lock), { code: "ENOENT" });
  assert.ok(!logs().includes(token));
});

test("service distribution runs the SQLite statistics worker and native esbuild", { timeout: 15000 }, async t => {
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
  const esbuild = runtime("esbuild");
  try {
    assert.match((await esbuild.transform("const x: number = 2", { loader: "ts" })).code, /const x = 2/);
  } finally { esbuild.stop(); }
});
