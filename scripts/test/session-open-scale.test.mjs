// 打开会话的规模测试：Host 打开一个还没打开的会话，把它的日志读几遍是固定的，不能再多出一遍。
// 真的把 Host 启动起来量（先 pnpm build:deps），只数读了多少字节，不量毫秒。读取怎么数见 host-startup-scale.test.mjs 的前两条。
// 每一遍是谁读的见 docs/exec-plans/perf-backlog.md 的 S11。
// 改到这些目录时 pnpm test:changed 会带上这个文件：apps/cli/、packages/host/agent-host/、packages/core/runtime/、packages/core/agent-service/、
// packages/session/session-persistence-jsonl/、packages/session/session-persistence/、packages/session/session-journal/、
// packages/session/session-projection-cache/、packages/background-tasks/background-tasks/、packages/subagent/subagent/。
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import test, { after, before } from "node:test";
import { createSession, journalPath, makeFixture, startHost, writeSessions } from "./fixtures/host-startup-reads.mjs";

/** 打开着的会话在内存里留最后这么多条事件，更早的要用时从文件读（packages/session/session-journal/src/journal.ts）。 */
const RETAINED_EVENTS = 512;
let fixture, templateId;
before(async () => {
  fixture = await makeFixture();
  templateId = await createSession(fixture);
});
after(async () => { await fixture?.close(); });

const eventCount = (sessionId) => readFileSync(journalPath(fixture, sessionId), "utf8").trimEnd().split("\n").length - 1;

/**
 * 把 Host 启动一次，用 `tasks.command` 的 snapshot 依次打开这几个还没打开的会话，再让 Host 退出。
 * 返回每个会话的日志被读了多少遍：读的字节数除以打开之前日志的大小。Host 退出之后才数，写到一半的读取记录不会漏。
 */
async function passesToOpen(sessionIds) {
  const sizes = sessionIds.map((sessionId) => statSync(journalPath(fixture, sessionId)).size);
  const host = await startHost(fixture);
  try {
    const client = await host.connect();
    for (const sessionId of sessionIds) {
      const { snapshot } = await client.call("tasks.command", { sessionId, op: "snapshot" });
      assert.equal(snapshot.sessionId, sessionId);
    }
  } finally {
    await host.stop();
  }
  const { before: untilReady, after: afterReady } = host.reads();
  for (const path of [...untilReady.keys(), ...afterReady.keys()]) assert.ok(!path.startsWith("fd:"), `有读取对不上路径：${path}`);
  return sessionIds.map((sessionId, index) => {
    assert.equal(untilReady.get(journalPath(fixture, sessionId)), undefined, "Host 启动到就绪不该读这个会话的日志");
    return (afterReady.get(journalPath(fixture, sessionId))?.bytes ?? 0) / sizes[index];
  });
}

test("打开一个还没打开的会话：整份日志读两遍，留在内存里放不下的那部分另外再读六遍，不随日志变长多出一遍", async () => {
  const [short] = writeSessions(fixture, templateId, { count: 1, events: 400 });
  const [long] = writeSessions(fixture, templateId, { count: 1, events: 5_000 });
  assert.ok(eventCount(short) <= RETAINED_EVENTS, `短会话要整个留得在内存里，实际有 ${eventCount(short)} 条事件`);
  assert.ok(eventCount(long) > 8 * RETAINED_EVENTS, `长会话的大部分事件要留不在内存里，实际只有 ${eventCount(long)} 条事件`);

  const [shortPasses, longPasses] = await passesToOpen([short, long]);
  assert.ok(shortPasses >= 1 && longPasses >= 1, `对照：打开会话至少要把日志读一遍，只数到 ${shortPasses.toFixed(2)} 遍和 ${longPasses.toFixed(2)} 遍`);
  // 两遍：打开之前先查这个会话归哪个 Agent（冷读一遍），存储层拿到写锁之后再读一遍。
  assert.ok(shortPasses < 2.2, `事件都留在内存里的会话，打开它要把日志整份读两遍，实际读了 ${shortPasses.toFixed(2)} 遍（多出来的每一遍是谁读的，对着 docs/exec-plans/perf-backlog.md 的 S11 查）`);
  // 另外六遍各读留不在内存里的那一段，比整份日志短一点，所以合起来不到八遍。
  assert.ok(longPasses < 8, `事件留不在内存里的长会话，打开它读日志不到八遍，实际读了 ${longPasses.toFixed(2)} 遍（多出来的每一遍是谁读的，对着 docs/exec-plans/perf-backlog.md 的 S11 查）`);
});
