// Plan T3.13: every Host entry, copied into a bundle without changing a line, waits for a restart, and a real Host
// process (`actspace host serve`) starts with it at level `pending`, promotes it, runs a turn and exits cleanly.
// A failure here is a coupling to fix (plan P1), never an entry to leave out.
import { realpathSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { createServer } from 'node:net';

const require = createRequire(realpathSync(resolve('packages/host/agent-host/package.json')));
const { WebSocket } = require('ws');
const exec = promisify(execFile);
const cli = resolve('apps/cli/dist/cli.js');
const runtime = await import(pathToFileURL(resolve('packages/core/runtime/dist/index.js')).href);
const { writeAgentRecord } = await import(pathToFileURL(resolve('packages/space/roster/dist/index.js')).href);

const HOST_ENTRIES = runtime.PLUGIN_CATALOG.filter(entry => entry.loaders.includes('host')).map(entry => entry.id);

const temps = [];
async function temp(prefix) { const dir = await mkdtemp(join(tmpdir(), prefix)); temps.push(dir); return dir; }
test.after(async () => { await Promise.all(temps.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

/**
 * Starts the edit `bundle` with copies of `copy` on a fresh data root, as the Agent would (the real `PluginEdits` on a
 * booted built-in runtime, approval granted), and submits it. Host entries wait for a restart, so this leaves `pending`.
 * Without `agentId` it is an edit of the base (the engine path the Host's own edits use; a base Session's edits grow an Agent instead,
 * which the process tests in plugin-edit-process.test.mjs cover); with it, an edit of that Agent's harness.
 */
async function preparePending({ dataRoot, workspace, bundle, copy, mutate, application = 'restart-required', agentId }) {
  const host = { hostKind: 'cli-run', capabilityCeiling: ['filesystem.read', 'filesystem.write', 'network', 'approval', 'credential', 'process'], runtimeContract: 'actspace.runtime.v2', invocationId: `prepare-${bundle}` };
  const env = { workspaceRoot: workspace, hostCapabilities: new Set(host.capabilityCeiling), capabilitySet: { ids: host.capabilityCeiling, has: () => true, get: () => ({}) }, createArtifact: async () => { throw new Error('unused'); } };
  const ports = Object.fromEntries(['web-tools', 'image-generation', 'image-inspection'].map(id => [`actspace.host.tools.${id}`, { createPorts: () => ({}) }]));
  const profile = await runtime.bootProfileRuntime({ host, dataRoot, toolEnvironment: env, composition: runtime.createProfileComposition(runtime.RUNTIME_PROFILE_IDS.headless, host), harnessStats: false,
    hostServices: runtime.createRuntimeHostServices({ descriptor: host, dataRoot, workspaceRoot: workspace, toolEnvironment: env, services: {
      ...ports, 'actspace.host.llm': { credentials: { resolve: async () => ({}) }, routes: [{ routeId: 'test', providerId: 'test', modelPattern: '*', credentialRef: 'test', defaults: {}, adapter: { adapterVersion: 'test', dispatch: async () => { throw new Error('No model calls while preparing.'); } } }] },
    } }),
    cordis: { configPath: runtime.runtimeCordisConfigPath(), admission: await runtime.inspectCordisAdmission() },
    launch: { level: 'builtin', refreshed: true },
  });
  try {
    const edits = runtime.createPluginEdits(profile.context.get('agent.runtime'), { approve: async () => ({ approved: true }) });
    await edits.open();
    try {
      const scope = agentId ? { agentId } : {};
      const purpose = `原样复制 ${copy.join('、')}`;
      const { record, repo } = await edits.start({ name: bundle, purpose, sessionId: 'roundtrip', ...scope });
      await exec('git', ['-C', repo, 'worktree', 'add', '-b', record.branch, record.worktree, 'main']);
      await edits.copy({ name: bundle, copy, bundle }, scope);
      if (mutate) await mutate(join(record.worktree, 'bundles', bundle));
      await exec('git', ['-C', record.worktree, 'add', '-A']);
      await exec('git', ['-C', record.worktree, 'commit', '-m', purpose]);
      const submitted = await edits.submit(bundle, purpose, {}, {}, scope);
      assert.equal(submitted.application, application, JSON.stringify(submitted, null, 2));
      return record;
    } finally { await edits.close(); }
  } finally { await profile.shutdown(); runtime.resetRuntimeProcessGuardForTest(); }
}

function client(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/rpc`); let next = 1;
  const pending = new Map();
  ws.on('message', bytes => { const value = JSON.parse(String(bytes)); const entry = pending.get(value.id); if (!entry) return; pending.delete(value.id); value.error ? entry.reject(new Error(JSON.stringify(value.error))) : entry.resolve(value.result); });
  return { ws, async call(method, params = {}) { if (ws.readyState === 0) await once(ws, 'open'); const id = next++; return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params })); }); } };
}

async function freePort() {
  const reservation = createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const { port } = reservation.address(); await new Promise(resolve => reservation.close(resolve)); return port;
}

/** Starts `actspace host serve --mock` on `dataRoot`, runs one turn in a new Session (of the Agent `agentId`, which has to be in the roster; else a base Session), stops it (which closes the Session). Returns its stderr. */
async function hostTurn({ dataRoot, workspace, agentId }) {
  const config = join(dataRoot, 'host.json'); const port = await freePort();
  const env = { ...process.env };
  await writeFile(config, JSON.stringify({ schemaVersion: 1, dataRoot, listen: { address: '127.0.0.1', port }, allowedOrigins: [], workspaces: [{ id: 'main', name: 'Fixture', path: workspace }]}));
  await exec(process.execPath, [cli, "model", "add", "--config", config, "--provider", "fixture", "--type", "openai-completions", "--base-url", 'http://127.0.0.1:1', "--model", "test", "--key", "fixture-only"]);
  const host = spawn(process.execPath, [cli, 'host', 'serve', '--config', config, '--mock'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '', error = ''; host.stderr.on('data', bytes => { error += bytes; });
  try {
    await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error(`Host start timed out ${error}`)), 60_000); host.stdout.on('data', bytes => { output += bytes; if (output.includes('hostId')) { clearTimeout(timer); resolve(); } }); host.once('exit', code => { clearTimeout(timer); reject(new Error(`Host exited ${code}: ${error}`)); }); });
    const management = async command => JSON.parse((await exec(process.execPath, [cli, 'host', command, '--config', config], { env })).stdout);
    const rpc = client(port); const code = await management('pair'); await rpc.call('host.hello', { protocol: "actspace-host/2", programVersion: "test", capabilities: {} }); await rpc.call('auth.pair', { code: code.code, name: 'Roundtrip' });
    const status = await rpc.call('recovery.status');
    assert.equal(status.state, 'ready', JSON.stringify({ diagnostics: status.diagnostics, error, fallbacks: (await approvedState(dataRoot)).fallbacks }));
    const session = await rpc.call('sessions.create', { workspaceId: 'main', ...(agentId ? { agentId } : {}) });
    await rpc.call('tasks.submit', { sessionId: session.sessionId, submissionId: 'one', content: 'hello' });
    let snapshot;
    for (let i = 0; i < 200; i++) { snapshot = (await rpc.call('tasks.command', { sessionId: session.sessionId, op: 'snapshot' })).snapshot; if (snapshot.runs[0]?.state === 'completed') break; await new Promise(resolve => setTimeout(resolve, 50)); }
    assert.equal(snapshot.runs[0]?.state, 'completed', error);
    assert.equal(snapshot.runs[0].result.finalText, 'Mock ActSpace Agent response.');
    rpc.ws.close(); await once(rpc.ws, 'close');
    const exited = once(host, 'exit'); await management('stop'); const [exitCode] = await exited; assert.equal(exitCode, 0, error);
    return error;
  } finally { if (host.exitCode === null) { const exited = once(host, 'exit'); host.kill('SIGKILL'); await exited; } }
}

async function fixture(name) {
  const root = await temp(`actspace-host-rt-${name}-`);
  const dataRoot = join(root, 'data'), workspace = join(root, 'workspace');
  await Promise.all([mkdir(dataRoot), mkdir(workspace)]);
  return { dataRoot, workspace };
}
const approvedState = async (dataRoot, agentId) => JSON.parse(await readFile(agentId ? join(dataRoot, 'harness', 'state', 'agents', agentId, 'approved.json') : join(dataRoot, 'harness', 'state', 'approved.json'), 'utf8').catch(error => { if (error.code === 'ENOENT') return '{"fallbacks":[]}'; throw error; }));

const MOVED_TO_HARNESS = ['session-checkpoint-policy', 'todo-projection', 'side-chat', 'harness-engineer-prompt'];
test('the catalog lists 32 Host entries without desktop-app or the rows moved into the Harness', () => {
  assert.equal(HOST_ENTRIES.length, 32, HOST_ENTRIES.join(', '));
  assert.equal(HOST_ENTRIES.includes('desktop-app'), false);
  for (const id of ['settings', 'connections', 'workspace']) assert.equal(HOST_ENTRIES.includes(id), true, id);
  for (const id of MOVED_TO_HARNESS) assert.equal(HOST_ENTRIES.includes(id), false, id);
});
// Rows both sides carry change in the Harness copy only (the Host's own copy stays built-in), so a copy of one is an edit of an
// Agent's harness. The Agent's session then starts that harness from the Agent's approved selection; the base never changes
// (the base Host stays at builtin: no "Harness started at level" line, and nothing in the base's approved state).
const BOTH_SIDES = ['llm-service', 'context-texts'];
for (const id of HOST_ENTRIES.filter(id => BOTH_SIDES.includes(id))) {
  test(`${id}: a copy is an edit of an Agent's harness: applied in place, and the Agent's next session starts it from its approved selection`, { timeout: 180_000 }, async () => {
    const t = await fixture(id); const bundle = `rt-${id}`;
    const agentId = 'agt_roundtrip';
    await writeAgentRecord(t.dataRoot, { id: agentId, name: '往返测试', description: '进程级测试用的 Agent', origin: 'user' });
    await preparePending({ ...t, bundle, copy: [id], application: 'applied', agentId });
    const before = await approvedState(t.dataRoot, agentId);
    assert.equal(before.approved?.bundles?.[bundle] !== undefined, true, JSON.stringify(before));
    assert.equal(before.lastGood, undefined, 'nothing has started it yet');
    const stderr = await hostTurn({ ...t, agentId });
    assert.doesNotMatch(stderr, /did not start/, stderr);
    // The Agent's harness started at level approved: that records it as last good, with no fallback and nothing pending.
    const state = await approvedState(t.dataRoot, agentId);
    assert.equal(state.pending, undefined);
    assert.equal(state.lastGood?.bundles?.[bundle] !== undefined, true, JSON.stringify(state));
    assert.deepEqual(state.fallbacks, []);
    // The base was never touched: the Host started at builtin.
    assert.doesNotMatch(stderr, /Harness started at level/, stderr);
    assert.equal((await approvedState(t.dataRoot)).approved, undefined);
  });
}

for (const id of HOST_ENTRIES.filter(id => !BOTH_SIDES.includes(id))) {
  test(`${id}: a copy waiting for a restart starts the Host at pending, is promoted, and a turn runs`, { timeout: 180_000 }, async () => {
    const t = await fixture(id); const bundle = `rt-${id}`;
    await preparePending({ ...t, bundle, copy: [id] });
    const stderr = await hostTurn(t);
    assert.match(stderr, /Harness started at level pending/, stderr);
    assert.doesNotMatch(stderr, /did not start/, stderr);
    const state = await approvedState(t.dataRoot);
    assert.equal(state.pending, undefined);
    assert.equal(state.approved?.bundles?.[bundle] !== undefined, true, JSON.stringify(state));
  });
}

test('all Host entries replaced at once: the Host starts at pending and a turn runs', { timeout: 300_000 }, async () => {
  const t = await fixture('all');
  await preparePending({ ...t, bundle: 'rt-host-all', copy: HOST_ENTRIES });
  const stderr = await hostTurn(t);
  assert.match(stderr, /Harness started at level pending/, stderr);
  assert.equal((await approvedState(t.dataRoot)).pending, undefined);
});

test('a copy whose apply throws: the Host falls back a level, stays usable, and the edit is restart-failed', { timeout: 180_000 }, async () => {
  const t = await fixture('broken');
  const bundle = 'rt-broken-stats-read-model';
  await preparePending({ ...t, bundle, copy: ['stats-read-model'], mutate: async root => {
    const file = join(root, 'plugins/stats-read-model/src/plugin.ts');
    const source = await readFile(file, 'utf8');
    // side-chat now lives in each Harness, so the Host-copy fallback is exercised on a Host-only row.
    const head = 'export function apply(ctx: CordisContext): void {';
    assert.ok(source.includes(head), 'stats-read-model apply signature changed; update this test');
    await writeFile(file, source.replace(head, `${head}\n  if (Date.now() > 0) throw new Error("roundtrip: broken copy of stats-read-model");`));
  } });
  const stderr = await hostTurn(t);
  assert.match(stderr, /Harness startup fell back to an earlier selection/, stderr);
  assert.doesNotMatch(stderr, /roundtrip: broken copy of stats-read-model/);
  const state = await approvedState(t.dataRoot);
  assert.equal(state.pending, undefined);
  const edit = JSON.parse(await readFile(join(t.dataRoot, 'harness', 'state', 'edits', `${bundle}.json`), 'utf8'));
  assert.equal(edit.status, 'restart-failed');
  assert.equal(edit.failure.stage, 'restart-load');
  assert.match(edit.failure.message, /插件组合启动失败/);
  assert.doesNotMatch(JSON.stringify([edit, state]), /roundtrip: broken copy of stats-read-model/);
});
