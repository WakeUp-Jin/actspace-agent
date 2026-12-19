// Helpers for `plugin-edit-process.test.mjs` (plan T4.9): a real `actspace host serve` process, a scripted model behind an
// OpenAI-compatible HTTP endpoint, and a poller that answers the Host's approval requests like a user would.
//
// The scripted model drives one turn at a time. A turn is a list of steps; step N runs when N tool results of this turn
// are already in the request, and returns the next tool call (or text). Steps get what the earlier tool calls returned,
// so a step can read the worktree path out of `plugin_edit_start`'s result, like the real Agent does.
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(realpathSync(resolve('packages/host/agent-host/package.json')));
const { WebSocket } = require('ws');
const { HostClient } = await import(new URL('../../../packages/client/client/dist/host/client.js', import.meta.url).href);
const { writeAgentRecord } = await import(new URL('../../../packages/space/roster/dist/index.js', import.meta.url).href);
const exec = promisify(execFile);
const cli = resolve('apps/cli/dist/cli.js');

export const EDIT_TOOLS = ['harness_inspect', 'plugin_edit_start', 'plugin_edit_copy', 'plugin_edit_submit', 'plugin_edit_discard'];
export const TEMPLATE = resolve('packages/skill/official-skills/skills/actspace-docs/templates/tool-bundle');
export const pause = ms => new Promise(done => setTimeout(done, ms));

// ── Temporary roots ──

const temps = [];
export async function makeTemp(prefix) { const dir = await mkdtemp(join(tmpdir(), prefix)); temps.push(dir); return dir; }
export async function cleanTemps() { await Promise.all(temps.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); }

/** A data root (the Harness repository lives under it) and a workspace of their own, plus the cleanup list of this fixture's processes. */
export async function makeFixture(name) {
  const root = await makeTemp(`actspace-plugin-edit-${name}-`);
  const dataRoot = join(root, 'data'), workspace = join(root, 'workspace');
  await Promise.all([mkdir(dataRoot, { recursive: true }), mkdir(workspace, { recursive: true })]);
  const fixture = { name, root, dataRoot, workspace, closers: [], hosts: [], extra: {} };
  fixture.close = async () => { for (const close of fixture.closers.splice(0).reverse()) await close().catch(() => undefined); };
  return fixture;
}

// ── Agents ──

/** The Agent every fixture session belongs to unless a test says otherwise. A session of an Agent runs that Agent's own harness. */
export const AGENT_ID = 'agt_fixture_agent';
/** Where an Agent's list of enabled bundles lives in the Harness repository (and so in an edit's worktree). */
export const agentProfile = agentId => `agents/${agentId}/harness.yml`;

/** Puts an Agent into the data root's roster (`agents/<id>/agent.json`) before the Host starts; `sessions.create` with `agentId` needs it there. */
export async function makeAgent(fixture, agentId = AGENT_ID, name = '夹具 Agent') {
  await writeAgentRecord(fixture.dataRoot, { id: agentId, name, description: '进程级测试用的 Agent', origin: 'user' });
  return agentId;
}

// ── Scripted model ──

export const userTextOf = body => body.messages.filter(message => message.role === 'user').map(messageText).join('\n');
export const call = (name, args, id) => ({ call: { name, args, ...(id ? { id } : {}) } });
export const say = text => ({ text });

const messageText = message => typeof message.content === 'string' ? message.content : Array.isArray(message.content) ? message.content.map(part => part.text ?? '').join('') : JSON.stringify(message.content ?? '');
const toolNamesOf = body => (body.tools ?? []).map(tool => tool.function.name);

/**
 * An OpenAI-compatible endpoint. `provider.turn(steps)` sets what the model does for the next turn and returns its id.
 * `provider.requests` has one entry per main-Agent request: `{ turn, step, tools, descriptions, system, body }`.
 * `provider.sub(body)` may answer requests of subagents first (return an action, or undefined to pass).
 * A step that throws is recorded in `provider.errors` and the turn ends with text; the test asserts `errors` is empty.
 */
export async function startProvider(fixture) {
  let turnCounter = 0, active = { id: 'idle', steps: [] };
  const provider = { requests: [], errors: [], sub: undefined, turns: new Map() };
  provider.turn = steps => { const id = `t${++turnCounter}`; active = { id, steps }; provider.turns.set(id, { results: [] }); return id; };
  provider.requestsOf = turn => provider.requests.filter(request => request.turn === turn);
  const server = createServer(async (request, response) => {
    // 按字节收齐再解码：逐块拼字符串会把落在块边界上的多字节字符截成乱码，请求体大小一变就会出现。
    const chunks = []; for await (const chunk of request) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString('utf8');
    const body = JSON.parse(text);
    const action = await decide(body).catch(error => { provider.errors.push(error instanceof Error ? error.stack : String(error)); return say('script error'); });
    if (action.disconnect) { response.destroy(); return; }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const delta = action.call
      ? { role: 'assistant', tool_calls: [{ index: 0, id: action.call.id, type: 'function', function: { name: action.call.name, arguments: JSON.stringify(action.call.args) } }] }
      : { role: 'assistant', content: action.text };
    for (const chunk of [{ choices: [{ index: 0, delta, finish_reason: null }] }, { choices: [{ index: 0, delta: {}, finish_reason: action.call ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }]) {
      response.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', ...chunk })}\n\n`);
    }
    response.end('data: [DONE]\n\n');
  });
  async function decide(body) {
    const names = toolNamesOf(body);
    const answered = await provider.sub?.(body);
    if (answered) return answered;
    // Titles and other auxiliary requests carry no tools; a Chat Session has tools too (just not the Agent's).
    if (names.length === 0) return say('ok');
    const turn = active.id;
    const results = body.messages.filter(message => message.role === 'tool' && String(message.tool_call_id).startsWith(`${turn}-`)).map(messageText);
    const step = results.length;
    provider.requests.push({ turn, step, tools: names, descriptions: Object.fromEntries((body.tools ?? []).map(tool => [tool.function.name, tool.function.description])), system: JSON.stringify(body.messages[0] ?? ''), body });
    // Let the scripted Agent act on a tool result (e.g. run git) before choosing its next call.
    await active.steps[step - 1]?.after?.(results.at(-1));
    const next = active.steps[step];
    if (next === undefined) return say('done');
    const action = typeof next === 'function' ? await next({ results, step, body, tools: names }) : next;
    return action.call ? { call: { ...action.call, id: `${turn}-${step}` } } : action;
  }
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  provider.port = server.address().port;
  fixture.closers.push(async () => { server.closeAllConnections(); await new Promise(done => server.close(done)); });
  return provider;
}

// ── Host process ──

async function freePort() {
  const reservation = createNetServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const { port } = reservation.address(); await new Promise(done => reservation.close(done)); return port;
}

/**
 * Starts `actspace host serve` on the fixture (a fresh process every call, same data root) against the
 * provider. `options.customPluginsDisabled` sets the Host's master switch. Returns what a test needs to drive it.
 */
export async function startHost(fixture, provider, options = {}) {
  const config = join(fixture.root, 'host.json'), port = await freePort();
  const env = { ...process.env };
  await writeFile(config, JSON.stringify({
    schemaVersion: 1, dataRoot: fixture.dataRoot, listen: { address: '127.0.0.1', port }, allowedOrigins: [], workspaces: [{ id: 'main', name: 'Fixture', path: fixture.workspace }],
    ...(options.customPluginsDisabled !== undefined ? { customPluginsDisabled: options.customPluginsDisabled } : {}),
  }));
  await exec(process.execPath, [cli, "model", "add", "--config", config, "--provider", "fixture", "--type", "openai-completions", "--base-url", `http://127.0.0.1:${provider.port}/v1`, "--model", "fixture", "--key", "fixture-only"]);
  const child = spawn(process.execPath, [cli, 'host', 'serve', '--config', config], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const host = { child, config, stderrText: '', clients: [], stopped: false };
  child.stderr.on('data', bytes => { host.stderrText += bytes; });
  let output = '';
  await new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error(`Host start timed out ${host.stderrText}`)), 90_000);
    child.stdout.on('data', bytes => { output += bytes; if (output.includes('hostId')) { clearTimeout(timer); done(); } });
    child.once('exit', code => { clearTimeout(timer); fail(new Error(`Host exited ${code}: ${host.stderrText}`)); });
  });
  host.management = async command => JSON.parse((await exec(process.execPath, [cli, 'host', command, '--config', config], { env })).stdout);
  host.connect = async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/rpc`); await once(socket, 'open');
    const client = new HostClient(socket); await client.authenticate({ code: (await host.management('pair')).code, name: 'plugin edit fixture' });
    host.clients.push(client); return client;
  };
  /** Stops the Host the way a user quits: `host stop`, then the process exits with code 0. */
  host.stop = async () => {
    if (host.stopped) return;
    host.stopped = true;
    for (const client of host.clients.splice(0)) client.close();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      await host.management('stop');
      const [code] = await exited;
      if (code !== 0) throw new Error(`Host stop exited ${code}: ${host.stderrText}`);
    }
  };
  fixture.hosts.push(host);
  fixture.closers.push(async () => {
    for (const client of host.clients.splice(0)) client.close();
    if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited; }
  });
  return host;
}

// ── Sessions, turns, approvals ──

/**
 * Answers the Host's approval requests: `decide(request, index)` returns `'once'`, `'deny'`, or `{ kind: 'deny', reason }`
 * (what the user typed when denying). Every request is
 * recorded in `approver.seen`. Call `approver.stop()` when done (it is also stopped with the fixture).
 */
export function startApprover(fixture, client, sessionId, decide = () => 'once') {
  const approver = { seen: [], handled: new Set(), stopped: false };
  const loop = (async () => {
    while (!approver.stopped) {
      try {
        for (const request of await client.call('approvals.list', { sessionId })) {
          if (approver.handled.has(request.requestId)) continue;
          approver.handled.add(request.requestId); approver.seen.push(request);
          const decision = await decide(request, approver.seen.length - 1);
          const { kind, reason } = typeof decision === 'string' ? { kind: decision } : decision;
          await client.call('approvals.decide', { sessionId, requestId: request.requestId, kind, ...(reason ? { reason } : {}) });
        }
      } catch { /* the client closed or the request settled meanwhile */ }
      await pause(40);
    }
  })();
  approver.stop = async () => { approver.stopped = true; await loop; };
  fixture.closers.push(approver.stop);
  return approver;
}

/** `agentId` makes it that Agent's session (written as the first `session/agent-set`); without it the session is a base session. */
export async function createSession(client, agentForm = 'agent', agentId) {
  return (await client.call('sessions.create', { workspaceId: 'main', agentForm, ...(agentId ? { agentId } : {}) })).sessionId;
}

/** Submits `content` and waits until the Session's `index`-th run finishes. Returns that run. */
export async function runTurn(client, sessionId, index, content, host) {
  await client.call('tasks.submit', { sessionId, submissionId: `turn-${index}`, content });
  for (let attempt = 0; attempt < 2400; attempt++) {
    const { snapshot } = await client.call('tasks.command', { sessionId, op: 'snapshot' });
    const run = snapshot.runs[index];
    if (run && ['completed', 'failed', 'cancelled', 'stopped'].includes(run.state)) return run;
    await pause(50);
  }
  throw new Error(`Turn ${index} did not finish. Host stderr: ${host?.stderrText ?? ''}`);
}

// ── Reading what the Agent saw ──

/** Results of the tools called in `turn`, by order (the turn's last request, the final text one, holds all of them). */
export const resultsOf = (provider, turn) => {
  const last = provider.requestsOf(turn).at(-1);
  return last ? last.body.messages.filter(message => message.role === 'tool' && String(message.tool_call_id).startsWith(`${turn}-`)).map(messageText) : [];
};
export const worktreeOf = text => /worktree：(.+)/.exec(text)?.[1]?.trim();
export const applicationOf = text => /application: (\S+)/.exec(text)?.[1];
export const effectiveOf = text => /effective: (\S+)/.exec(text)?.[1];
export const commitOf = text => /提交：(\S+)/.exec(text)?.[1];

export async function readJson(path) { return JSON.parse(await readFile(path, 'utf8')); }
/** The approved state of the base (no `agentId`) or of one Agent; an Agent or base that never had a selection has an empty state. */
export const approvedState = async (fixture, agentId) => {
  const path = agentId ? join(fixture.dataRoot, 'harness', 'state', 'agents', agentId, 'approved.json') : join(fixture.dataRoot, 'harness', 'state', 'approved.json');
  return readJson(path).catch(error => { if (error.code === 'ENOENT') return { fallbacks: [] }; throw error; });
};
export { exec, cli };

export const gitAt = (cwd, ...args) => exec('git', ['-C', cwd, ...args]).then(result => result.stdout);
// Git runs in the scripted Agent, outside the Host's edit tools.
export const start = (name, purpose) => ({
  ...call('plugin_edit_start', { name, purpose }),
  async after(text) {
    assert.ok(text.includes(`修改 ${name} 登记成功。`), text);
    const repo = /^插件仓库：(.+)$/m.exec(text)?.[1];
    const branch = /^分支：(edit\/.+)$/m.exec(text)?.[1];
    assert.ok(repo && branch && worktreeOf(text), text);
    await gitAt(repo, 'worktree', 'add', '-b', branch, worktreeOf(text), 'main');
  },
});
export const commitAndSubmit = (at, name, summary) => async ({ results }) => {
  const worktree = worktreeOf(results[at]);
  await gitAt(worktree, 'add', '-A');
  await gitAt(worktree, 'commit', '-m', summary);
  return call('plugin_edit_submit', { name, summary });
};
