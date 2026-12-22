import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, realpath, mkdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { DesktopService, DesktopRpc } from "../../apps/desktop/dist-electron/main/service.js";

test("desktop child authenticates, serves indexed reads and deltas, replaces its epoch and releases the writer", { timeout: 90000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "desktop-forward-")));
  const home = join(root, "data"), desktopRoot = join(root, "client"), entry = join(root, "mock.mjs");
  await mkdir(home); await mkdir(desktopRoot);
  const cli = pathToFileURL(resolve("apps/cli/dist/cli.js")).href;
  await writeFile(entry, 'process.argv.push("--mock"); process.exitCode = await (await import(' + JSON.stringify(cli) + ')).main();');
  const epochs = [], events = [];
  const service = new DesktopService({ home, desktopRoot, entry, version: "test",
    onEvent: event => events.push(event), onConnected: async hello => { epochs.push(hello.epoch); },
    onDisconnected() {}, onFailure: message => assert.fail(message) });
  const rpc = new DesktopRpc(service);
  const wait = async predicate => {
    for (let count = 0; count < 500; count++) { if (predicate()) return; await sleep(40); }
    assert.fail("Timed out waiting for service");
  };
  try {
    const config = join(home, "host.json"), workspace = join(root, "workspace");
    await mkdir(workspace);
    await writeFile(config, JSON.stringify({ schemaVersion: 1, dataRoot: home, listen: { address: "127.0.0.1", port: 0 }, allowedOrigins: [],
      workspaces: [{ id: "main", name: "Fixture", path: workspace }] }));
    await promisify(execFile)(process.execPath, [resolve("apps/cli/dist/cli.js"), "model", "add", "--config", config, "--provider", "fixture", "--type", "openai-completions",
      "--base-url", "http://127.0.0.1:1", "--model", "test", "--key", "fixture-only"], { env: { ...process.env, ACTSPACE_HOME: home, ACTSPACE_DESKTOP_DATA_DIR: desktopRoot } });
    await service.start();
    assert.equal(service.hello.state, "ready");
    assert.equal(service.hello.protocol, "actspace-host/2");
    const { sessionId } = await rpc.request("sessions.create", { workspaceId: "main", agentId: "agt_main" });
    await assert.rejects(rpc.request("sessions.page", { sessionId: "unknown-session" }), { kind: "NOT_FOUND", message: "Session not found" });
    const mode = (mode, expectedRevision) => rpc.request("sessions.update", { sessionId, patch: { mode, expectedRevision } });
    assert.equal((await mode("plan", 0)).agentModeRevision, 1);
    await assert.rejects(mode("chat", 0), { kind: "CONFLICT", message: "AGENT_MODE_CONFLICT" });
    assert.equal((await mode("agent", 1)).agentModeRevision, 2);
    const sub = await rpc.request("sessions.observe", { sessionId });
    assert.equal(sub.sourceEpoch, epochs[0]);
    const started = performance.now();
    const submission = await rpc.request("tasks.submit", { sessionId, content: "hello", submissionId: "one" });
    assert.equal(submission.task.submissionId, "one");
    await wait(() => events.some(e => e.value.kind === "live" || e.value.kind === "projection"));
    t.diagnostic("first delta ms " + Math.round(performance.now() - started));
    for (const [method, params] of [["sessions.browse", {}], ["sessions.panel", { sessionId, panel: "subagents" }]]) {
      const samples = [];
      for (let i = 0; i < 20; i++) {
        const start = performance.now();
        const value = await rpc.request(method, params);
        samples.push(performance.now() - start);
        if (method === "sessions.panel") assert.equal(value.sessionId, sessionId);
        else assert.ok(Array.isArray(value.items));
      }
      t.diagnostic(method + " loopback ms n=20 median=" + samples.sort((a,b) => a-b)[9].toFixed(2) + " p95=" + samples[18].toFixed(2));
    }
    await rpc.release("", sub);
    // Hit the actual client in-flight limit. The first release cannot reach the server.
    const { Observations } = await import("../../apps/desktop/dist-electron/main/remote-hosts/observations.js");
    const attempts = [];
    let observed, ready = false;
    const limited = new DesktopRpc({ async call(method, params) {
      try {
        const result = await service.call(method, params);
        if (method === "sessions.observe") observed = result.subscriptionId;
        if (method === "sessions.unobserve") attempts.push("released");
        return result;
      } catch (error) {
        if (method === "sessions.unobserve") attempts.push(error.kind);
        throw error;
      }
    } });
    const watches = new Observations(limited, { send() {}, approvals() { ready = true; }, invalidate() {}, child() {} });
    watches.online(epochs[0]);
    watches.select([sessionId]);
    await wait(() => ready);
    const burst = Array.from({ length: 32 }, () => rpc.request("hosts.list", {}));
    watches.select([]);
    await Promise.allSettled(burst);
    await wait(() => attempts.includes("released"));
    assert.equal(attempts[0], "LIMIT_EXCEEDED");
    const marker = events.length;
    await rpc.request("sessions.update", { sessionId, patch: { title: "after release" } });
    await sleep(250);
    assert.ok(observed);
    assert.equal(events.slice(marker).some(event => event.subscriptionId === observed), false);
    watches.offline();
    t.diagnostic("unsubscribe " + attempts.join(" -> "));
    // Exercise the same full read and projector used by Copy conversation.
    const { registerSessions } = await import("../../apps/desktop/dist-electron/main/remote-hosts/sessions.js");
    const { RemoteSessionCache } = await import("../../apps/desktop/dist-electron/main/remote-hosts/session-cache.js");
    const { projectChatWindow } = await import("../../packages/client/client/dist/sessions/index.js");
    const { desktopBridgeContract } = await import("../../packages/util/shared/dist/desktop-bridge/index.js");
    const handlers = new Map();
    registerSessions({ handle: (spec, fn) => handlers.set(spec.channel, fn) }, rpc, new RemoteSessionCache(rpc, desktopRoot));
    const read = name => handlers.get(desktopBridgeContract.sessions[name].channel)({ sessionId });
    for (let i = 0; i < 101; i++) await rpc.request("sessions.update", { sessionId, patch: { title: "long " + i } });
    const last = await read("getPage");
    assert.ok(last.window.beforeSeq > 0);
    const copy = await read("get");
    assert.equal(copy.window.beforeSeq, null);
    assert.equal(copy.throughJournalSeq, last.throughJournalSeq);
    assert.ok(copy.window.events.every((event, i, rows) => !i || event.seq > rows[i - 1].seq));
    const record = projectChatWindow(copy);
    assert.equal(record.events.filter(e => e.type === "user_message" && e.payload.content === "hello").length, 1);
    assert.ok(record.events.some(e => e.type === "assistant_message"));
    assert.match(JSON.stringify(record.messageBlocks), /hello/);
    t.diagnostic("copy " + last.window.events.length + " -> " + copy.window.events.length + " events with user and assistant");
    const listPage = handlers.get(desktopBridgeContract.sessions.listPage.channel);
    const search = "uniquevequery";
    for (let i = 0; i < 51; i++) await rpc.request("sessions.create", { workspaceId: "main", agentId: "agt_main", title: search + " " + i });
    let first;
    for (let i = 0; i < 100; i++) {
      first = await listPage({ search, limit: 50 });
      if (first.nextCursor) break;
      await sleep(100);
    }
    assert.equal(first.items.length, 50);
    assert.ok(first.nextCursor);
    const second = await listPage({ search, limit: 50, after: first.nextCursor });
    assert.equal(second.items.length, 1);
    assert.equal(new Set([...first.items, ...second.items].map(item => item.id)).size, 51);
    t.diagnostic("indexed search returned 50 + 1 distinct hits");
    // Session-owned tool output can exceed the 20 MiB composer upload limit.
    const { NodeArtifactStore } = await import("../../packages/host/agent-host/dist/node-ports/artifact-store.js");
    const { readChunks } = await import("../../apps/desktop/dist-electron/main/transfers.js");
    const bytes = Buffer.alloc(25 * 1024 * 1024);
    Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR9kAAAAASUVORK5CYII=", "base64").copy(bytes);
    const { artifactId } = await new NodeArtifactStore(home).create({
      bytes, mediaType: "image/png", owner: { sessionId, pluginId: "fixture", callId: "image", name: "fixture.png" },
    });
    const metadata = await rpc.request("artifacts.describe", { sessionId, artifactId });
    assert.equal(metadata.mediaType, "image/png");
    let chunks = 0;
    const image = await readChunks(metadata.size, bytes.length, (offset, length) => {
      chunks++;
      return rpc.request("artifacts.read", { sessionId, artifactId, offset, length });
    }, metadata.sha256);
    assert.equal(chunks, 100);
    assert.ok(image.equals(bytes));
    t.diagnostic("reassembled 25 MiB session PNG from 100 RPC chunks");
    const result = await rpc.request("host.restart", { epoch: epochs[0] });
    assert.equal(result.accepted, true);
    await wait(() => epochs.length > 1);
    assert.notEqual(epochs[1], epochs[0]);
    assert.equal((await rpc.request("tasks.lookup", { sessionId, submissionId: "one" })).task.taskId, submission.task.taskId);
  } finally {
    await service.stop();
    await rm(root, { recursive: true, force: true });
  }
  assert.equal(service.hello, undefined);
});

test("desktop keeps bootstrap pending on a busy launcher and retries only after a user choice", { timeout: 90000 }, async () => {
  const { acquireDesktopLauncher } = await import("../../packages/host/host-lock/dist/index.js");
  const root = await realpath(await mkdtemp(join(tmpdir(), "desktop-busy-")));
  const home = join(root, "测试 数据"), desktopRoot = join(root, "client"), entry = join(root, "mock.mjs");
  await mkdir(home); await mkdir(desktopRoot);
  const cli = pathToFileURL(resolve("apps/cli/dist/cli.js")).href;
  await writeFile(entry, 'process.argv.push("--mock"); process.exitCode = await (await import(' + JSON.stringify(cli) + ')).main();');
  const failures = [], epochs = [];
  const options = { home, desktopRoot, entry, version: "test", onEvent() {}, onDisconnected() {},
    onConnected: async hello => { epochs.push(hello.epoch); }, onFailure: message => failures.push(message) };
  const cancelled = new DesktopService({ ...options, retryBusyLauncher: async () => false });
  let owner = await acquireDesktopLauncher(home);
  let choices = 0;
  const service = new DesktopService({ ...options, retryBusyLauncher: async () => {
    assert.equal(epochs.length, 0);
    assert.ok(++choices <= 2);
    if (choices === 2) { await owner.dispose(); owner = undefined; }
    return true;
  } });
  try {
    await assert.rejects(cancelled.start(), /取消/);
    assert.deepEqual(failures, []);
    await service.start();
    assert.equal(choices, 2);
    assert.equal(epochs.length, 1);
    assert.equal(service.hello.state, "ready");
    assert.deepEqual(failures, []);
  } finally {
    await cancelled.stop(); await service.stop(); await owner?.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("desktop startup waits for a replacement child and a slow local handshake before releasing the renderer", { timeout: 90000 }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "desktop-retry-")));
  const entry = join(root, "slow.mjs");
  const marker = join(root, "launches");
  const cli = pathToFileURL(resolve("apps/cli/dist/cli.js")).href;
  await writeFile(entry, [
    'import { appendFileSync, statSync } from "node:fs";',
    'const marker = ' + JSON.stringify(marker) + ';',
    'appendFileSync(marker, "x");',
    'if (statSync(marker).size === 1) process.exit(1);',
    'const send = process.send.bind(process);',
    'process.send = (message, ...args) => {',
    '  const sent = send(message, ...args);',
    '  if (message?.kind === "listening") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 6500);',
    '  return sent;',
    '};',
    'process.argv.push("--mock");',
    'process.exitCode = await (await import(' + JSON.stringify(cli) + ')).main();',
  ].join("\n"));
  const home = join(root, "data"), desktopRoot = join(root, "client");
  await mkdir(home); await mkdir(desktopRoot);
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  await writeFile(join(home, "host.json"), JSON.stringify({ schemaVersion: 1, dataRoot: home,
    listen: { address: "127.0.0.1", port: 0 }, allowedOrigins: [], workspaces: [{ id: "main", name: "Fixture", path: workspace }] }));
  const failures = [];
  let observed = false;
  const service = new DesktopService({ home, desktopRoot, entry, version: "test",
    onEvent() {}, onConnected: async () => { await service.call("host.observe", {}); observed = true; },
    onDisconnected() {}, onFailure: message => failures.push(message) });
  try {
    await service.start();
    assert.equal(observed, true);
    assert.equal(service.hello?.state, "ready");
    assert.deepEqual(failures, []);
    assert.equal(await readFile(marker, "utf8"), "xx");
  } finally {
    await service.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("desktop leaves retries paused after three failures and restores the same window on manual reconnect", { timeout: 130000 }, async () => {
  const { requestHostAdmin } = await import("../../packages/host/agent-host/dist/admin.js");
  const root = await realpath(await mkdtemp(join(tmpdir(), "desktop-reconnect-")));
  const home = join(root, "data"), desktopRoot = join(root, "client"), workspace = join(root, "workspace");
  await Promise.all([home, desktopRoot, workspace].map(path => mkdir(path)));
  await writeFile(join(home, "host.json"), JSON.stringify({ schemaVersion: 1, dataRoot: home,
    listen: { address: "127.0.0.1", port: 0 }, allowedOrigins: [], workspaces: [{ id: "main", name: "Fixture", path: workspace }] }));
  const entry = join(root, "retry.mjs"), marker = join(root, "launches");
  const cli = pathToFileURL(resolve("apps/cli/dist/cli.js")).href;
  await writeFile(entry, [
    'import { appendFileSync, existsSync, statSync } from "node:fs";',
    'const marker = ' + JSON.stringify(marker) + ';',
    'appendFileSync(marker, "x");',
    'const attempt = statSync(marker).size;',
    'if (attempt > 1 && attempt < 5) process.exit(1);',
    'if (attempt === 5) await new Promise(() => {',
    '  process.once("message", () => {',
    '    process.send({ kind: "failed", failure: { message: "startup failed" } });',
    '    setInterval(() => { if (existsSync(marker + ".exit")) process.exit(0); }, 50);',
    '  });',
    '});',
    'process.argv.push("--mock");',
    'process.exitCode = await (await import(' + JSON.stringify(cli) + ')).main();',
  ].join("\n"));
  const notices = [], failures = [], epochs = [];
  const service = new DesktopService({ home, desktopRoot, entry, version: "test",
    onEvent() {}, onDisconnected() {}, onFailure: message => failures.push(message),
    onLocalServiceNotice: value => notices.push(value),
    onConnected: async hello => { await service.call("host.observe", {}); epochs.push(hello.epoch); } });
  try {
    await service.start();
    await requestHostAdmin(home, "stop");
    for (let i = 0; i < 400 && !failures.length && notices.at(-1) !== "unavailable"; i++) await sleep(50);
    assert.deepEqual(failures, []);
    assert.deepEqual(notices, ["reconnecting", "unavailable"]);
    assert.equal(service.localServiceNotice, "unavailable");
    assert.equal(await readFile(marker, "utf8"), "xxxx");
    service.retryLocalService();
    service.retryLocalService();
    assert.equal(service.localServiceNotice, "reconnecting");
    for (let i = 0; i < 700 && service.localServiceNotice !== "waiting-for-exit"; i++) await sleep(50);
    assert.equal(service.localServiceNotice, "waiting-for-exit");
    service.retryLocalService();
    assert.equal(service.localServiceNotice, "waiting-for-exit");
    assert.equal(await readFile(marker, "utf8"), "xxxxx");
    await writeFile(marker + ".exit", "");
    for (let i = 0; i < 200 && service.localServiceNotice !== "unavailable"; i++) await sleep(50);
    assert.equal(service.localServiceNotice, "unavailable");
    service.retryLocalService();
    for (let i = 0; i < 800 && service.localServiceNotice; i++) await sleep(50);
    assert.equal(service.hello?.state, "ready");
    assert.equal(epochs.length, 2);
    assert.notEqual(epochs[0], epochs[1]);
    assert.deepEqual(notices, ["reconnecting", "unavailable", "reconnecting", "waiting-for-exit", "unavailable", "reconnecting", null]);
    service.retryLocalService();
    assert.equal(await readFile(marker, "utf8"), "xxxxxx");
    assert.deepEqual(failures, []);
  } finally {
    await writeFile(marker + ".exit", "");
    await service.stop();
    await rm(root, { recursive: true, force: true });
  }
  assert.equal(notices.length, 7);
});

test("desktop startup reports one terminal failure after exhausting the local retries", { timeout: 30000 }, async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "desktop-exit-")));
  const entry = join(home, "exit.mjs");
  await writeFile(entry, 'process.once("message", () => process.exit(1));');
  const failures = [];
  const service = new DesktopService({ home, desktopRoot: home, entry, version: "test",
    onEvent() {}, onConnected: async () => {}, onDisconnected() {}, onFailure: message => failures.push(message) });
  try {
    await assert.rejects(service.start(), /就绪前退出/);
    assert.deepEqual(failures, ["服务在就绪前退出"]);
    assert.equal(service.hello, undefined);
  } finally {
    await service.stop();
    await rm(home, { recursive: true, force: true });
  }
});

test("desktop startup reports a failed child that stays alive without launching a second writer", { timeout: 40000 }, async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "desktop-failed-")));
  const entry = join(home, "stuck.mjs");
  const marker = join(home, "exit");
  const launches = join(home, "launches");
  await writeFile(entry, [
    'import { appendFileSync, existsSync } from "node:fs";',
    'appendFileSync(' + JSON.stringify(launches) + ', "x");',
    'process.once("message", () => {',
    '  process.send({ kind: "failed", failure: { message: "startup failed" } });',
    '  setInterval(() => { if (existsSync(' + JSON.stringify(marker) + ')) process.exit(0); }, 50);',
    '});',
  ].join("\n"));
  const failures = [];
  const service = new DesktopService({ home, desktopRoot: home, entry, version: "test",
    onEvent() {}, onConnected: async () => {}, onDisconnected() {}, onFailure: message => failures.push(message) });
  const startup = service.start().then(() => "ready", error => error.message);
  const cancel = new AbortController();
  try {
    const result = await Promise.race([startup, sleep(25000, "timed out", { signal: cancel.signal })]);
    assert.match(result, /未退出/);
    assert.deepEqual(failures, [result]);
    assert.equal(await readFile(launches, "utf8"), "x");
  } finally {
    cancel.abort();
    await writeFile(marker, "exit");
    await service.stop();
    await rm(home, { recursive: true, force: true });
  }
});

test("a stalled child and shell have one quit origin and independent 15 and 35 second deadlines", { timeout: 65000 }, async t => {
  const { quitDesktop } = await import("../../apps/desktop/dist-electron/main/main-lifecycle.js");
  const admin = pathToFileURL(resolve("packages/host/agent-host/dist/admin.js")).href;
  const { readHostOwner } = await import("../../packages/host/host-lock/dist/index.js");
  const home = await realpath(await mkdtemp(join(tmpdir(), "quit-deadlines-")));
  const entry = join(home, "stalled.mjs");
  await writeFile(entry, [
    'import { HostAdmin } from ' + JSON.stringify(admin) + ';',
    'process.once("message", async () => {',
    '  const admin = new HostAdmin(process.env.ACTSPACE_HOME, async () => ({}), { launch: "desktop" });',
    '  await admin.open();',
    '  setInterval(() => {}, 1000);',
    '});',
  ].join("\n"));
  const service = new DesktopService({ home, desktopRoot: home, entry, version: "test",
    onEvent() {}, onConnected: async () => {}, onDisconnected() {}, onFailure: message => assert.fail(message) });
  const startup = service.start().then(() => "ready", error => error.message);
  try {
    let owner;
    // The child takes the lock in two steps: the directory, then owner.json. A poll that lands
    // between them gets a conflict, which here only means the owner is not readable yet.
    const notYet = error => { if (error.code !== "SESSION_WRITER_LOCKED") throw error; };
    for (let attempt = 0; attempt < 200 && !owner; attempt++) { await sleep(50); owner = await readHostOwner(home).catch(notYet); }
    assert.equal(owner?.launch, "desktop");
    const start = performance.now();
    let stopped;
    const code = await new Promise(resolveExit => quitDesktop(origin => [
      ["notify", () => sleep(500)],
      ["stop", async () => { await service.stop(origin); stopped = performance.now() - start; }],
      ["stalled cleanup", () => new Promise(() => {})],
    ], () => {}, resolveExit));
    const finished = performance.now() - start;
    t.diagnostic("quit origin to verified child exit " + Math.round(stopped) + " ms, app exit callback " + Math.round(finished) + " ms");
    assert.equal(code, 1);
    assert.ok(stopped >= 14900 && stopped < 19000);
    assert.ok(finished >= 34900 && finished < 39500);
    assert.match(await startup, /就绪前退出/);
  } finally {
    await service.stop();
    await rm(home, { recursive: true, force: true });
  }
});
