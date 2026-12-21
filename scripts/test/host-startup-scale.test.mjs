// Host 启动的规模测试：数据目录里的会话变多、变长，Host 启动到报告就绪为止读的文件数和字节数不能跟着涨。
// 真的把 Host 启动起来量（先 pnpm build:deps），只数读了哪些文件、多少字节，不量毫秒。
// 前两条核对计数本身靠得住，后面才是规模对比。带附件的会话单独两条：提交确认过的附件启动时不读；没有待核对名单的旧数据只在头一次启动核对一遍。
// 最后两条不比规模，守两处固定的开销：发布过的插件制品启动时不重写一遍；Host 空着的时候不反复重读自己的写锁。
// 改到这些目录时 pnpm test:changed 会带上这个文件：apps/cli/、packages/host/agent-host/、packages/core/runtime/、packages/core/agent-service/、
// packages/session/session-persistence-jsonl/、packages/stats/stats-read-model/、packages/composition/cordis-adapter/。别的包的改动由全量测试和 CI 量。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { attachmentsOf, createSession, journalPath, makeFixture, startHost, summarize, uploadsRoot, writeSessions } from "./fixtures/host-startup-reads.mjs";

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

/** 启动到就绪这一段读过的会话日志和附件状态文件。提交已经确认的附件，启动时不用再看它和它的会话。 */
function sessionReads(summary) {
  return [...summary.kinds].filter(([kind]) => kind.startsWith("data/sessions/") || kind.startsWith("data/host-uploads/<id>/"))
    .map(([kind, total]) => `  ${kind}：${total.files} 个文件、${total.bytes} 字节`);
}
const unsettledPath = () => join(uploadsRoot(fixture), "unsettled.json");

// 这一条要排在下一条前面：它把名单删掉，Host 会把当时所有带附件的会话都打开一遍，附件多了就慢。
test("旧数据没有待核对名单：头一次启动把带附件的会话核对一遍、附件都留着，再启动就不读它们了", async () => {
  const withAttachment = await createSession(fixture, { attachment: true });
  const sessionIds = [withAttachment, ...writeSessions(fixture, withAttachment, { count: 20 })];
  rmSync(unsettledPath());

  const first = await readsUntilReady();
  assert.equal(first.kinds.get("data/sessions/<id>/journal.jsonl")?.files, sessionIds.length, "没有名单时，每个带附件的会话都要对着任务账本核对一遍");
  assert.deepEqual(JSON.parse(readFileSync(unsettledPath(), "utf8")), { version: 1, ids: [] }, "核对过、任务还在账本里的附件，不该留在待核对名单里");
  for (const sessionId of sessionIds) {
    assert.deepEqual(attachmentsOf(fixture, sessionId).map(({ state }) => state.pins), [["one"]], "任务还在账本里，核对不该动附件的绑定");
  }
  assert.deepEqual(sessionReads(await readsUntilReady()), [], "核对过一遍之后，Host 启动时还是去读了附件的状态文件或者它所在会话的日志");
});

test("带附件的会话从 100 个加到 1,000 个，Host 启动到就绪不打开它们，读的文件和字节不变", async () => {
  const withAttachment = await createSession(fixture, { attachment: true });
  writeSessions(fixture, withAttachment, { count: 100 });
  const small = await readsUntilReady();
  assert.deepEqual(sessionReads(small), [], "附件的提交早就确认了，Host 启动时还是去读了附件的状态文件或者它所在会话的日志");
  writeSessions(fixture, withAttachment, { count: 900 });
  assertSameReads(small, await readsUntilReady(), "带附件的会话从 100 个加到 1,000 个");
});

test("内置插件的制品已经发布过：Host 再启动只核对它们，不在制品目录里建东西", async () => {
  const artifacts = join(fixture.dataRoot, "harness", "artifacts");
  // 在目录里建、删一个条目，目录的修改时间就变成当时。先拨到过去，启动之后还在过去，才是什么都没建。
  const past = new Date("2001-01-01T00:00:00Z");
  utimesSync(artifacts, past, past);
  await (await startHost(fixture)).stop();
  assert.deepEqual(statSync(artifacts).mtime, past, "制品都发布过了，Host 启动时还是在 harness/artifacts/ 下面建了或者删了东西：publishPluginArtifact 对已有的制品只该核对，不该先写一份暂存副本再删掉");
});

test("Host 就绪后没有管理命令：不反复重读自己的写锁", async () => {
  const host = await startHost(fixture);
  try {
    await new Promise((resolveWait) => setTimeout(resolveWait, 2_000));
    const reads = host.reads().after.get(join(fixture.dataRoot, "host-admin", ".writer-lock", "owner.json"))?.reads ?? 0;
    // 写锁自己的心跳每 5 秒读一次，两秒里最多碰上一次。
    assert.ok(reads <= 2, `Host 空着的两秒里把 host-admin/.writer-lock/owner.json 读了 ${reads} 次：管理队列里没有命令时只该列一次目录，写锁等到要处理命令时再核对（约定第 6 条：轮询间隔不低于 1 秒）`);
  } finally {
    await host.stop();
  }
});
