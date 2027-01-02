import assert from "node:assert/strict";
import test from "node:test";
import { extract, classify, failedJobs, diagnose, argumentsFor } from "../ci-diagnose.mjs";

const job = { id: 4, name: "桌面端测试 (2/3)", steps: [{ name: "Test", conclusion: "failure" }], conclusion: "failure" };
const run = { id: 1, run_attempt: 1, head_sha: "abc", created_at: "2027-01-01T00:00:00Z", conclusion: "failure", path: ".github/workflows/ci.yml" };
const log = "2027-01-01T00:00:00.123Z  \x1b[31mFAIL\x1b[0m   renderer  src/test/a.test.tsx > App > show card\nAssertionError: expected false to be true";
test("extracts a file and case from Vitest, TAP or a browser assertion; scrubs control characters", () => {
  assert.deepEqual(extract(log)[0], { file: "src/test/a.test.tsx", title: "App > show card", message: "AssertionError: expected false to be true" });
  assert.equal(extract("not ok 7 - native: checks budget\n  location: '/repo/scripts/test/platform.test.mjs:45:5'\n  error: budget")[0].file, "scripts/test/platform.test.mjs");
  assert.equal(extract("AssertionError [ERR_ASSERTION]: member-header/wide/360: actual 44")[0].title, "member-header/wide/360");
  assert.equal(extract("##[error]Process completed with exit code 1.").length, 0);
});

test("strict case matching and independent evidence, never count the gate or a superseded run as runner loss", () => {
  const evidence = { ...extract(log)[0], job: job.name };
  assert.equal(classify(evidence, [], []), "证据不足");
  assert.equal(classify(evidence, [{ ...evidence, title: "other", main: true }], []), "证据不足");
  assert.equal(classify(evidence, [{ ...evidence, main: true }], []), "主线有相同失败记录");
  assert.equal(classify(evidence, [], ["apps/desktop/src/test/a.test.tsx"]), "当前改动涉及失败文件");
  assert.equal(classify(evidence, [], [], true), "同次运行重跑后通过，疑似不稳定");
  assert.deepEqual(failedJobs([{ ...job, name: "CI 汇总" }, job, { ...job, conclusion: "success" }]), [job]);
  assert.throws(() => argumentsFor(["--run", "1", "--pr", "2"]));
  assert.throws(() => argumentsFor(["--run", "-1"]));
});

test("finds the exact PR head, looks backwards only, keeps job evidence when logs are unavailable", async () => {
  const output = [];
  const request = async path => {
    if (path === "pulls/7") return { head: { sha: "abc", ref: "feature", repo: { full_name: "o/r" } } };
    if (path.includes("head_sha=abc")) return { workflow_runs: [{ ...run, head_branch: "feature", head_repository: { full_name: "o/r" } }] };
    if (path === "actions/runs/1/jobs?per_page=100") return { jobs: [job] };
    if (path === "actions/jobs/4/logs") throw new Error("expired");
    throw new Error("unexpected path " + path);
  };
  assert.equal(await diagnose({ pr: 7, history: 0 }, request, msg => output.push(msg)), 1);
  assert.match(output.join("\n"), /日志不可用/);
  assert.match(output.join("\n"), /桌面端测试/);
});

test("unassigned runner needs both the shape and an explicit annotation", async () => {
  for (const [message, expected] of [["cancelled by user", false], ["The job was not acquired by Runner of type hosted", true]]) {
    const output = [];
    const request = async path => {
      if (path === "actions/runs/1") return run;
      if (path.includes("/jobs?")) return { jobs: [{ ...job, steps: [], conclusion: "cancelled" }] };
      if (path.includes("annotations")) return [{ message }];
      throw new Error(path);
    };
    await diagnose({ run: 1, history: 0 }, request, msg => output.push(msg));
    assert.equal(output.join("\n").includes("未分配 runner"), expected);
  }
});

test("watch reports a failed job immediately and compares older main jobs across shards only", async () => {
  const output = [];
  const request = async path => {
    if (path === "actions/runs/1") return { ...run, status: "in_progress", conclusion: null };
    if (path === "actions/runs/1/jobs?per_page=100") return { jobs: [job, { name: "build", conclusion: null }] };
    if (path.includes("status=failure&created=%3C")) return { workflow_runs: [
      { id: 3, created_at: "2026-12-31", event: "push", head_branch: "main" },
      { id: 2, created_at: "2027-01-02", event: "push", head_branch: "main" },
    ] };
    if (path.includes("/jobs?")) return { jobs: [{ ...job, name: "桌面端测试 (1/2)" }] };
    if (path.endsWith("/logs")) return log;
    throw new Error(path);
  };
  assert.equal(await diagnose({ run: 1, history: 2, watch: true }, request, msg => output.push(msg)), 1);
  assert.match(output.join("\n"), /主线有相同失败记录 · 历史运行 3\n/);
  assert.ok(output.includes("复现参考 pnpm test apps/desktop/src/test/a.test.tsx"));
});

test("previous failed attempt is still visible after success, while a queued run never returns success", async () => {
  const output = [];
  const request = async path => {
    if (path === "actions/runs/1") return { ...run, run_attempt: 2, conclusion: "success" };
    if (path.includes("attempts/1/jobs?")) return { jobs: [job] };
    if (path.includes("/jobs?")) return { jobs: [{ ...job, conclusion: "success" }] };
    if (path.endsWith("/logs")) return log;
    throw new Error(path);
  };
  const print = msg => output.push(msg);
  assert.equal(await diagnose({ run: 1, history: 0 }, request, print), 0);
  assert.match(output.join("\n"), /重跑后通过，疑似不稳定/);
  assert.equal(await diagnose({ run: 1, history: 0 }, async path =>
    path.includes("/jobs?") ? { jobs: [] } : { ...run, conclusion: null, status: "queued" }, print), 2);
});
