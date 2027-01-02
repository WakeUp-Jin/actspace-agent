import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectReport, optionsFor, profile, summarize, targetFor } from "../test-stability.mjs";

test("a unique test basename maps to the owning Vitest workspace, ambiguity never broadens the run", () => {
  const unit = targetFor("space-coordinator-followup.test.tsx");
  assert.equal(unit.cwd, "apps/desktop");
  assert.match(unit.command, /src\/renderer\/test\/space-coordinator-followup.test.tsx$/);
  assert.throws(() => targetFor("lifecycle.test.ts"), /同名/);
  assert.throws(() => targetFor("unknown.test.ts"), /找不到/);
  assert.throws(() => targetFor("apps/desktop/src/main/index.ts"), /测试文件/);
  assert.throws(() => targetFor("apps/desktop/../../package.json"), /测试文件/);
  assert.throws(() => targetFor("../external.test.ts"), /测试文件/);
  assert.equal(targetFor("@actspace/desktop").cwd, "apps/desktop");
});

test("repeat has explicit bounds, profiles are replayable, omitted values and unknown zones fail", () => {
  for (const argv of [[], ["p", "--repeat", "0"], ["p", "--workers", "1.1"], ["p", "--tz", "not-here"], ["p", "--seed"], ["p", "--cache", "other"]]) {
    assert.throws(() => optionsFor(argv));
  }
  const opts = optionsFor(["p", "--repeat", "2", "--seed", "31", "--workers", "2", "--tz", "Asia/Shanghai", "--cache", "cold"]);
  assert.deepEqual(profile(opts, 1), { seed: 32, workers: 2, tz: "Asia/Shanghai", cache: "cold" });
  const defaults = optionsFor(["p"]);
  assert.notDeepEqual(profile(defaults, 0), profile(defaults, 1));
});

test("a later pass cannot clear an earlier failure and no matching tests cannot pass", () => {
  const result = summarize([{ ok: false, ms: 10 }, { ok: true, ms: 8 }]);
  assert.deepEqual(result, { runs: 2, failed: 1, slowestMs: 10, status: "结果不一致" });
  assert.throws(() => summarize([]));
});

test("a green process without executed cases fails, even with passWithNoTests", () => {
  const result = (status, code) => inspectReport({ success: true, testResults: [{ assertionResults: [{ status }] }] }, code).ok;
  assert.equal(result("pending", 0), false);
  assert.equal(result("passed", 0), true);
  assert.equal(result("passed", 1), false);
  assert.equal(inspectReport(null, 0).ok, false);
});
