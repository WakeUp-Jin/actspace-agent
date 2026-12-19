import { realpathSync } from 'node:fs';
import { waitForHostStart } from './fixtures/host-start.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { createRequire } from 'node:module';
const require = createRequire(realpathSync(resolve(process.env.ACTSPACE_HOST_TEST_PACKAGE ?? 'packages/host/agent-host/package.json')));
const { WebSocket } = require('ws');
const { HostClient } = await import(process.env.ACTSPACE_HOST_TEST_CLIENT ?? '../../packages/client/client/dist/host/client.js');
const exec = promisify(execFile), cli = resolve(process.env.ACTSPACE_HOST_TEST_CLI ?? 'apps/cli/dist/cli.js');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, accept, label) {
  for (let attempt = 0; attempt < 300; attempt++) { const result = await read(); if (accept(result)) return result; await pause(30); }
  throw new Error(`Timed out: ${label}`);
}
async function connect(port, code) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/rpc`); await once(socket, 'open');
  const client = new HostClient(socket); await client.authenticate({ code, name: 'fork cache fixture' }); return client;
}
const DELEGATE_PROMPT = 'Check the independent script directory.';
const isDelegate = body => body.messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes(DELEGATE_PROMPT));
const FORK_PROMPT = 'Try the other approach.';
// The fork's task is a user message; the parent only carries the prompt inside its agent_fork call.
const isFork = body => body.messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes(FORK_PROMPT));
const toolMessages = body => body.messages.filter(message => message.role === 'tool').length;
const call = (id, name, args) => ({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });

// S4 缓存一致：父会话两步之后在第三步调用 agent_fork；fork 的首个请求与父会话第三步的请求，
// 系统提示词、工具定义、模型与边界之前的消息逐项相同（agent-subagent-runtime.md「Fork」）。
test('a forked subagent sends its first request with the parent\'s prompt, permitted tools and message prefix', { timeout: 60000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'host-fork-cache-'));
  const workspace = join(root, 'workspace'); await mkdir(workspace);
  await writeFile(join(workspace, 'a.txt'), 'alpha'); await writeFile(join(workspace, 'b.txt'), 'beta');
  const bodies = [];
  let parentScratch;
  const provider = createServer(async (request, response) => {
    const chunks = []; for await (const chunk of request) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString('utf8');
    const body = JSON.parse(text); bodies.push(body);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const tools = toolMessages(body);
    // The fork first tries a tool a subagent may not run (it sees it, for the cache), then answers.
    const delta = isDelegate(body) ? { role: 'assistant', content: 'Independent check complete.' }
      : isFork(body) ? (tools === 2 ? call('fork-task', 'task_list', {})
        : tools === 3 ? call('fork-read', 'read_file', { path: join(parentScratch, 'shared.txt') })
        : { role: 'assistant', content: 'Plan B works.' })
      : tools === 0 ? call('read-a', 'read_file', { path: 'a.txt' })
      : tools === 1 ? call('read-b', 'read_file', { path: 'b.txt' })
      : tools === 2 ? call('fork-b', 'agent_fork', { description: 'Try plan B', prompt: FORK_PROMPT, background: false })
      : tools === 3 ? call('delegate', 'agent', { description: 'Independent check', prompt: DELEGATE_PROMPT, background: false })
      : { role: 'assistant', content: 'Parent done.' };
    const finish = delta.tool_calls ? 'tool_calls' : 'stop';
    for (const chunk of [{ choices: [{ index: 0, delta, finish_reason: null }] }, { choices: [{ index: 0, delta: {}, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }]) response.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', ...chunk })}\n\n`);
    response.end('data: [DONE]\n\n');
  });
  provider.listen(0, '127.0.0.1'); await once(provider, 'listening');
  const net = await import('node:net'), reservation = net.createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening'); const port = reservation.address().port; await new Promise(resolve => reservation.close(resolve));
  const config = join(root, 'host.json'), env = { ...process.env };
  await writeFile(config, JSON.stringify({ schemaVersion: 1, dataRoot: join(root, 'data'), listen: { address: '127.0.0.1', port }, allowedOrigins: [], workspaces: [{ id: 'main', name: 'Fixture', path: workspace }]}));
  await exec(process.execPath, [cli, "model", "add", "--config", config, "--provider", "fixture", "--type", "openai-completions", "--base-url", `http://127.0.0.1:${provider.address().port}/v1`, "--model", "fixture", "--key", "fixture-only"]);
  const children = [], clients = [];
  const management = async (command, ...args) => JSON.parse((await exec(process.execPath, [cli, 'host', command, '--config', config, ...args], { env })).stdout);
  try {
    const host = spawn(process.execPath, [cli, 'host', 'serve', '--config', config], { env, stdio: ['ignore', 'pipe', 'pipe'] }); children.push(host);
    const stderr = await waitForHostStart(host);
    const client = await connect(port, (await management('pair')).code); clients.push(client);
    const sessionId = (await client.call('sessions.create', { workspaceId: 'main' })).sessionId;
    parentScratch = join(realpathSync(root), 'data', 'tmp', 'scripts', sessionId);
    await mkdir(parentScratch, { recursive: true });
    await writeFile(join(parentScratch, 'shared.txt'), 'shared fork marker');
    await client.call('tasks.submit', { sessionId, submissionId: 'parent', content: 'Read both files, then fork.' });
    await until(async () => bodies.some(body => !isFork(body) && toolMessages(body) >= 4), Boolean, 'parent consumed both results').catch(async error => {
      const summary = bodies.map(body => ({ fork: isFork(body), tools: toolMessages(body), last: JSON.stringify(body.messages.at(-1)).slice(0, 400) }));
      const { readFile } = await import('node:fs/promises');
      const journals = [];
      for (const id of await readdir(join(root, 'data/sessions')).catch(() => [])) journals.push((await readFile(join(root, 'data/sessions', id, 'journal.jsonl'), 'utf8').catch(() => '')).split('\n').map(line => line.slice(0, 300)).slice(-15).join('\n'));
      throw new Error(`${error.message}\n${JSON.stringify(summary, null, 1)}\n${stderr()}\n${journals.join('\n----\n')}`);
    });

    const parent = bodies.find(body => !isFork(body) && toolMessages(body) === 2);
    const fork = bodies.find(body => isFork(body) && toolMessages(body) === 2);
    assert.ok(parent && fork, `expected a parent step-3 request and a fork request, got ${bodies.length} requests`);
    assert.ok(parent.tools.some(tool => tool.function.name === 'agent_fork'), 'the parent can fork');
    // Forks cannot borrow. All remaining definitions retain their order.
    const hand = tool => tool.function.name === 'remote_hand';
    assert.equal(parent.tools.filter(hand).length, 1);
    assert.equal(fork.tools.some(hand), false);
    assert.deepEqual(fork.tools, parent.tools.filter(tool => !hand(tool)));
    assert.equal(fork.model, parent.model);
    for (const key of Object.keys(parent).filter(key => key !== 'messages' && key !== 'tools')) assert.deepEqual(fork[key], parent[key], `request field ${key}`);
    assert.ok(['system', 'developer'].includes(parent.messages[0].role), 'the request opens with the system prompt');
    assert.deepEqual(fork.messages[0], parent.messages[0]);
    const mentionsDirectory = (body, directory) => body.messages[0].content.includes(JSON.stringify(directory));
    assert.ok(mentionsDirectory(parent, parentScratch), 'the shared prompt names the stable parent directory');
    // Every message up to the step-2 tool result is identical; the fork then adds its own task.
    const lastTool = parent.messages.findLastIndex(message => message.role === 'tool');
    assert.deepEqual(fork.messages.slice(0, lastTool + 1), parent.messages.slice(0, lastTool + 1));
    const forkTask = fork.messages.findIndex(message => message.role === 'user' && JSON.stringify(message.content).includes(FORK_PROMPT));
    assert.ok(forkTask > lastTool, 'the fork task follows the inherited prefix');
    assert.ok(!JSON.stringify(fork.messages).includes('fork-b'), 'the step holding the agent_fork call stays with the parent');

    // The blocked tool fails when called, with the spec's text, and the fork carries on.
    const blocked = bodies.find(body => isFork(body) && toolMessages(body) === 3)?.messages.find(message => message.role === 'tool' && message.tool_call_id === 'fork-task');
    assert.match(JSON.stringify(blocked?.content), /Subagents cannot use task_list\./);

    const shared = bodies.find(body => isFork(body) && toolMessages(body) === 4)?.messages.find(message => message.tool_call_id === 'fork-read');
    assert.match(JSON.stringify(shared?.content), /shared fork marker/);

    const delegate = bodies.find(isDelegate);
    const result = bodies.find(body => !isFork(body) && toolMessages(body) === 4).messages.find(message => message.tool_call_id === 'delegate');
    assert.match(JSON.stringify(result.content), /Independent check complete/);
    const childId = (await readdir(join(root, 'data', 'sessions'))).find(id => id !== sessionId && JSON.stringify(result.content).includes(id));
    assert.ok(delegate && childId, 'the ordinary delegation returned its own Session id');
    assert.ok(mentionsDirectory(delegate, join(realpathSync(root), 'data', 'tmp', 'scripts', childId)), 'ordinary delegation names its own directory');
    assert.ok(!mentionsDirectory(delegate, parentScratch));

    // The parent received the fork's answer in its synchronous result.
    const consumed = bodies.find(body => !isFork(body) && toolMessages(body) === 3);
    const forkResult = consumed.messages.find(message => message.role === 'tool' && message.tool_call_id === 'fork-b');
    assert.match(JSON.stringify(forkResult?.content), /Plan B works\./);
  } finally {
    clients.forEach(client => { client.close(); });
    for (const child of children) if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited; }
    provider.closeAllConnections(); await new Promise(resolve => provider.close(resolve)); await rm(root, { recursive: true, force: true });
  }
});
