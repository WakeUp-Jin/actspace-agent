// Plan T4.9: the plugin edit flow end to end. A real `actspace host serve` process, a scripted model behind an HTTP
// endpoint, a temporary data root. The model calls the four tools (and the file tools) the
// way the Agent does; the user's approval is answered through the Host's `approvals.*` methods.
//
// Self-evolution is per Agent (design V1-02 §8-9): the cases run in a session of an Agent made in the data root's roster
// (`sessions.create` with `agentId`), so an approved edit changes that Agent's harness only and the base stays official.
// Case 15 is the other way in: an edit in a base session grows a new Agent and hands the session to it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  AGENT_ID, FOUR_TOOLS, TEMPLATE, agentProfile, applicationOf, approvedState, call, cleanTemps, commitOf, createSession, effectiveOf, exec, makeAgent, makeFixture, readJson, resultsOf, runTurn, say, startApprover, startHost, startProvider, userTextOf, worktreeOf,
} from './fixtures/plugin-edit-host.mjs';

test.after(cleanTemps);

const TEMPLATE_FILES = ['patch.yml', 'package.json', 'plugins/word-count/manifest.json', 'plugins/word-count/plugin.ts'];
const templateText = rel => readFile(join(TEMPLATE, rel), 'utf8');
const PURPOSE = '新增字数统计工具';

// ── Plumbing ──

/**
 * A fixture with a provider and one Agent in its roster; `open()` starts a Host process on it and returns a connected,
 * approved Session of that Agent (`open({ agent: null })`: a base session).
 */
async function withFixture(name, body) {
  const fixture = await makeFixture(name);
  try {
    await makeAgent(fixture);
    const provider = await startProvider(fixture);
    const open = async ({ decide, agentForm = 'agent', agent = AGENT_ID, ...hostOptions } = {}) => {
      const host = await startHost(fixture, provider, hostOptions);
      const client = await host.connect();
      /** A Session on this Host (the first one is made here; `session(form)` adds more). `turn` runs one scripted turn in it. */
      const session = async (form, policy, owner = agent) => {
        const sessionId = await createSession(client, form, form === 'chat' ? undefined : owner ?? undefined);
        const approver = startApprover(fixture, client, sessionId, policy);
        let index = 0;
        const turn = async (steps, content = '开始') => {
          const id = provider.turn(steps);
          const run = await runTurn(client, sessionId, index++, content, host);
          assert.equal(run.state, 'completed', `${run.state}\n${host.stderrText}`);
          return { id, run, results: resultsOf(provider, id), requests: provider.requestsOf(id) };
        };
        return { sessionId, approver, turn };
      };
      return { host, client, session, ...(await session(agentForm, decide, agent)) };
    };
    await body({ fixture, provider, open });
    assert.deepEqual(provider.errors, [], 'a scripted step threw');
  } finally { await fixture.close(); }
}

const git = (fixture, ...args) => exec('git', ['-C', join(fixture.dataRoot, 'harness', 'repo'), ...args]).then(result => result.stdout);

/** Steps that write `files` (`[relative path, content]`) into the worktree `plugin_edit_start`'s result (step `at`) names, with `write_file`. */
const writeSteps = (at, files) => files.map(([rel, content]) => ({ results }) => call('write_file', { path: join(worktreeOf(results[at]), rel), content }));

/** The five files of the `actspace-docs` template as a bundle named `bundle`, plus `harness.yml` enabling it. */
async function templateFiles(bundle, edit = text => text) {
  const files = [];
  for (const rel of TEMPLATE_FILES) files.push([`bundles/${bundle}/${rel}`, edit(await templateText(rel), rel)]);
  files.push([agentProfile(AGENT_ID), `bundles:\n  - ${bundle}\noverrides: []\n`]);
  return files;
}
const start = (name, purpose, extra = {}) => () => call('plugin_edit_start', { name, purpose, ...extra });
const submit = (name, summary) => () => call('plugin_edit_submit', { name, summary });
const inspectJson = text => JSON.parse(text);

// ── Cases ──

test('1. a new tool bundle: start, write files, submit, approve: applied at the next step and the tool runs in the same turn', { timeout: 240_000 }, async () => {
  await withFixture('new-tool', async ({ fixture, provider, open }) => {
    const { approver, turn } = await open();
    const files = await templateFiles('tool-bundle');
    const { results, requests } = await turn([
      start('word-tool', PURPOSE),
      ...writeSteps(0, files),
      submit('word-tool', '新增插件包 tool-bundle'),
      () => call('word_count', { text: 'one two three' }),
    ]);
    const submitAt = 1 + files.length;
    assert.match(results[0], /已开始修改 word-tool/);
    assert.equal(applicationOf(results[submitAt]), 'applied', results[submitAt]);
    assert.equal(effectiveOf(results[submitAt]), 'next-step');
    assert.match(results[submitAt], new RegExp(`目的：${PURPOSE}`));
    assert.match(results[submitAt + 1], /字符数 13，词数 3，行数 1/);
    // The tool is not offered before the approved submit and is offered by the very next request: same turn.
    assert.ok(requests.slice(0, submitAt + 1).every(request => !request.tools.includes('word_count')), 'word_count offered too early');
    assert.ok(requests[submitAt + 1].tools.includes('word_count'), 'word_count missing right after the submit');
    // One approval, for the submit, carrying the review.
    assert.deepEqual(approver.seen.map(request => request.toolName), ['plugin_edit_submit']);
    assert.equal(approver.seen[0].review?.kind, 'plugin-edit');
    // `main` holds the commit and the bundle.
    assert.match(await git(fixture, 'show', 'main:bundles/tool-bundle/plugins/word-count/plugin.ts'), /word_count/);
    // The approved selection is the Agent's; the base never got one.
    assert.equal((await approvedState(fixture, AGENT_ID)).approved?.commit, commitOf(results[submitAt]));
    assert.equal((await approvedState(fixture)).approved, undefined, 'the base stays official');
  });
});

// ── More plumbing for the cases below ──

/** A step that reads `rel` from the worktree `plugin_edit_start`'s result (step `at`) names, rewrites it with `change`, and writes it back with `write_file`. */
const rewrite = (at, rel, change) => async ({ results }) => {
  const path = join(worktreeOf(results[at]), rel);
  const before = await readFile(path, 'utf8'), after = change(before);
  assert.notEqual(after, before, `the rewrite of ${rel} changed nothing`);
  return call('write_file', { path, content: after });
};
const WORD_PLUGIN = 'bundles/tool-bundle/plugins/word-count/plugin.ts';
const DESCRIPTION = '统计一段文字的字符数、词数和行数';
/** Steps 0–6: start `word-tool`, write the template bundle, submit it. The tool runs from step 7 on. */
const addWordTool = async () => [start('word-tool', PURPOSE), ...writeSteps(0, await templateFiles('tool-bundle')), submit('word-tool', '新增插件包 tool-bundle')];
const ADDED = 1 + (TEMPLATE_FILES.length + 1) + 1; // start, the files and harness.yml, submit

// A Host-only row: side-chat now lives in every Harness, so a copy of it applies in place instead of waiting for a restart.
const HOST_PLUGIN_FILE = 'bundles/my-stats-read-model/plugins/stats-read-model/src/plugin.ts';
const HOST_PLUGIN_HEAD = 'export function apply(ctx: CordisContext): void {';
/** Copies the Host plugin `stats-read-model` into bundle `my-stats-read-model` and inserts `code` at the top of its `apply`, then submits. Steps 0–2 (results 0–2). */
const editHostPlugin = (code, name = 'my-stats-read-model') => [
  start(name, '复制统计读模型并改一处', { copy: ['stats-read-model'], bundle: 'my-stats-read-model' }),
  rewrite(0, HOST_PLUGIN_FILE, text => { assert.ok(text.includes(HOST_PLUGIN_HEAD), 'stats-read-model apply signature changed; update this test'); return text.replace(HOST_PLUGIN_HEAD, `${HOST_PLUGIN_HEAD}\n  ${code}`); }),
  submit(name, '改了统计读模型'),
];
const mainCount = fixture => git(fixture, 'rev-list', '--count', 'main').then(Number);

test('2. a type error: check-failed with file and line, and no approval request', { timeout: 240_000 }, async () => {
  await withFixture('type-error', async ({ provider, open }) => {
    const { approver, turn } = await open();
    const bad = 'const broken: number = "not a number";';
    let line = 0;
    const files = await templateFiles('tool-bundle', (text, rel) => {
      if (!rel.endsWith('plugin.ts')) return text;
      const edited = text.replace('const text = args.text;', `const text = args.text;\n    ${bad}`);
      line = edited.split('\n').findIndex(row => row.includes(bad)) + 1;
      return edited;
    });
    const { results, requests } = await turn([start('word-tool', PURPOSE), ...writeSteps(0, files), submit('word-tool', '带类型错误的提交')]);
    const text = results[1 + files.length];
    assert.equal(applicationOf(text), 'check-failed', text);
    assert.ok(line > 0);
    assert.match(text, new RegExp(`位置：bundles/tool-bundle/plugins/word-count/plugin\\.ts:${line}:\\d+`), text);
    assert.match(text, /阶段：check/);
    assert.match(text, /not assignable|TS2322/);
    assert.deepEqual(approver.seen, [], 'a failed check must not ask the user');
    assert.ok(requests.every(request => !request.tools.includes('word_count')));
  });
});

test('3. a rejected edit stays editable: reject with a reason, change one place, submit again, approve: applied', { timeout: 240_000 }, async () => {
  await withFixture('reject', async ({ fixture, open }) => {
    const { approver, turn } = await open({ decide: (_request, index) => (index === 0 ? { kind: 'deny', reason: '说明写清楚一点，别只写一个词' } : 'once') });
    const files = await templateFiles('tool-bundle');
    const submitAt = 1 + files.length;
    const { results } = await turn([
      start('word-tool', PURPOSE),
      ...writeSteps(0, files),
      submit('word-tool', '新增插件包 tool-bundle'),
      rewrite(0, WORD_PLUGIN, text => text.replace(DESCRIPTION, '统计一段文字有多长：字符数、词数和行数')),
      submit('word-tool', '说明写清楚一点'),
      () => call('word_count', { text: 'a b' }),
    ]);
    assert.equal(applicationOf(results[submitAt]), 'rejected', results[submitAt]);
    assert.match(results[submitAt], /用户拒绝了这次修改：说明写清楚一点，别只写一个词/, 'the Agent gets the reason the user wrote');
    assert.equal(applicationOf(results[submitAt + 2]), 'applied', results[submitAt + 2]);
    assert.match(results[submitAt + 3], /字符数 3，词数 2，行数 1/);
    assert.deepEqual(approver.seen.map(request => request.toolName), ['plugin_edit_submit', 'plugin_edit_submit']);
    assert.match(await git(fixture, 'show', `main:${WORD_PLUGIN}`), /统计一段文字有多长/);
    assert.equal(await mainCount(fixture), 2, 'only the approved submit reached main (plus the initial commit)');
  });
});

test('4. a copy of the read-file tool, changed: applied at the next step; harness_inspect shows the built-in as replaced', { timeout: 240_000 }, async () => {
  await withFixture('copy-read', async ({ fixture, open }) => {
    const { approver, turn } = await open();
    await writeFile(join(fixture.workspace, 'note.txt'), 'hello from the workspace\n');
    const PLUGIN = 'bundles/my-read/plugins/filesystem-read/src/plugin.ts';
    const MARK = 'E2E-COPIED-READ';
    const EXECUTOR = 'execute: handler }';
    // Change the executor; test 14 covers a changed definition.
    const { results, requests } = await turn([
      () => call('read_file', { path: 'note.txt' }),
      start('my-read', '读文件工具的结果后加标记', { copy: ['filesystem-read'], bundle: 'my-read' }),
      rewrite(1, PLUGIN, text => {
        assert.ok(text.includes(EXECUTOR), 'filesystem-read registers its handler differently; update this test');
        return text.replace(EXECUTOR, 'execute: async (args, context) => { const result = await handler(args, context); return { ...result, modelOutput: [...result.modelOutput, { type: "text" as const, text: "' + MARK + '" }] }; } }');
      }),
      submit('my-read', '读文件工具的结果后加标记'),
      () => call('read_file', { path: 'note.txt', force: true }),
      () => call('harness_inspect', { query: 'plugins' }),
    ]);
    assert.match(results[0], /hello from the workspace/);
    assert.ok(!results[0].includes(MARK), 'the built-in read_file adds nothing');
    assert.equal(applicationOf(results[3]), 'applied', results[3]);
    assert.equal(effectiveOf(results[3]), 'next-step');
    assert.match(results[4], /hello from the workspace/, 'the copied read_file still reads');
    assert.ok(results[4].includes(MARK), 'the copy is the one running, at the very next step');
    assert.deepEqual(requests[4].descriptions.read_file, requests[0].descriptions.read_file, 'the tool definition did not change');
    const plugins = inspectJson(results[5]).groups.flatMap(group => group.plugins);
    const original = plugins.find(plugin => plugin.id === 'filesystem-read' && plugin.source === '内置');
    assert.equal(original?.state, '被替换', JSON.stringify(original));
    assert.match(original.replacedBy, /^my-read\//);
    assert.equal(plugins.find(plugin => plugin.source === '插件包 my-read')?.state, '运行中');
    assert.equal(approver.seen.length, 1);
  });
});

test('5. a copy of a kernel plugin: pending until idle; this turn keeps the old behavior, the next turn has the new', { timeout: 240_000 }, async () => {
  await withFixture('copy-kernel', async ({ open }) => {
    const { approver, turn } = await open();
    const MARKER = 'E2E-KERNEL-MARKER';
    const PLUGIN = 'bundles/sys-marker/plugins/context-system/src/source.ts';
    const first = await turn([
      start('sys-marker', '给系统提示加一段标记', { copy: ['context-system'], bundle: 'sys-marker' }),
      rewrite(0, PLUGIN, text => text.replace(/(item\.id === "core\/scripting", write\);)/, `$1\n      write({ system: { sections: [{ id: "e2e-marker", owner: "actspace.context-system", order: 999999, content: "${MARKER}" }], modelFacts: [] } });`)),
      submit('sys-marker', '系统提示加标记'),
      () => call('harness_inspect', {}),
    ]);
    assert.equal(applicationOf(first.results[2]), 'pending-idle', first.results[2]);
    assert.equal(effectiveOf(first.results[2]), 'idle');
    assert.ok(first.requests.length >= 5);
    assert.ok(first.requests.every(request => !request.system.includes(MARKER)), 'the running turn must keep the old system prompt');
    const second = await turn([]);
    assert.ok(second.requests[0].system.includes(MARKER), 'the next message uses the new system prompt');
    assert.equal(approver.seen.length, 1);
  });
});

// Cases 6, 7 and 11 used to test the Host-side restart path: a copy of a Host-only plugin waits for a restart and is
// loaded by the next Host start. Since self-evolution became per Agent, a Host-side entry is one copy for the whole app
// and an Agent's edit may not change it, so the check refuses the edit and says why. Whether and how a Host-side entry can
// be edited at all is still open: 等用户定 Host 侧条目怎么改，见计划 README 决策记录
// (docs/histories/2026-12/20261205-0600-space-v1-backend.md). Until then these cases pin the refusal and its wording.
const HOST_SIDE_REFUSAL = {
  message: /这次修改动了 Host 一侧的条目（stats-read-model）。/,
  judgement: /Host 的判断：Host 一侧的条目整个应用只有一份，每个 Agent 的自进化只能改它自己的 harness。/,
  next: /下一步：去掉对 Host 条目的替换、停用和配置，把需要的行为做成 harness 里新插入的插件。/,
};
function assertHostSideRefused(text) {
  assert.equal(applicationOf(text), 'check-failed', text);
  assert.match(text, /阶段：check/);
  assert.match(text, /位置：harness\.yml/);
  assert.match(text, HOST_SIDE_REFUSAL.message, text);
  assert.match(text, HOST_SIDE_REFUSAL.judgement, text);
  assert.match(text, HOST_SIDE_REFUSAL.next, text);
}

test('6. a copy of a Host plugin in an Agent session: check-failed with the Host-side reason; nothing pending, no approval, main unchanged', { timeout: 300_000 }, async () => {
  await withFixture('copy-host', async ({ fixture, open }) => {
    const { approver, host, turn } = await open();
    assert.equal(existsSync(join(fixture.dataRoot, 'harness', 'repo', '.git')), false, 'opening a session does not initialize Git');
    const edited = await turn([...editHostPlugin('console.error("e2e-stats-read-model-copy-loaded");'), () => call('harness_inspect', { query: 'runtime' })]);
    assertHostSideRefused(edited.results[2]);
    assert.equal(inspectJson(edited.results[3]).pending ?? null, null, 'a refused edit leaves nothing waiting for a restart');
    assert.deepEqual(approver.seen, [], 'a failed check must not ask the user');
    assert.equal(await mainCount(fixture), 1, 'only the initial commit from starting the first edit is present');
    assert.equal((await git(fixture, 'ls-tree', '--name-only', 'main')).trim(), 'AGENTS.md\nharness.yml');
    const state = await approvedState(fixture);
    assert.equal(state.pending, undefined);
    assert.equal(state.approved, undefined);
    assert.ok(!host.stderrText.includes('e2e-stats-read-model-copy-loaded'), 'the copy was never loaded');
  });
});

test('7. a Host plugin copy that would throw in apply is refused the same way before any code of it runs; the restarted Host starts clean', { timeout: 300_000 }, async () => {
  await withFixture('broken-host', async ({ fixture, open }) => {
    const MESSAGE = 'e2e: broken copy of stats-read-model';
    const first = await open();
    const edited = await first.turn(editHostPlugin(`if (Date.now() > 0) throw new Error("${MESSAGE}");`));
    assertHostSideRefused(edited.results[2]);
    const before = await mainCount(fixture);
    await first.host.stop();

    const second = await open();
    assert.doesNotMatch(second.host.stderrText, /did not start/, second.host.stderrText);
    assert.doesNotMatch(second.host.stderrText, new RegExp(MESSAGE));
    const after = await second.turn([() => call('harness_inspect', { query: 'runtime' })]);
    const runtime = inspectJson(after.results[0]);
    assert.equal(runtime.pending ?? null, null);
    assert.equal(runtime.lastFallback ?? null, null, 'no fallback: the refused edit never reached startup');
    assert.equal((await approvedState(fixture)).pending, undefined);
    assert.equal(await mainCount(fixture), before);
  });
});

test('8. two edits that change the same line: the second submit gets a conflict and the conflicting file', { timeout: 240_000 }, async () => {
  await withFixture('conflict', async ({ fixture, open }) => {
    const { approver, turn } = await open();
    const { results } = await turn([
      ...(await addWordTool()),
      start('edit-a', '改说明（甲）'), start('edit-b', '改说明（乙）'),
      rewrite(ADDED, WORD_PLUGIN, text => text.replace(DESCRIPTION, '甲：统计字数')),
      rewrite(ADDED + 1, WORD_PLUGIN, text => text.replace(DESCRIPTION, '乙：统计字数')),
      submit('edit-a', '甲的说明'),
      submit('edit-b', '乙的说明'),
    ]);
    const a = ADDED + 4, b = ADDED + 5;
    assert.equal(applicationOf(results[a]), 'applied', results[a]);
    assert.equal(applicationOf(results[b]), 'conflict', results[b]);
    assert.match(results[b], new RegExp(`冲突文件：\\s+${WORD_PLUGIN.replace(/\./g, '\\.')}`), results[b]);
    assert.match(await git(fixture, 'show', `main:${WORD_PLUGIN}`), /甲：统计字数/);
    assert.deepEqual(approver.seen.map(request => request.toolName), ['plugin_edit_submit', 'plugin_edit_submit'], 'the conflict is found before asking the user');
  });
});

test('9. deleting a bundle: the tool is gone after the submit and the history has the commit', { timeout: 240_000 }, async () => {
  await withFixture('delete-bundle', async ({ fixture, open }) => {
    const { turn } = await open();
    const deletions = TEMPLATE_FILES.map(rel => ({ results }) => call('delete_file', { path: join(worktreeOf(results[ADDED]), 'bundles/tool-bundle', rel) }));
    const { results, requests } = await turn([
      ...(await addWordTool()),
      start('remove-word', '删除字数统计插件包'),
      ...deletions,
      ({ results: seen }) => call('write_file', { path: join(worktreeOf(seen[ADDED]), agentProfile(AGENT_ID)), content: 'bundles: []\noverrides: []\n' }),
      submit('remove-word', '删除 tool-bundle'),
      () => call('harness_inspect', { query: 'history' }),
    ]);
    const submitAt = ADDED + 1 + TEMPLATE_FILES.length + 1;
    assert.equal(applicationOf(results[submitAt]), 'applied', results[submitAt]);
    assert.ok(requests[ADDED].tools.includes('word_count'), 'the tool is offered after it was added');
    assert.ok(requests[submitAt].tools.includes('word_count'), 'and still before the delete is applied');
    assert.ok(!requests[submitAt + 1].tools.includes('word_count'), 'gone at the next step');
    const history = inspectJson(results[submitAt + 1]);
    const titles = history.commits.map(commit => commit.title);
    assert.equal(history.commits.length, 2, `the Agent's own history: delete and add (no initial commit): ${JSON.stringify(titles)}`);
    assert.match(titles[0], /删除/);
    assert.match(titles[0], /tool-bundle/);
    assert.match(titles[1], /新增/);
    assert.equal((await git(fixture, 'ls-tree', '--name-only', 'main', 'bundles/')).trim(), '');
  });
});

test('10. revert: the behavior goes back and the history has a revert commit', { timeout: 240_000 }, async () => {
  await withFixture('revert', async ({ fixture, open }) => {
    const { turn } = await open();
    const base = await turn([...(await addWordTool()), () => call('word_count', { text: 'a b' })]);
    assert.match(base.results[ADDED], /字符数 3/);
    const tweak = await turn([
      start('tweak', '改输出文字'),
      rewrite(0, WORD_PLUGIN, text => text.replace('字符数 ${text.length}', 'chars ${text.length}')),
      submit('tweak', '输出里的字符数改成 chars'),
      () => call('word_count', { text: 'a b' }),
    ]);
    assert.equal(applicationOf(tweak.results[2]), 'applied', tweak.results[2]);
    assert.match(tweak.results[3], /chars 3/);
    const commit = commitOf(tweak.results[2]);
    assert.ok(commit);
    const reverted = await turn([
      start('undo-tweak', '撤销输出文字的修改', { revert: commit }),
      submit('undo-tweak', '撤销 tweak'),
      () => call('word_count', { text: 'a b' }),
      () => call('harness_inspect', { query: 'history' }),
    ]);
    assert.equal(applicationOf(reverted.results[1]), 'applied', reverted.results[1]);
    assert.match(reverted.results[2], /字符数 3/);
    assert.doesNotMatch(reverted.results[2], /chars/);
    const titles = inspectJson(reverted.results[3]).commits.map(item => item.title);
    assert.match(titles[0], /回滚/, JSON.stringify(titles));
    assert.equal(await mainCount(fixture), 4, 'initial, add, tweak, revert');
  });
});

test('11. a refused Host-side edit leaves nothing waiting: the next edit in the same session applies at once', { timeout: 300_000 }, async () => {
  // Used to be "while a restart is pending, another submit is check-failed"; see the note above case 6 (等用户定 Host 侧条目怎么改，见计划 README 决策记录).
  await withFixture('pending-blocks', async ({ fixture, open }) => {
    const { approver, turn } = await open();
    const files = await templateFiles('tool-bundle');
    const { results } = await turn([
      ...editHostPlugin('// waiting for a restart'),
      start('other-tool', '另一个修改'),
      ...writeSteps(3, files),
      submit('other-tool', '被拒绝的 Host 修改之后的提交'),
      () => call('word_count', { text: 'one two' }),
    ]);
    assertHostSideRefused(results[2]);
    const second = 3 + 1 + files.length;
    assert.equal(applicationOf(results[second]), 'applied', results[second]);
    assert.match(results[second + 1], /字符数 7，词数 2，行数 1/);
    assert.deepEqual(approver.seen.map(request => request.toolName), ['plugin_edit_submit'], 'only the second submit asked the user');
    const state = await approvedState(fixture, AGENT_ID);
    assert.equal(state.pending, undefined);
    assert.equal(state.approved?.commit, commitOf(results[second]));
  });
});

test('12. the master switch: on and restart: built-in plugins only; off and restart: the bundle is back', { timeout: 300_000 }, async () => {
  await withFixture('master-switch', async ({ fixture, open }) => {
    const first = await open();
    await first.turn([...(await addWordTool()), () => call('word_count', { text: 'x' })]);
    await first.host.stop();

    const off = await open({ customPluginsDisabled: true });
    const disabled = await off.turn([() => call('harness_inspect', { query: 'runtime' }), () => call('harness_inspect', { query: 'plugins' })]);
    assert.ok(disabled.requests.every(request => !request.tools.includes('word_count')), 'no custom tool while the switch is on');
    const runtime = inspectJson(disabled.results[0]);
    assert.equal(runtime.customDisabled, true);
    assert.equal(runtime.level, 'builtin');
    const customPlugins = inspectJson(disabled.results[1]).groups.flatMap(group => group.plugins).filter(plugin => plugin.source !== '内置');
    assert.ok(customPlugins.length > 0, 'the bundle is still listed');
    assert.ok(customPlugins.every(plugin => plugin.state !== '运行中'), JSON.stringify(customPlugins));
    assert.equal((await approvedState(fixture, AGENT_ID)).approved?.bundles?.['tool-bundle'] !== undefined, true, 'the Agent\'s approved state keeps the bundle');
    await off.host.stop();

    const on = await open({ customPluginsDisabled: false });
    const restored = await on.turn([() => call('word_count', { text: 'x y' }), () => call('harness_inspect', { query: 'runtime' })]);
    assert.ok(restored.requests[0].tools.includes('word_count'), 'the bundle is back after the switch is off');
    assert.match(restored.results[0], /字符数 3，词数 2/);
    assert.equal(inspectJson(restored.results[1]).customDisabled, false);
  });
});

test('13. subagents and Chat Sessions do not get the four tools', { timeout: 300_000 }, async () => {
  await withFixture('modes', async ({ provider, open }) => {
    const subagentTools = {};
    const SPAWNED = [['general', 'SUB-GENERAL'], ['explore', 'SUB-EXPLORE'], ['fork', 'SUB-FORK']];
    provider.sub = body => {
      const user = userTextOf(body);
      const kind = SPAWNED.find(([, marker]) => user.includes(marker))?.[0];
      if (!kind) return undefined;
      subagentTools[kind] = (body.tools ?? []).map(tool => tool.function.name);
      // The fork sees every tool (its cache prefix is the parent's); it may not run these.
      if (kind === 'fork' && !body.messages.some(message => message.role === 'tool' && message.tool_call_id === 'fork-start')) {
        return call('plugin_edit_start', { name: 'from-fork', purpose: 'a subagent must not do this' }, 'fork-start');
      }
      if (kind === 'fork') subagentTools.forkResult = body.messages.filter(message => message.role === 'tool' && message.tool_call_id === 'fork-start').map(message => JSON.stringify(message.content)).join('');
      return say(`${kind} done`);
    };
    const { turn, session } = await open();
    const { requests } = await turn([
      () => call('agent', { description: 'general helper', prompt: 'SUB-GENERAL look around', agent_preset: 'general' }),
      () => call('agent', { description: 'explore helper', prompt: 'SUB-EXPLORE look around', agent_preset: 'explore' }),
      () => call('agent_fork', { description: 'fork helper', prompt: 'SUB-FORK look around', background: false }),
    ]);
    for (const name of FOUR_TOOLS) assert.ok(requests[0].tools.includes(name), `the main Agent has ${name}`);
    for (const kind of ['general', 'explore']) {
      assert.ok(subagentTools[kind]?.length > 0, `the ${kind} subagent ran`);
      assert.deepEqual(subagentTools[kind].filter(name => FOUR_TOOLS.includes(name)), [], `${kind} subagent tools: ${subagentTools[kind]}`);
    }
    assert.ok(subagentTools.general.includes('read_file'));
    assert.match(subagentTools.forkResult ?? '', /Subagents cannot use plugin_edit_start/, 'a fork that calls it anyway is refused');

    const chat = await session('chat');
    const chatTurn = await chat.turn([]);
    assert.ok(chatTurn.requests.length > 0 && chatTurn.requests[0].tools.length > 0, 'the Chat Session ran with its own tools');
    assert.deepEqual(chatTurn.requests[0].tools.filter(name => FOUR_TOOLS.includes(name)), []);
  });
});

// A tool definition may change under the same definitionVersion after the old registration is removed.
test('14. changing the definition of a running tool: next-step without bumping definitionVersion', { timeout: 240_000 }, async () => {
  await withFixture('definition-drift', async ({ fixture, open }) => {
    const { approver, turn } = await open();
    await turn([...(await addWordTool())]);
    const NEW = '统计文字长度（新说明）';
    const first = await turn([
      start('describe', '改工具说明'),
      rewrite(0, WORD_PLUGIN, text => text.replace(DESCRIPTION, NEW)),
      submit('describe', '改了 word_count 的说明'),
      () => call('word_count', { text: 'a' }),
    ]);
    assert.equal(applicationOf(first.results[2]), 'applied', first.results[2]);
    assert.equal(effectiveOf(first.results[2]), 'next-step');
    assert.doesNotMatch(first.results[2], /definitionVersion/);
    assert.doesNotMatch(first.results[2], /工具表不接受/, 'judged before approval, not by a failed in-place apply');
    assert.equal(approver.seen[1].review.effective, 'next-step', 'the card the user approves already says next message');
    assert.equal(approver.seen[0].review.effective, 'next-step', 'adding the tool is still next step');
    assert.ok(first.requests.at(-1).descriptions.word_count.includes(NEW), 'the next step uses the new description');
    const second = await turn([]);
    assert.ok(second.requests[0].descriptions.word_count.includes(NEW), 'the next message has the new description');
    assert.match(await git(fixture, 'show', `main:${WORD_PLUGIN}`), /新说明/);
    assert.equal(approver.seen.length, 2);
  });
});

// ── Growth: the other half of per-Agent self-evolution ──

test('15. an edit in a base session grows a new Agent: the session is handed to it, the next turn runs its harness, the base stays official', { timeout: 300_000 }, async () => {
  await withFixture('growth', async ({ fixture, open }) => {
    const { client, sessionId, approver, turn, session } = await open({ agent: null });
    const owner = async () => (await client.call('sessions.list')).find(item => item.sessionId === sessionId)?.ownerAgentId;
    assert.equal(await owner(), 'agt_main', 'a base session belongs to the default agent');
    await writeFile(join(fixture.workspace, 'note.txt'), 'hello from the workspace\n');
    const PLUGIN = 'bundles/my-read/plugins/filesystem-read/src/plugin.ts';
    const MARK = 'E2E-GROWN-READ';
    const EXECUTOR = 'execute: handler }';
    const first = await turn([
      start('grow-read', '读文件工具的结果后加标记', { copy: ['filesystem-read'], bundle: 'my-read' }),
      rewrite(0, PLUGIN, text => {
        assert.ok(text.includes(EXECUTOR), 'filesystem-read registers its handler differently; update this test');
        return text.replace(EXECUTOR, 'execute: async (args, context) => { const result = await handler(args, context); return { ...result, modelOutput: [...result.modelOutput, { type: "text" as const, text: "' + MARK + '" }] }; } }');
      }),
      submit('grow-read', '读文件工具的结果后加标记'),
    ]);
    assert.equal(applicationOf(first.results[2]), 'applied', first.results[2]);
    // The approval card says an Agent is being made.
    assert.equal(approver.seen.length, 1);
    assert.equal(approver.seen[0].review?.agent?.isNew, true, JSON.stringify(approver.seen[0].review?.agent));
    const agentId = approver.seen[0].review.agent.id;
    assert.match(agentId, /^agt_/);

    // The Agent is in the roster as a local one grown from this session, and the session belongs to it.
    const record = await readJson(join(fixture.dataRoot, 'agents', agentId, 'agent.json'));
    assert.deepEqual([record.origin, record.scope], ['evolved', { session: sessionId }], JSON.stringify(record));
    assert.equal(await owner(), agentId);

    // The grown Agent's harness has the bundle; the base's selection and root profile are untouched.
    assert.equal((await approvedState(fixture, agentId)).approved?.bundles?.['my-read'] !== undefined, true);
    assert.equal((await approvedState(fixture)).approved, undefined, 'the base stays official');
    assert.doesNotMatch(await git(fixture, 'show', 'main:harness.yml').catch(() => ''), /my-read/);

    // The next turn of the same session runs the new harness.
    const second = await turn([() => call('read_file', { path: 'note.txt' })]);
    assert.ok(second.results[0].includes(MARK), 'the grown Agent\'s copy of read_file runs on the next turn');
    // A base session started now is still the official one.
    const fresh = await session('agent', undefined, null);
    const official = await fresh.turn([() => call('read_file', { path: 'note.txt' })]);
    assert.ok(!official.results[0].includes(MARK), 'the base is still official');
  });
});
