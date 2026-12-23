// The memory recorder against stand-ins for the desktop's processes: plain Node processes with an inspector.
// They show how the recorder follows processes that exit and come back. What it may ask a real process that
// is exiting differs from plain Node, and is covered with the real app by the native cases in platform.test.mjs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const MONITOR = resolve("scripts/diagnostics/heap-monitor/monitor.mjs");
const STAND_IN = resolve("scripts/test/fixtures/recorded-process.cjs");

async function recording(t) {
  const dir = await mkdtemp(join(tmpdir(), "heap-recorder-"));
  const children = [];
  t.after(async () => {
    for (const child of children) if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  // The recorder asks the main process about Electron's processes; the stand-in finds this module from its working directory.
  await mkdir(join(dir, "node_modules/electron"), { recursive: true });
  await writeFile(join(dir, "node_modules/electron/index.js"),
    "exports.app = { getAppMetrics: () => [{ pid: process.pid, type: 'Browser', cpu: { percentCPUUsage: 0 }, memory: { workingSetSize: 1, peakWorkingSetSize: 1 } }] };\n");
  const base = await consecutiveFreePorts(3);
  const out = join(dir, "run");
  const state = { log: "" };
  const collect = child => {
    children.push(child);
    for (const stream of [child.stdout, child.stderr]) stream?.setEncoding("utf8").on("data", text => { state.log += text; });
    child.closed = once(child, "close");
    return child;
  };
  /** A process with its inspector on `port`; resolves once it runs. */
  const standIn = async port => {
    const child = collect(spawn(process.execPath, [`--inspect=127.0.0.1:${port}`, STAND_IN], { cwd: dir, stdio: ["ignore", "ignore", "pipe", "ipc"] }));
    const [message] = await Promise.race([once(child, "message"), child.closed]);
    assert.equal(message, "ready", "The stand-in process did not start\n" + state.log);
    return child;
  };
  const record = () => collect(spawn(process.execPath, [MONITOR, out], {
    cwd: dir, env: { ...process.env, ACTSPACE_INSPECT_MAIN: String(base), ACTSPACE_INSPECT_SERVICE: String(base + 2) }, stdio: ["ignore", "pipe", "pipe"],
  }));
  const rows = async () => {
    const text = await readFile(join(out, "samples.jsonl"), "utf8").catch(() => "");
    // The recorder may be in the middle of writing the last line.
    return text.slice(0, text.lastIndexOf("\n") + 1).split("\n").filter(Boolean).map(line => JSON.parse(line));
  };
  /** Waits until the recorded rows satisfy `enough`. */
  const recorded = async (enough, what) => {
    for (const deadline = Date.now() + 20_000; Date.now() < deadline; await delay(100)) if (enough(await rows())) return;
    assert.fail(`The recorder did not record ${what}\n${state.log}`);
  };
  const samples = async file => JSON.parse(await readFile(join(out, file), "utf8")).samples.length;
  /** How the process ended, or "still running" after ten seconds. */
  const ended = child => Promise.race([child.closed, delay(10_000, "still running", { ref: false })]);
  return { base, state, standIn, record, rows, recorded, samples, ended };
}

test("a process still exits while the recorder is attached, and its last stretch of allocation samples is kept", async t => {
  const { base, state, standIn, record, recorded, samples, ended } = await recording(t);
  const app = await standIn(base);
  const recorder = record();
  await recorded(all => all.filter(row => row.main).length >= 2, "the main process");
  app.send("quit");
  // A process with a debugger attached waits for it to disconnect before it exits: the recorder has to let go.
  assert.deepEqual(await ended(app), [0, null], "The process did not exit while the recorder was attached\n" + state.log);
  assert.deepEqual(await ended(recorder), [0, null], "The recorder did not finish when the process exited\n" + state.log);
  assert.ok(await samples("main-001.heapprofile") > 0, "The last stretch has no allocation samples\n" + state.log);
});

test("the recorder keeps a service's samples when it exits, and goes on with the service that replaces it", async t => {
  const { base, state, standIn, record, rows, recorded, samples, ended } = await recording(t);
  const app = await standIn(base);
  const first = await standIn(base + 2);
  const recorder = record();
  await recorded(all => all.filter(row => row.service?.pid === first.pid).length >= 2, "the first service");
  first.send("quit");
  assert.deepEqual(await ended(first), [0, null], "The service did not exit while the recorder was attached\n" + state.log);
  const second = await standIn(base + 2);
  await recorded(all => all.filter(row => row.service?.pid === second.pid).length >= 2, "the service that replaced it");
  app.send("quit");
  assert.deepEqual(await ended(app), [0, null], "The main process did not exit cleanly\n" + state.log);
  assert.deepEqual(await ended(recorder), [0, null], "The recorder did not finish when the main process exited\n" + state.log);
  const last = (await rows()).findLast(row => row.service);
  assert.ok(last.service.rss > 0 && last.service.heapUsed > 0 && last.service.cpu >= 0 && last.serviceLagMs >= 0, JSON.stringify(last));
  // One stretch for each service: the first was about to exit when it was saved, the second was still running.
  assert.ok(await samples("service-001.heapprofile") > 0, "The first service has no allocation samples\n" + state.log);
  assert.ok(await samples("service-002.heapprofile") > 0, "The second service has no allocation samples\n" + state.log);
  second.send("quit");
  assert.deepEqual(await ended(second), [0, null], state.log);
});

test("the recorder no longer measures a process that has begun to exit, and still keeps its last stretch of allocation samples", async t => {
  const { base, state, standIn, record, rows, recorded, samples, ended } = await recording(t);
  const app = await standIn(base);
  const service = await standIn(base + 2);
  const recorder = record();
  await recorded(all => all.filter(row => row.service?.pid === service.pid).length >= 2, "the service");
  // A process that has begun to exit answers the recorder with null instead of a reading (probes.mjs).
  service.send("begin exit");
  await recorded(all => all.slice(-2).every(row => row.main && !row.service), "the main process without the service");
  const before = (await rows()).length;
  app.send("begin exit");
  // Time for four more samples, had the recorder gone on.
  await delay(2000);
  app.send("quit");
  assert.deepEqual(await ended(app), [0, null], "The main process did not exit while the recorder was attached\n" + state.log);
  assert.deepEqual(await ended(recorder), [0, null], "The recorder did not finish when the main process exited\n" + state.log);
  const all = await rows();
  assert.deepEqual(all.filter(row => !row.main), [], "The recorder wrote a sample without a reading of the main process\n" + state.log);
  // The sample that was on its way when the exit began, and the one after the count was taken.
  assert.ok(all.length <= before + 2, `The recorder took ${all.length - before} more samples of a main process that had begun to exit\n${state.log}`);
  assert.ok(await samples("main-001.heapprofile") > 0, "The main process has no allocation samples\n" + state.log);
  assert.ok(await samples("service-001.heapprofile") > 0, "The service has no allocation samples\n" + state.log);
  service.send("quit");
  assert.deepEqual(await ended(service), [0, null], state.log);
});

async function consecutiveFreePorts(count) {
  const free = port => new Promise(done => {
    const server = createServer();
    server.once("error", () => done(false));
    server.listen(port, "127.0.0.1", () => server.close(() => done(true)));
  });
  for (let base = 20_000 + Math.floor(Math.random() * 20_000); ; base += count) {
    if ((await Promise.all(Array.from({ length: count }, (_, index) => free(base + index)))).every(Boolean)) return base;
  }
}
