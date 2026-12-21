// 列会话的规模测试：Host 重启之后第一次列会话，没变过的会话只看日志的头尾，读的字节不能跟着会话变长。
// 真的把 Host 启动起来量（先 pnpm build:deps），只数读了哪些文件、多少字节，不量毫秒。读取怎么数见 host-startup-scale.test.mjs 的前两条。
// sessions.list 走会话控制器的摘要缓存（cache/session-summaries.json），sessions.browse 走统计读模型和日志描述符，两条路各量一次。
// 改到这些目录时 pnpm test:changed 会带上这个文件：packages/host/agent-host/、packages/core/runtime/、
// packages/session/session-persistence-jsonl/、packages/session/session-projection-cache/、packages/stats/stats-read-model/。
import assert from "node:assert/strict";
import { rmSync, statSync } from "node:fs";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { createSession, journalPath, makeFixture, startHost, writeSessions } from "./fixtures/host-startup-reads.mjs";

/** 日志描述符和版本指纹每次读的一块。 */
const BLOCK = 4096;
let fixture, templateId;
before(async () => {
  fixture = await makeFixture();
  // 这个会话是 Host 自己建的、跑完一轮、正常退出时关掉的。
  templateId = await createSession(fixture);
});
after(async () => { await fixture?.close(); });

const summariesPath = () => join(fixture.dataRoot, "cache", "session-summaries.json");
const journalSize = (sessionId) => statSync(journalPath(fixture, sessionId)).size;

/**
 * 把 Host 启动一次，就绪后调一次 `method`，再让 Host 退出。返回调用的结果，和就绪之后每个会话的日志各读了多少字节
 * （按会话 id 记，没读过的会话不在里面）。Host 退出之后才数，写到一半的读取记录不会漏。
 */
async function firstCall(method) {
  const host = await startHost(fixture);
  let result;
  try {
    const client = await host.connect();
    result = await client.call(method, {});
  } finally {
    await host.stop();
  }
  const journals = new Map();
  for (const [path, { bytes }] of host.reads().after) {
    assert.ok(!path.startsWith("fd:"), `有读取对不上路径：${path}`);
    const match = /[\\/]sessions[\\/]([^\\/]+)[\\/]journal\.jsonl$/.exec(path);
    if (match) journals.set(match[1], bytes);
  }
  return { result, journals };
}

/** 这几个会话的日志各读了多少字节，写成可以直接比的样子。 */
const readsOf = (journals, sessionIds) => sessionIds.map((sessionId) => journals.get(sessionId) ?? 0);

test("Host 自己写过、正常关掉的会话，重启后第一次 sessions.list 不重读它的日志，列出来的和整份读出来的一样", async () => {
  const warm = await firstCall("sessions.list");
  assert.equal(warm.journals.get(templateId), BLOCK, "上一次运行关掉会话时留了摘要，这次只该读日志末尾的一块来确认它没变");

  rmSync(summariesPath());
  const cold = await firstCall("sessions.list");
  assert.ok(cold.journals.get(templateId) >= journalSize(templateId), "对照：没有摘要缓存时要把日志整份读一遍");
  assert.deepEqual(warm.result, cold.result);
});

test("会话从 1,000 条事件加到 10,000 条，重启后第一次 sessions.list 读的日志不变", async () => {
  const sessionIds = writeSessions(fixture, templateId, { count: 3, events: 1_000 });
  const cold = await firstCall("sessions.list");
  for (const sessionId of sessionIds) assert.ok(cold.journals.get(sessionId) >= journalSize(sessionId), "对照：第一次见到的会话要整份读一遍");
  const small = await firstCall("sessions.list");
  assert.deepEqual(small.result, cold.result);

  writeSessions(fixture, templateId, { sessionIds, events: 10_000 });
  const changed = await firstCall("sessions.list");
  for (const sessionId of sessionIds) assert.ok(changed.journals.get(sessionId) >= journalSize(sessionId), "日志变了，旧摘要不能再用，要重新整份读");
  assert.notDeepEqual(changed.result, small.result, "列出来的要是变长之后的会话");
  const large = await firstCall("sessions.list");
  assert.deepEqual(large.result, changed.result);

  assert.deepEqual(readsOf(small.journals, sessionIds), sessionIds.map(() => BLOCK), "没变过的会话只读日志末尾的一块");
  assert.deepEqual(readsOf(large.journals, sessionIds), readsOf(small.journals, sessionIds),
    "会话变长之后，重启后第一次列会话读的日志跟着变了（见 docs/coding-standards/perf-memory-conventions.md 第 11 条）");
});

test("会话从 1,000 条事件加到 10,000 条，重启后第一次 sessions.browse 读的日志不变", async () => {
  const sessionIds = writeSessions(fixture, templateId, { count: 3, events: 1_000 });
  // 第一次见到这些会话：统计读模型把它们的事件读进自己的缓存库。
  const cold = await firstCall("sessions.browse");
  for (const sessionId of sessionIds) assert.ok(cold.journals.get(sessionId) >= journalSize(sessionId), "对照：第一次见到的会话要整份读一遍");
  const small = await firstCall("sessions.browse");
  assert.deepEqual(small.result, cold.result);

  writeSessions(fixture, templateId, { sessionIds, events: 10_000 });
  await firstCall("sessions.browse");
  const large = await firstCall("sessions.browse");

  // 日志描述符读文件头所在的那几块，加上末尾的一块；文件头不随会话变长。
  for (const bytes of readsOf(small.journals, sessionIds)) assert.ok(bytes > 0 && bytes <= 4 * BLOCK, `没变过的会话只读日志的头尾，实际读了 ${bytes} 字节`);
  assert.deepEqual(readsOf(large.journals, sessionIds), readsOf(small.journals, sessionIds),
    "会话变长之后，重启后第一次 sessions.browse 读的日志跟着变了（见 docs/coding-standards/perf-memory-conventions.md 第 11 条）");
});
