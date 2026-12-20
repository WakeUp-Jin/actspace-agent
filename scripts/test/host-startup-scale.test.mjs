// Host 启动的规模测试：数据目录里的会话变多、变长，Host 启动到报告就绪为止读的文件数和字节数不能跟着涨。
// 真的把 Host 启动起来量（先 pnpm build:deps），只数读了哪些文件、多少字节，不量毫秒。
// 前两条核对计数本身靠得住，后两条才是规模对比。带附件的会话现在还不满足这一条，没有放进来，见 docs/exec-plans/perf-backlog.md 的 S7。
// 改到这些目录时 pnpm test:changed 会带上这个文件：apps/cli/、packages/host/agent-host/、packages/core/runtime/、packages/core/agent-service/、
// packages/session/session-persistence-jsonl/、packages/stats/stats-read-model/。别的包的改动由全量测试和 CI 量。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createSession, journalPath, makeFixture, startHost, summarize, writeSessions } from "./fixtures/host-startup-reads.mjs";

const exec = promisify(execFile);
let fixture, templateId;
before(async () => {
  fixture = await makeFixture();
  templateId = await createSession(fixture);
});
after(async () => { await fixture?.close(); });

/** 把 Host 启动一次，返回它到报告就绪为止读了什么。 */
async function readsUntilReady() {
  const host = await startHost(fixture);
  try {
    const summary = summarize(fixture, host.reads().before);
    assert.deepEqual(summary.unknown, [], "有读取对不上路径：read-trace-hook.mjs 漏了一种打开文件的办法");
    assert.ok(summary.bytes > 0, "启动到就绪一次读取都没有记到");
    return summary;
  } finally {
    await host.stop();
  }
}

/** 两次启动读的东西要一模一样。不一样时逐种文件列出差别。 */
function assertSameReads(small, large, what) {
  const changed = [];
  const show = (total) => total ? `${total.files} 个文件、${total.bytes} 字节` : "没有读";
  for (const kind of new Set([...small.kinds.keys(), ...large.kinds.keys()])) {
    const then = small.kinds.get(kind), now = large.kinds.get(kind);
    if (then?.files !== now?.files || then?.bytes !== now?.bytes) changed.push(`  ${kind}：${show(then)} → ${show(now)}`);
  }
  if (changed.length > 0) assert.fail(`${what}，Host 启动到就绪读的东西跟着变了（启动时的工作量不能随数据量增长，见 docs/coding-standards/perf-memory-conventions.md 第 11 条）：\n${changed.join("\n")}`);
}

test("读取计数：每种读法都数到，而且只数一次", async () => {
  const sample = join(fixture.temp, "sample.txt");
  const trace = join(fixture.temp, "cases.jsonl");
  writeFileSync(sample, "一行文字\n".repeat(2_000));
  const fixtures = new URL("./fixtures/", import.meta.url);
  await exec(process.execPath, ["--import", new URL("read-trace-hook.mjs", fixtures).href, fileURLToPath(new URL("read-trace-cases.mjs", fixtures)), sample], { env: { ...process.env, ACTSPACE_READ_TRACE: trace } });
  const counted = new Map();
  let current;
  for (const line of readFileSync(trace, "utf8").trimEnd().split("\n")) {
    const entry = JSON.parse(line);
    if (entry.case) counted.set(current = entry.case, 0);
    else if (entry.path === sample) counted.set(current, counted.get(current) + entry.bytes);
    else assert.ok(!entry.path.startsWith("fd:"), `「${current}」有一次读取对不上路径：${entry.path}`);
  }
  const size = statSync(sample).size;
  assert.ok(counted.size >= 18, `只跑了 ${counted.size} 种读法`);
  const wrong = [...counted].filter(([, bytes]) => bytes !== size).map(([name, bytes]) => `  ${name}：文件 ${size} 字节，数到 ${bytes} 字节`);
  if (wrong.length > 0) assert.fail(`read-trace-hook.mjs 有读法没数到或者数重了：\n${wrong.join("\n")}`);
});

test("读取计数：Host 打开一个会话，读它的日志被数到了", async () => {
  const [sessionId] = writeSessions(fixture, templateId, { count: 1, events: 1_000 });
  const host = await startHost(fixture);
  try {
    const client = await host.connect();
    const page = await client.call("sessions.page", { sessionId });
    const events = readFileSync(journalPath(fixture, sessionId), "utf8").trimEnd().split("\n").length - 1;
    assert.equal(page.snapshot.throughJournalSeq, events - 1, "Host 没有把合成的会话当成一个完整的会话读出来");
    const read = host.reads().after.get(journalPath(fixture, sessionId));
    assert.ok(read?.bytes >= statSync(journalPath(fixture, sessionId)).size, `打开会话要把日志读一遍，只记到 ${read?.bytes ?? 0} 字节`);
  } finally {
    await host.stop();
  }
});

test("会话从 100 个加到 1,000 个，Host 启动到就绪读的文件和字节不变", async () => {
  writeSessions(fixture, templateId, { count: 100 });
  const small = await readsUntilReady();
  writeSessions(fixture, templateId, { count: 900 });
  assertSameReads(small, await readsUntilReady(), "会话从 100 个加到 1,000 个");
});

test("会话从 1,000 条事件加到 10,000 条，Host 启动到就绪读的文件和字节不变", async () => {
  const sessionIds = writeSessions(fixture, templateId, { count: 3, events: 1_000 });
  const small = await readsUntilReady();
  writeSessions(fixture, templateId, { sessionIds, events: 10_000 });
  assertSameReads(small, await readsUntilReady(), "3 个会话各从 1,000 条事件加到 10,000 条");
});
