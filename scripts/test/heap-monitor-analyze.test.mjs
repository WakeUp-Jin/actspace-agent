import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { aggregate, callers, summarizeSamples } from "../diagnostics/heap-monitor/analyze.mjs";

const frame = (functionName, file) => ({ functionName, url: file ? `file:///app/dist/${file}` : "", lineNumber: 0, columnNumber: 0, scriptId: "1" });
// (root) → run → parse → parse (recursion), and (root) → idle.
const profile = {
  head: { id: 1, callFrame: frame("(root)"), children: [
    { id: 2, callFrame: frame("run", "loop.js"), children: [
      { id: 3, callFrame: frame("parse", "json.js"), children: [{ id: 4, callFrame: frame("parse", "json.js"), children: [] }] },
    ] },
    { id: 5, callFrame: frame("idle", "loop.js"), children: [] },
  ] },
  samples: [{ nodeId: 3, size: 300 }, { nodeId: 4, size: 100 }, { nodeId: 5, size: 50 }, { nodeId: 3, size: 200 }],
};

test("a function's allocations include its callees', and recursion is not counted twice", () => {
  const { total, self, inclusive } = aggregate([profile, profile]);
  assert.equal(total, 1300);
  assert.deepEqual(Object.fromEntries(self), { "parse json.js": 1200, "idle loop.js": 100 });
  assert.equal(inclusive.get("run loop.js"), 1200);
  assert.equal(inclusive.get("parse json.js"), 1200);
  assert.equal(inclusive.get("idle loop.js"), 100);
});

test("callers groups a function's allocations by the chain that called it", () => {
  assert.deepEqual([...callers([profile], /^parse$/, 1)], [["parse json.js ← run loop.js", 600]]);
});

const MB = 1e6;
const row = (t, extra = {}) => ({
  t, mainLagMs: 3,
  main: { rss: 200 * MB, heapUsed: 40 * MB },
  processes: [{ type: "Browser", cpu: 4, workingSetKB: 1 }, { type: "Tab", cpu: 10, workingSetKB: 2048 }],
  ...extra,
});
const service = (heapUsed, rss, cpu) => ({ pid: 7, heapUsed: heapUsed * MB, rss: rss * MB, cpu });

test("the summary has the local service's heap, memory, delay and processor use for each half minute", () => {
  const { seconds, buckets } = summarizeSamples([
    row(0, { service: service(50, 300, 10), serviceLagMs: 2 }),
    row(500, { service: service(90, 280, 30), serviceLagMs: 40 }),
    // The service was restarting: no reading in this sample.
    row(1000),
    row(30_000),
  ]);
  assert.equal(seconds, 30);
  assert.equal(buckets.length, 2);
  assert.deepEqual(
    { heap: buckets[0].serviceHeapMax, rss: buckets[0].serviceRssMax, lag: buckets[0].serviceLagMax, cpu: buckets[0].serviceCpu, count: buckets[0].serviceCount },
    { heap: 90 * MB, rss: 300 * MB, lag: 40, cpu: 20, count: 2 },
  );
  assert.equal(buckets[1].serviceCount, 0);
  assert.equal(buckets[0].heapMax, 40 * MB);
  assert.equal(buckets[0].rendererCpu, 10);
});

test("the printed summary shows the service only for the stretches in which it was recorded", t => {
  const dir = mkdtempSync(join(tmpdir(), "heap-summary-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const rows = [row(0, { service: service(50, 300, 10), serviceLagMs: 2 }), row(500, { service: service(90, 280, 30), serviceLagMs: 40 }), row(30_000)];
  writeFileSync(join(dir, "samples.jsonl"), rows.map(item => JSON.stringify(item)).join("\n") + "\n");
  const lines = execFileSync(process.execPath, [resolve("scripts/diagnostics/heap-monitor/analyze.mjs"), "summary", dir], { encoding: "utf8" }).trim().split("\n");
  assert.equal(lines.length, 3);
  assert.match(lines[1], /^\s+0s .*主进程堆\s+40MB .*服务进程堆\s+90MB\s+RSS\s+300MB\s+延迟\s+40ms\s+CPU\s+20%$/);
  assert.match(lines[2], /^\s+30s .*主进程堆\s+40MB/);
  assert.doesNotMatch(lines[2], /服务进程/);
});
