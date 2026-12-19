import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { HostClient } from '../../packages/client/client/dist/host/client.js';
import { indexRequestRecords } from '../../packages/util/shared/dist/index.js';
import {
  AGENT_ID, applicationOf, call, cleanTemps, commitAndSubmit, createSession, makeAgent, makeFixture,
  resultsOf, runTurn, start, startApprover, cli, exec, startProvider, userTextOf, worktreeOf,
} from './fixtures/plugin-edit-host.mjs';

test.after(cleanTemps);

const probe = () => call('read_file', { path: 'probe.txt' });
const skill = 'prefix-probe';
const deepTools = ['deep_search', 'read_document'];

// Compare serialized definitions (including property order). Keep the first difference small even for large prompts.
function compare(actual, expected, changed, label) {
  if (changed) return assert.ok(actual !== expected, label + ' did not change');
  if (actual === expected) return;
  let i = 0;
  while (actual[i] === expected[i]) i++;
  const excerpt = value => value.slice(Math.max(0, i - 40), i + 100);
  assert.fail(`${label} differs at offset ${i}: ${excerpt(expected)} -> ${excerpt(actual)}`);
}

// Each Session keeps its own baseline across Host restarts. The first context of a new Turn
// can inherit either record from any previous Turn, independently of the other record.
function track(fixture, provider, sessionId, role) {
  let index = 0, through = -1, previous;
  return async (host, client, label, changes = [], steps = [probe(), probe()]) => {
    const id = provider.turn(steps);
    const run = await runTurn(client, sessionId, index++, label, host);
    assert.deepEqual(provider.errors, []);
    const requests = provider.requestsOf(id);
    const file = join(fixture.dataRoot, 'sessions', sessionId, 'journal.jsonl');
    const events = (await readFile(file, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const effective = indexRequestRecords(events);
    const fresh = events.filter(e => e.seq > through);
    if (run.state !== 'completed') {
      const tail = fresh.slice(-12).map(e => [e.type, JSON.stringify(e.data).slice(0, 600)]);
      assert.fail(`${role} ${label} ${run.state}: ${JSON.stringify(tail)} ${host.stderrText}`);
    }
    through = events.at(-1).seq;
    const contexts = fresh.filter(e => e.type === 'request/context');
    const tag = `${role} ${label}`;
    assert.equal(contexts.length, requests.length, tag);
    assert.equal(new Set(contexts.map(e => e.data.turnId)).size, 1, tag);
    assert.ok(requests.length >= steps.length + 1, tag);
    for (const [i, { body }] of requests.entries()) {
      const { seq, data } = contexts[i];
      const where = `${tag} request ${i + 1} (seq ${seq})`;
      const { systemPrompt, tools } = effective(seq);
      assert.ok(['system', 'developer'].includes(body.messages[0].role), where);
      const current = {
        system: JSON.stringify(body.messages.filter(m => ['system', 'developer'].includes(m.role))),
        tools: JSON.stringify(body.tools),
        systemDigest: systemPrompt.data.digest,
        toolsDigest: tools.data.digest,
      };
      for (const key of ['system', 'tools']) {
        const digest = key + 'Digest';
        assert.ok(current[digest], where);
        assert.equal(current[digest], data.snapshot[key === 'system' ? 'systemPromptDigest' : digest], where);
        if (previous) {
          const changed = i === 0 && changes.includes(key);
          compare(current[key], previous[key], changed, where + ' ' + key);
          compare(current[digest], previous[digest], changed, where + ' ' + digest);
        }
      }
      previous = current;
    }
    for (const [key, type] of [['system', 'request/system-prompt'], ['tools', 'request/tools']]) {
      const writes = fresh.filter(e => e.type === type);
      assert.equal(writes.length, index === 1 || changes.includes(key) ? 1 : 0, tag + ' ' + type);
      if (writes.length) assert.equal(writes[0].data.requestId, contexts[0].data.requestId, tag);
    }
    return { requests, results: resultsOf(provider, id), events: fresh, harnessId: run.harness.harnessId };
  };
}

// Use Desktop's default plugin set. The standalone CLI seed omits deep-search and document.
async function connect(fixture, provider) {
  const { root, workspace, dataRoot } = fixture;
  const config = join(dataRoot, 'host.json');
  const env = {
    ...process.env, HOME: root, USERPROFILE: root, ACTSPACE_HOME: dataRoot, ACTSPACE_DESKTOP_DATA_DIR: join(root, 'app'),
    ABB_SUPPORT_DIR: join(dataRoot, 'browser'), ABB_CHROME_MANIFEST_PATH: join(dataRoot, 'standalone.json'),
  };
  if (!fixture.hosts.length) {
    await writeFile(config, JSON.stringify({
      schemaVersion: 1, dataRoot, listen: { address: '127.0.0.1', port: 0 }, allowedOrigins: [],
      workspaces: [{ id: 'main', name: 'Fixture', path: workspace }],
    }));
    await exec(process.execPath, [cli, 'model', 'add', '--config', config, '--provider', 'fixture', '--type', 'openai-completions',
      '--base-url', `http://127.0.0.1:${provider.port}/v1`, '--model', 'fixture', '--key', 'fixture-only'], { env });
  }
  const child = fork(cli, ['host', 'serve', '--desktop', '--config', config], { env, silent: true, execArgv: [] });
  const exited = once(child, 'exit');
  const host = { stderrText: '' };
  fixture.hosts.push(host);
  for (const pipe of [child.stdout, child.stderr]) pipe.on('data', bytes => { host.stderrText += bytes; });
  fixture.closers.push(async () => {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    await exited;
  });
  const token = randomUUID();
  const listening = once(child, 'message');
  child.send({ kind: 'start', token });
  const [ready] = await Promise.race([listening, exited]);
  assert.equal(ready?.state, 'ready', host.stderrText);
  const socket = new WebSocket(`ws://127.0.0.1:${ready.port}/rpc`);
  await once(socket, 'open');
  const client = new HostClient(socket);
  fixture.closers.push(async () => client.close());
  await client.authenticate({ localToken: token });
  host.stop = async () => {
    client.close();
    child.disconnect();
    assert.equal((await exited)[0], 0, host.stderrText);
  };
  return [host, client];
}

async function settings(client, method, params) {
  const { revision } = await client.call('settings.getV4');
  const result = await client.call(method, { expectedRevision: revision, ...params });
  assert.equal(result.ok, true, JSON.stringify(result));
}

async function connection(client, enabled) {
  await settings(client, enabled ? 'providers.setKey' : 'providers.clearKey',
    { provider: 'deepseek', ...(enabled ? { apiKey: 'prefix-fixture-only' } : {}) });
  assert.equal((await client.call('settings.get')).providers.deepseek.hasApiKey, enabled);
}

async function space(client, method, params) {
  const result = await client.call('spaces.' + method, params);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
}

async function prepare(t) {
  const fixture = await makeFixture('prefix');
  t.after(() => fixture.close());
  await makeAgent(fixture);
  await writeFile(join(fixture.workspace, 'probe.txt'), 'prefix probe result');
  const directory = join(fixture.workspace, '.agents', 'skills', skill);
  await mkdir(directory, { recursive: true });
  const writeSkill = body => writeFile(join(directory, 'SKILL.md'), `---\nname: ${skill}\ndescription: Prefix probe\n---\n${body}`);
  await writeSkill('PREFIX_SKILL_BODY');
  const provider = await startProvider(fixture);
  return { fixture, provider, writeSkill };
}

test('Host prefix stays stable across steps, Turns, DeepSeek disconnect/reconnect and restart for all three roles', { timeout: 180_000 }, async t => {
  const { fixture, provider } = await prepare(t);
  let [host, client] = await connect(fixture, provider);
  await settings(client, 'settings.updateV4', { namespace: 'tools', patch: { deepseekDeepSearchEnabled: true, deepseekDocumentEnabled: true } });
  await connection(client, true);
  const { space: room } = await space(client, 'create', { name: 'Prefix', workDir: fixture.workspace });
  const sessions = [
    ['ordinary', await createSession(client, 'agent', 'agt_main')],
    ['roster', await createSession(client, 'agent', AGENT_ID)],
    ['coordinator', room.coordinator.sessionId],
  ].map(([role, sessionId]) => ({ role, sessionId, turn: track(fixture, provider, sessionId, role) }));

  for (const { turn, role } of sessions) {
    const { requests: [first], results } = await turn(host, client, 'baseline');
    assert.match(results[0], /prefix probe result/);
    assert.equal(first.tools.includes('session_history'), role === 'roster');
    assert.equal(first.tools.includes('send_file'), role === 'coordinator');
    for (const name of deepTools) assert.ok(first.tools.includes(name), name);
    assert.match(first.system, /prefix-probe/);
    assert.doesNotMatch(first.system, /PREFIX_SKILL_BODY/);
  }
  await connection(client, false);
  for (const { turn } of sessions) await turn(host, client, 'disconnected');
  await connection(client, true);
  for (const { turn } of sessions) await turn(host, client, 'reconnected');
  await space(client, 'update', { spaceId: room.id, patch: { instructions: 'PREFIX_SPACE_UPDATE' } });
  for (const { role, sessionId, turn } of sessions) {
    await client.call('sessions.update', { sessionId, patch: { title: 'Updated ' + role } });
    await client.call('tasks.command', { sessionId, op: 'configure', configuration: { selectedSkillIds: [skill] } });
    const { requests } = await turn(host, client, 'selected Skill');
    for (const { body } of requests) {
      const text = userTextOf(body);
      assert.equal(text.split('PREFIX_SKILL_BODY').length - 1, 1, role);
      if (role === 'coordinator') assert.match(text, /PREFIX_SPACE_UPDATE/);
    }
    await client.call('tasks.command', { sessionId, op: 'configure', configuration: { selectedSkillIds: [] } });
  }
  await space(client, 'archive', { spaceId: room.id });
  await space(client, 'restore', { spaceId: room.id });
  for (const { turn } of sessions) await turn(host, client, 'restored without selection');
  await host.stop();
  [host, client] = await connect(fixture, provider);
  for (const { turn } of sessions) await turn(host, client, 'restarted');

  await settings(client, 'settings.updateV4', { namespace: 'tools', patch: { plugins: { 'browser-tools': true } } });
  await host.stop();
  [host, client] = await connect(fixture, provider);
  const browser = await sessions[0].turn(host, client, 'browser plugin enabled', ['tools']);
  assert.ok(browser.requests[0].tools.includes('browser_help'));
  await sessions[0].turn(host, client, 'browser plugin still enabled');
  await host.stop();
});

test('Host prefix changes on rule, Skill body, mode and plugin switches independently', { timeout: 120_000 }, async t => {
  const { fixture, provider, writeSkill } = await prepare(t);
  const [host, client] = await connect(fixture, provider);
  const sessionId = await createSession(client, 'agent', 'agt_main');
  const turn = track(fixture, provider, sessionId, 'ordinary');
  await turn(host, client, 'baseline');
  await writeFile(join(fixture.workspace, 'AGENTS.md'), 'PREFIX_RULE');
  const rule = await turn(host, client, 'rule', ['system']);
  assert.match(rule.requests[0].system, /PREFIX_RULE/);
  await writeSkill('CHANGED_SKILL_BODY');
  await turn(host, client, 'Skill body', ['system']);
  const { agentModeRevision } = (await client.call('sessions.list')).find(item => item.sessionId === sessionId);
  await client.call('sessions.update', { sessionId, patch: { mode: 'plan', expectedRevision: agentModeRevision } });
  const plan = await turn(host, client, 'Plan mode', ['system', 'tools']);
  assert.ok(!plan.requests[0].tools.includes('edit_file'));
  for (const [key, name] of [['deepseekDeepSearchEnabled', 'deep_search'], ['deepseekDocumentEnabled', 'read_document']]) {
    await settings(client, 'settings.updateV4', { namespace: 'tools', patch: { [key]: true } });
    const result = await turn(host, client, key, ['tools']);
    assert.ok(result.requests[0].tools.includes(name), name);
  }
  await turn(host, client, 'unchanged');
  await host.stop();
});

test('Host activates a private context file for the next Turn of an existing Agent session', { timeout: 180_000 }, async t => {
  const { fixture, provider } = await prepare(t);
  const [host, client] = await connect(fixture, provider);
  const sessionId = await createSession(client, 'agent', AGENT_ID);
  const turn = track(fixture, provider, sessionId, 'roster');
  await turn(host, client, 'before activation');

  const approver = startApprover(fixture, client, sessionId);
  const name = 'prefix-context', purpose = '追加当前 Agent 的规则';
  const edit = await turn(host, client, purpose, [], [
    start(name, purpose),
    async ({ results }) => {
      const directory = join(worktreeOf(results[0]), 'agents', AGENT_ID, 'context');
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, 'system.md'), '---\nmode: append\n---\nPREFIX_PRIVATE_CONTEXT\n');
      return commitAndSubmit(0, name, purpose)({ results });
    },
  ]);
  await approver.stop();
  assert.equal(applicationOf(edit.results[1]), 'pending-idle', edit.results[1]);
  const active = await turn(host, client, 'activation', ['system']);
  assert.match(active.requests[0].system, /PREFIX_PRIVATE_CONTEXT/);
  await turn(host, client, 'still active');
  await host.stop();
});

test('Host freezes ordinary ownership through Agent growth and retry, then switches on the next Turn', { timeout: 240_000 }, async t => {
  const { fixture, provider } = await prepare(t);
  const [host, client] = await connect(fixture, provider);
  const sessionId = await createSession(client, 'agent', 'agt_main');
  const turn = track(fixture, provider, sessionId, 'growth');
  await turn(host, client, 'ordinary');
  const approver = startApprover(fixture, client, sessionId);
  const name = 'prefix-growth', purpose = '为当前会话复制文件读取插件';
  let retried = false;
  const growth = await turn(host, client, 'growth and retry', [], [
    start(name, purpose),
    call('plugin_edit_copy', { name, copy: ['filesystem-read'], bundle: 'prefix-read' }),
    commitAndSubmit(0, name, purpose),
    ({ results }) => {
      assert.equal(applicationOf(results[2]), 'applied', results[2]);
      if (retried) return probe();
      retried = true;
      return { disconnect: true };
    },
  ]);
  await approver.stop();
  const agent = approver.seen[0].review.agent;
  assert.equal(agent.isNew, true);
  assert.equal(growth.harnessId, 'main');
  const adoption = growth.events.find(e => e.type === 'session/agent-set' && e.data.ownerAgentId === agent.id);
  const retry = growth.events.find(e => e.type === 'llm/retry-started');
  assert.ok(adoption && retry && adoption.seq < retry.seq, 'the retry followed adoption');
  assert.deepEqual(growth.requests.map(r => r.step), [0, 1, 2, 3, 3, 4]);
  assert.equal(growth.events.filter(e => e.type === 'llm/retry-started').length, 1);
  assert.ok(growth.requests.every(r => !r.tools.includes('session_history')));
  const next = await turn(host, client, 'grown', ['system', 'tools']);
  assert.equal(next.harnessId, agent.id);
  assert.ok(next.requests[0].tools.includes('session_history'));
  assert.match(next.requests[0].system, /session_history/);
  await turn(host, client, 'still grown');
  await host.stop();
});
