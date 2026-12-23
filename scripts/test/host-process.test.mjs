import { realpathSync } from 'node:fs';
import { waitForHostStart } from './fixtures/host-start.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
const require = createRequire(realpathSync(resolve(process.env.ACTSPACE_HOST_TEST_PACKAGE ?? 'packages/host/agent-host/package.json')));
const { WebSocket } = require('ws');
const exec = promisify(execFile);
const cli = resolve(process.env.ACTSPACE_HOST_TEST_CLI ?? 'apps/cli/dist/cli.js');
test('the Web development example passes host check without a configured provider', async t => {
  const root = await mkdtemp(join(tmpdir(), 'actspace Web 示例-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = join(root, 'dev-host.config.json');
  await copyFile(new URL('../../apps/web/dev-host.config.example.json', import.meta.url), config);
  await mkdir(join(root, '.dev-workspace'));
  await mkdir(join(root, 'dist'));
  const { stdout } = await exec(process.execPath, [cli, 'host', 'check', '--config', config], {
    cwd: root,
    env: { ...process.env, ACTSPACE_HOME: join(root, '.host-data'), HOME: root, USERPROFILE: root },
  });
  assert.match(stdout, /Host configuration valid/);
});
function client(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/rpc`); let next = 1;
  const pending = new Map();
  ws.on('message', bytes => { const value = JSON.parse(String(bytes)); const entry = pending.get(value.id); if (!entry) return; pending.delete(value.id); value.error ? entry.reject(new Error(JSON.stringify(value.error))) : entry.resolve(value.result); });
  return { ws, async call(method, params = {}) { if (ws.readyState === 0) await once(ws, 'open'); const id = next++; return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params })); }); } };
}
test('independent Host completes after disconnect and preserves rewritten history and the removed Turn\'s attachment across restart', { timeout: process.platform === "win32" ? 120_000 : 60_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'actspace-host-process-'));
  const workspace = join(root, 'workspace'); await mkdir(workspace);
  const config = join(root, 'host.json'); const env = { ...process.env };
  // The Host picks its port at each start. A production config names a fixed one.
  await writeFile(config, JSON.stringify({ schemaVersion: 1, dataRoot: join(root, 'data'), listen: { address: '127.0.0.1', port: 0 }, allowedOrigins: [], workspaces: [{ id: 'main', name: 'Fixture', path: workspace }]}));
  await exec(process.execPath, [cli, "model", "add", "--config", config, "--provider", "fixture", "--type", "openai-completions", "--base-url", 'http://127.0.0.1:1', "--model", "test", "--key", "fixture-only"]);
  let host, port, diagnostics;
  async function start() {
    host = spawn(process.execPath, [cli, 'host', 'serve', '--config', config, '--mock'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    ({ port, stderr: diagnostics } = await waitForHostStart(host));
  }
  try {
    await start();
    const management = async command => JSON.parse((await exec(process.execPath, [cli, 'host', command, '--config', config], { env })).stdout);
    const first = client(port); const code = await management('pair'); await first.call('host.hello', { protocol: "actspace-host/2", programVersion: "test", capabilities: {} }); await first.call('auth.pair', { code: code.code, name: 'First' });
    const session = await first.call('sessions.create', { workspaceId: 'main' });
    assert.equal(session.historyGeneration, 0);
    // The first Turn carries an attachment. The edit below removes that Turn.
    const attached = Buffer.from('attached'), sha256 = createHash('sha256').update(attached).digest('hex');
    const upload = await first.call('uploads.begin', { sessionId: session.sessionId, name: 'note.txt', size: attached.length, sha256 });
    await first.call('uploads.write', { sessionId: session.sessionId, uploadId: upload.id, offset: 0, data: attached.toString('base64'), sha256 });
    await first.call('uploads.finish', { sessionId: session.sessionId, uploadId: upload.id });
    const receipt = await first.call('tasks.submit', { sessionId: session.sessionId, submissionId: 'one', content: 'hello', uploadIds: [upload.id] });
    assert.notEqual(receipt.durableSeq, null); first.ws.close(); await once(first.ws, 'close');
    const second = client(port); const nextCode = await management('pair'); await second.call('host.hello', { protocol: "actspace-host/2", programVersion: "test", capabilities: {} }); await second.call('auth.pair', { code: nextCode.code, name: 'Second' });
    let snapshot;
    for (let i = 0; i < 100; i++) { snapshot = (await second.call('tasks.command', { sessionId: session.sessionId, op: 'snapshot' })).snapshot; if (snapshot.runs[0]?.state === 'completed') break; await new Promise(resolve => setTimeout(resolve, 50)); }
    assert.equal(snapshot.runs[0]?.state, 'completed'); assert.equal(snapshot.runs[0].result.finalText, 'Mock ActSpace Agent response.');
    const observed = await second.call('sessions.observe', { sessionId: session.sessionId });
    assert.equal(observed.snapshot.observation.snapshot.historyGeneration, 0);
    assert.equal(observed.snapshot.output, null, 'completed output must be released after journal persistence');
    assert.ok(JSON.stringify(observed.snapshot.observation).includes('Mock ActSpace Agent response.'), 'completed reply remains available from durable history');
    const duplicate = await second.call('tasks.submit', { sessionId: session.sessionId, submissionId: 'one', content: 'hello', uploadIds: [upload.id] }); assert.equal(duplicate.task.taskId, receipt.task.taskId);
    const ref = { sessionId: session.sessionId };
    const before = await second.call('sessions.page', ref);
    assert.equal(before.snapshot.historyGeneration, 0);
    await second.call('tasks.submit', { ...ref, submissionId: 'edit', content: 'edited', agentRunId: 'edited-run',
      rewind: { runId: snapshot.runs[0].runId, expectedThroughSeq: before.snapshot.throughJournalSeq } });
    let edited;
    for (let i = 0; i < 200; i++) {
      const state = (await second.call('tasks.command', { ...ref, op: 'snapshot' })).snapshot;
      edited = state.runs.find(run => run.runId === 'edited-run');
      if (edited?.state === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(edited?.state, 'completed');
    assert.equal((await second.call('sessions.page', { ...ref, beforeSeq: 1 })).snapshot.historyGeneration, 1);
    assert.equal((await second.call('sessions.update', { ...ref, patch: { title: 'renamed' } })).historyGeneration, 1);
    // Web switches permissions independently of the Agent mode revision.
    await assert.rejects(second.call('sessions.update', { ...ref, patch: { permissionMode: 'auto-review', expectedRevision: 0 } }), /Only mode changes accept expectedRevision/);
    const changed = await second.call('sessions.update', { ...ref, patch: { permissionMode: 'auto-review' } });
    assert.equal(changed.permissionMode, 'auto-review');
    second.ws.close(); await once(second.ws, 'close');
    const exited = once(host, 'exit'); await management('stop'); const [exitCode] = await exited; assert.equal(exitCode, 0, diagnostics());
    await start();
    const third = client(port);
    await third.call('host.hello', { protocol: 'actspace-host/2', programVersion: 'test', capabilities: {} });
    await third.call('auth.pair', { code: (await management('pair')).code, name: 'Third' });
    const cold = await third.call('sessions.page', ref);
    assert.equal(cold.snapshot.historyGeneration, 1);
    assert.deepEqual(cold.snapshot.messages.filter(m => m.kind === 'user').map(m => m.content), ['edited']);
    const reopened = await third.call('sessions.observe', ref);
    assert.notEqual(reopened.epoch, observed.epoch);
    assert.equal(reopened.snapshot.observation.snapshot.historyGeneration, 1);
    assert.equal(reopened.snapshot.observation.snapshot.permissionMode, 'auto-review');
    assert.equal((await third.call('sessions.update', { ...ref, patch: { permissionMode: 'default' } })).permissionMode, 'default');
    // The journal the edit archived still refers to the removed Turn's attachment, so the Host keeps it.
    const kept = await third.call('artifacts.read', { ...ref, artifactId: upload.id, offset: 0, length: 16 });
    assert.equal(Buffer.from(kept.data, 'base64').toString(), 'attached');
    third.ws.close(); await once(third.ws, 'close');
    const stopped = once(host, 'exit'); await management('stop'); assert.equal((await stopped)[0], 0, diagnostics());
  } finally { if (host && host.exitCode === null && host.signalCode === null) { const exited = once(host, 'exit'); host.kill('SIGKILL'); await exited; } await rm(root, { recursive: true, force: true }); }
});
