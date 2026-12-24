import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { decide, GATE_JOB, MAX_RERUNS } from "../ci-rerun-unassigned.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const script = join(repoRoot, "scripts/ci-rerun-unassigned.mjs");
const read = (file) => readFileSync(join(repoRoot, file), "utf8");

/**
 * 裁自 GitHub 接口的返回，只留脚本读的字段，每个作业的步骤只留前两步：
 * - 一次真实的「没分到 runner」：运行、它第 1 次的全部作业、那个作业的注解（annotations.unassigned）；
 * - 另一次运行里排队时被新的推送顶掉的作业的注解（annotations.superseded）；
 * - 一次真实的「重跑后又没分到」（retry）：人点了「Re-run failed jobs」之后的第 2 次运行、这一次的全部作业和注解。
 *   沿用上一次结果的作业在这一次的列表里照样列着，结论是成功。
 */
const sample = JSON.parse(read("scripts/test/fixtures/ci-rerun-unassigned.json"));
const retried = { run: sample.retry.run, jobs: sample.retry.jobs, annotations: () => sample.retry.annotations };
const MACOS = "构建与原生验证 (macos-latest)";
const WINDOWS = "构建与原生验证 (windows-latest)";
const TESTS = "包测试 (2/2)";
const waitingShape = { conclusion: "cancelled", runner_id: 0, runner_name: "", steps: [] };

/** 夹具里的作业，点名的那几个改掉一些字段。 */
const jobsWith = (changes) => sample.jobs.map((job) => ({ ...job, ...changes[job.name] }));
const pullAt = (run, change = {}) => ({
  head: { ref: run.head_branch, sha: run.head_sha, repo: { full_name: run.head_repository?.full_name }, ...change },
});

/**
 * 判断那一刻能读到的东西。不写就是夹具里那次运行刚结束时：一步都没跑的作业带着「没分到 runner」的注解，
 * 同一分支上没有更新的运行，PR 开着、停在这次提交上。
 */
function facts({
  run = {},
  jobs = sample.jobs,
  annotations = () => sample.annotations.unassigned,
  scopeRuns,
  pulls,
} = {}) {
  const current = { ...sample.run, ...run };
  return { run: current, jobs, annotations, scopeRuns: scopeRuns ?? [current], pulls: pulls ?? [pullAt(current)] };
}

/** 按这些事实判断一次，连同读了哪些、按什么顺序读的。 */
async function judge(given) {
  const state = facts(given);
  const reads = [];
  const reading = (name, value) => async (argument) => {
    reads.push(name === "annotations" ? `annotations:${argument.name}` : name);
    return typeof value === "function" ? value(argument) : value;
  };
  const decision = await decide({
    run: reading("run", state.run),
    jobs: reading("jobs", state.jobs),
    annotations: reading("annotations", state.annotations),
    scopeRuns: reading("scopeRuns", state.scopeRuns),
    pulls: reading("pulls", state.pulls),
  });
  return { ...decision, reads };
}

test("真实的一次没分到 runner：重跑；「还是不是最新的」最后查", async () => {
  assert.deepEqual(await judge(), {
    rerun: true,
    reason: `第 1 次运行里没分到 runner 的作业：「${MACOS}」`,
    reads: ["run", "jobs", `annotations:${MACOS}`, "scopeRuns", "pulls"],
  });
});

test("重跑后又没分到：接着重跑，重跑满 3 次为止", async () => {
  assert.deepEqual(await judge(retried), {
    rerun: true,
    reason: `第 2 次运行里没分到 runner 的作业：「${MACOS}」`,
    reads: ["run", "jobs", `annotations:${MACOS}`, "scopeRuns", "pulls"],
  });
  const third = await judge({ ...retried, run: { ...sample.retry.run, run_attempt: 3 } });
  assert.deepEqual([third.rerun, third.reason], [true, `第 3 次运行里没分到 runner 的作业：「${MACOS}」`]);
  // 第 4 次运行是第 3 次重跑的结果，到此为止。
  assert.deepEqual(await judge({ ...retried, run: { ...sample.retry.run, run_attempt: 4 } }), {
    rerun: false,
    reason: "已经重跑过 3 次，上限是 3 次",
    reads: ["run"],
  });
});

test("两个作业都没分到 runner：都列出来", async () => {
  const result = await judge({ jobs: jobsWith({ [WINDOWS]: waitingShape }) });
  assert.equal(result.rerun, true);
  assert.equal(result.reason, `第 1 次运行里没分到 runner 的作业：「${MACOS}」、「${WINDOWS}」`);
});

test("重跑满了、还没结束、结论不是 failure：不重跑，也不往下读", async () => {
  const cases = [
    // 人手动点的重跑也算在次数里。
    [{ run_attempt: 5 }, "已经重跑过 4 次，上限是 3 次"],
    [{ status: "in_progress", conclusion: null }, "运行还没结束（in_progress）"],
    // 被新的推送顶掉的运行：作业长得和没分到 runner 一样，结论是 cancelled。
    [{ conclusion: "cancelled" }, "运行的结论是 cancelled，不是 failure"],
    [{ conclusion: "success" }, "运行的结论是 success，不是 failure"],
  ];
  for (const [run, reason] of cases) {
    assert.deepEqual(await judge({ run }), { rerun: false, reason, reads: ["run"] });
  }
});

test("有作业是别的原因失败的：不重跑，不读注解", async () => {
  const failure = { conclusion: "failure" };
  const cases = [
    // 没分到 runner 之外还有用例失败：重跑也过不了。
    [{ [TESTS]: failure }, `「${TESTS}」`],
    [
      {
        [TESTS]: failure,
        [MACOS]: { conclusion: "success", runner_id: 7, runner_name: "GitHub Actions 7", steps: [{}] },
      },
      `「${TESTS}」`,
    ],
    // 分到了 runner 之后被取消（比如超时）。「没分到 runner」的样子少一样都不算：没有 runner 编号、没有 runner 名字、没有步骤。
    [{ [MACOS]: { ...waitingShape, runner_id: 7, runner_name: "GitHub Actions 7", steps: [{}] } }, `「${MACOS}」`],
    [{ [MACOS]: { ...waitingShape, runner_id: 7 } }, `「${MACOS}」`],
    [{ [MACOS]: { ...waitingShape, runner_name: "GitHub Actions 7" } }, `「${MACOS}」`],
    [{ [MACOS]: { ...waitingShape, steps: [{}] } }, `「${MACOS}」`],
    // 没有 runner 也没有步骤，但结论是 failure：没见过这种，不当作没分到 runner。
    [{ [MACOS]: { ...waitingShape, conclusion: "failure" } }, `「${MACOS}」`],
  ];
  for (const [changes, failed] of cases) {
    assert.deepEqual(await judge({ jobs: jobsWith(changes) }), {
      rerun: false,
      reason: `有作业失败的原因不是没分到 runner：${failed}`,
      reads: ["run", "jobs"],
    });
  }
});

test(`只有「${GATE_JOB}」失败：不重跑`, async () => {
  const jobs = jobsWith({
    [MACOS]: { conclusion: "success", runner_id: 7, runner_name: "GitHub Actions 7", steps: [{}] },
  });
  assert.deepEqual(await judge({ jobs }), {
    rerun: false,
    reason: `除「${GATE_JOB}」外没有失败的作业`,
    reads: ["run", "jobs"],
  });
});

test("一步都没跑就被取消，注解却不是没分到 runner：不重跑，原因里带着注解原文", async () => {
  const superseded = await judge({ annotations: () => sample.annotations.superseded });
  assert.equal(superseded.rerun, false);
  assert.equal(
    superseded.reason,
    `「${MACOS}」一步都没跑就被取消，但注解里没有「not acquired by Runner」：Canceling since a higher priority waiting request for ci-230 exists / Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.`,
  );
  assert.deepEqual(superseded.reads, ["run", "jobs", `annotations:${MACOS}`]);

  const none = await judge({ annotations: () => [] });
  assert.equal(none.reason, `「${MACOS}」一步都没跑就被取消，但注解里没有「not acquired by Runner」：没有注解`);

  // 两个这样的作业，只要有一个对不上就不重跑。
  const mixed = await judge({
    jobs: jobsWith({ [WINDOWS]: waitingShape }),
    annotations: (job) => (job.name === MACOS ? sample.annotations.unassigned : sample.annotations.superseded),
  });
  assert.equal(mixed.rerun, false);
  assert.ok(mixed.reason.startsWith(`「${WINDOWS}」一步都没跑就被取消`), mixed.reason);
});

test("同一分支上有更新的运行：不重跑，不再查 PR", async () => {
  const run = sample.run;
  const newer = { ...run, id: run.id + 1, run_number: run.run_number + 3, status: "in_progress", conclusion: null };
  const blocked = await judge({ scopeRuns: [newer, run] });
  assert.deepEqual(blocked, {
    rerun: false,
    reason: `${run.head_branch} 上已经有更新的一次运行（第 ${run.run_number + 3} 号）`,
    reads: ["run", "jobs", `annotations:${MACOS}`, "scopeRuns"],
  });
  // 已经跑完的更新运行也算：旧提交的结果没人看了。
  assert.equal(
    (await judge({ scopeRuns: [{ ...newer, status: "completed", conclusion: "success" }, run] })).rerun,
    false,
  );

  // 不在同一个并发组里的不算：更早的运行、别的事件、别的分支、另一个 fork 里同名的分支。
  const unrelated = [
    { ...newer, run_number: run.run_number - 1 },
    { ...newer, event: "workflow_dispatch" },
    { ...newer, head_branch: "main" },
    { ...newer, head_repository: { full_name: "someone/actspace-agent" } },
    { ...newer, head_repository: null },
  ];
  assert.equal((await judge({ scopeRuns: [...unrelated, run] })).rerun, true);
});

test("PR 已经合并或关闭，或者分支有了新提交：不重跑", async () => {
  const run = sample.run;
  const reason = `没有打开的 PR 停在这次提交上：PR 已经合并或关闭，或者 ${run.head_branch} 有了新的提交`;
  const cases = [
    [],
    [pullAt(run, { sha: "0".repeat(40) })],
    [pullAt(run, { ref: "another-branch" })],
    [pullAt(run, { repo: { full_name: "someone/actspace-agent" } })],
    [pullAt(run, { repo: null })],
  ];
  for (const pulls of cases) {
    const result = await judge({ pulls });
    assert.deepEqual([result.rerun, result.reason], [false, reason]);
  }
  assert.equal((await judge({ pulls: [pullAt(run, { sha: "0".repeat(40) }), pullAt(run)] })).rerun, true);
});

test("push 和手动触发的运行不查 PR", async () => {
  for (const event of ["push", "workflow_dispatch"]) {
    const result = await judge({ run: { event, head_branch: "main" }, pulls: [] });
    assert.equal(result.rerun, true);
    assert.deepEqual(result.reads, ["run", "jobs", `annotations:${MACOS}`, "scopeRuns"]);
  }
});

test("看不出来自哪个分支：不重跑", async () => {
  for (const run of [{ head_branch: null }, { head_repository: null }]) {
    const result = await judge({ run });
    assert.deepEqual([result.rerun, result.reason], [false, "看不出这次运行来自哪个仓库的哪个分支"]);
  }
});

/**
 * 本地起一个假的 GitHub 接口，只认脚本用到的那几个地址，别的一律 404。返回它的地址和收到的请求。
 * broken 里点名的地址返回点名的状态码。
 */
async function fakeGithub(t, given = {}, broken = {}) {
  const state = facts(given);
  const requests = [];
  const base = `/repos/o/r`;
  const routes = {
    [`GET ${base}/actions/runs/${state.run.id}`]: () => state.run,
    [`GET ${base}/actions/runs/${state.run.id}/attempts/${state.run.run_attempt}/jobs`]: (page) => ({
      jobs: state.jobs.slice((page - 1) * 100, page * 100),
    }),
    [`GET ${base}/actions/workflows/${state.run.workflow_id}/runs`]: () => ({ workflow_runs: state.scopeRuns }),
    [`GET ${base}/pulls`]: () => state.pulls,
    [`POST ${base}/actions/runs/${state.run.id}/rerun-failed-jobs`]: () => ({}),
  };
  for (const job of state.jobs)
    routes[`GET ${base}/check-runs/${job.id}/annotations`] = (page) => (page === 1 ? state.annotations(job) : []);

  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    const key = `${request.method} ${url.pathname}`;
    const { authorization } = request.headers;
    requests.push({ key, query: Object.fromEntries(url.searchParams), authorization });
    const status = broken[key] ?? (routes[key] ? (request.method === "POST" ? 201 : 200) : 404);
    response.writeHead(status, { "content-type": "application/json" });
    response.end(
      JSON.stringify(
        status < 300
          ? routes[key](Number(url.searchParams.get("page") ?? 1))
          : { message: "Resource not accessible by integration" },
      ),
    );
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    runId: state.run.id,
    keys: () => requests.map((request) => request.key),
  };
}

/** 跑脚本。环境里和 Actions 有关的变量只留这里给的：在 CI 里跑这个测试时，不能把判断结果写进 CI 那个作业的摘要。 */
function runScript(github, extra = {}) {
  const env = {
    ...process.env,
    GITHUB_API_URL: github.url,
    GITHUB_REPOSITORY: "o/r",
    RUN_ID: String(github.runId),
    GITHUB_TOKEN: "t0ken",
    ...extra,
  };
  for (const name of ["GITHUB_STEP_SUMMARY", "DRY_RUN"]) if (!(name in extra)) delete env[name];
  return new Promise((done) => {
    execFile(process.execPath, [script], { env, encoding: "utf8" }, (error, stdout, stderr) => {
      done({ status: error ? error.code : 0, stdout, stderr });
    });
  });
}

const RERUN = (runId) => `POST /repos/o/r/actions/runs/${runId}/rerun-failed-jobs`;

test("脚本：该重跑时最后发一次重跑请求，结果写进摘要", async (t) => {
  const github = await fakeGithub(t);
  const dir = mkdtempSync(join(tmpdir(), "ci-rerun-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const summary = join(dir, "summary.md");

  const result = await runScript(github, { GITHUB_STEP_SUMMARY: summary });
  const line = `CI 运行 ${github.runId}：已重跑失败的作业。第 1 次运行里没分到 runner 的作业：「${MACOS}」。\n`;
  assert.deepEqual(result, { status: 0, stdout: line, stderr: "" });
  assert.equal(readFileSync(summary, "utf8"), line);

  const macos = sample.jobs.find((job) => job.name === MACOS);
  assert.deepEqual(github.keys(), [
    `GET /repos/o/r/actions/runs/${github.runId}`,
    `GET /repos/o/r/actions/runs/${github.runId}/attempts/1/jobs`,
    `GET /repos/o/r/check-runs/${macos.id}/annotations`,
    `GET /repos/o/r/actions/workflows/${sample.run.workflow_id}/runs`,
    "GET /repos/o/r/pulls",
    RERUN(github.runId),
  ]);
  assert.ok(github.requests.every((request) => request.authorization === "Bearer t0ken"));
  assert.deepEqual(github.requests[3].query, {
    event: "pull_request",
    branch: sample.run.head_branch,
    per_page: "100",
  });
  assert.deepEqual(github.requests[4].query, {
    state: "open",
    head: `WakeUp-Jin:${sample.run.head_branch}`,
    per_page: "100",
  });
});

test("脚本：DRY_RUN=true 时判断照做，不发重跑请求", async (t) => {
  const github = await fakeGithub(t);
  const result = await runScript(github, { DRY_RUN: "true" });
  assert.deepEqual(result, {
    status: 0,
    stdout: `CI 运行 ${github.runId}：会重跑失败的作业（这次只判断，没有重跑）。第 1 次运行里没分到 runner 的作业：「${MACOS}」。\n`,
    stderr: "",
  });
  assert.equal(github.keys().length, 5);
  assert.ok(!github.keys().includes(RERUN(github.runId)));
});

test("脚本：判断重跑出来的那一次时，读的是那一次的作业", async (t) => {
  const github = await fakeGithub(t, retried);
  const result = await runScript(github);
  assert.deepEqual(result, {
    status: 0,
    stdout: `CI 运行 ${github.runId}：已重跑失败的作业。第 2 次运行里没分到 runner 的作业：「${MACOS}」。\n`,
    stderr: "",
  });
  assert.deepEqual(github.keys().slice(0, 2), [
    `GET /repos/o/r/actions/runs/${github.runId}`,
    `GET /repos/o/r/actions/runs/${github.runId}/attempts/2/jobs`,
  ]);
  assert.equal(github.keys().at(-1), RERUN(github.runId));
});

test("脚本：不该重跑时不发重跑请求，正常退出", async (t) => {
  const github = await fakeGithub(t, { jobs: jobsWith({ [TESTS]: { conclusion: "failure" } }) });
  const result = await runScript(github);
  assert.deepEqual(result, {
    status: 0,
    stdout: `CI 运行 ${github.runId}：不重跑。有作业失败的原因不是没分到 runner：「${TESTS}」。\n`,
    stderr: "",
  });
  assert.ok(!github.keys().includes(RERUN(github.runId)));
});

test("脚本：作业超过一页时读完所有页", async (t) => {
  // 第一页 100 个都成功，没分到 runner 的那个在第二页：只读一页的话会当成没有失败的作业。
  const filler = Array.from({ length: 100 }, (_, index) => ({
    ...sample.jobs[0],
    id: index + 1,
    name: `填充 ${index + 1}`,
  }));
  const github = await fakeGithub(t, { jobs: [...filler, ...sample.jobs] });
  const result = await runScript(github);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    github.requests.filter((request) => request.key.endsWith("/jobs")).map((request) => request.query.page),
    ["1", "2"],
  );
  assert.ok(github.keys().includes(RERUN(github.runId)));
});

test("脚本：接口报错时以失败退出，读不全就不重跑", async (t) => {
  const jobsPath = `GET /repos/o/r/actions/runs/${sample.run.id}/attempts/1/jobs`;
  const unreadable = await fakeGithub(t, {}, { [jobsPath]: 500 });
  const first = await runScript(unreadable);
  assert.equal(first.status, 1);
  assert.equal(first.stdout, "");
  assert.match(
    first.stderr,
    /^CI 运行 \d+：出错。GET \/actions\/runs\/\d+\/attempts\/1\/jobs\?per_page=100&page=1 返回 500：/,
  );
  assert.ok(!unreadable.keys().includes(RERUN(sample.run.id)));

  // 令牌没有重跑的权限：不能报成「已重跑」。
  const forbidden = await fakeGithub(t, {}, { [RERUN(sample.run.id)]: 403 });
  const second = await runScript(forbidden);
  assert.equal(second.status, 1);
  assert.equal(second.stdout, "");
  assert.match(second.stderr, /rerun-failed-jobs 返回 403：.*Resource not accessible by integration/);

  // 连不上：报的是哪一次请求，不是一句 fetch failed。
  const closed = createServer();
  await new Promise((done) => closed.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${closed.address().port}`;
  await new Promise((done) => closed.close(done));
  const third = await runScript({ url, runId: sample.run.id });
  assert.equal(third.status, 1);
  assert.match(third.stderr, /^CI 运行 \d+：出错。GET \/actions\/runs\/\d+ 没有得到回应：/);
});

test("脚本：作业名里的换行不会让输出多出一行", async (t) => {
  // 作业名是 PR 写的。Actions 把以 :: 开头的输出行当成命令。
  const name = "x\n::error::boom\r\n::add-mask::y";
  const jobs = [
    ...sample.jobs,
    { ...sample.jobs.find((job) => job.name === TESTS), id: 1, name, conclusion: "failure" },
  ];
  const github = await fakeGithub(t, { jobs });
  const result = await runScript(github);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.split("\n"), [
    `CI 运行 ${github.runId}：不重跑。有作业失败的原因不是没分到 runner：「x ::error::boom ::add-mask::y」。`,
    "",
  ]);
});

test("脚本：运行编号不是数字、没给令牌时不发任何请求", async (t) => {
  const github = await fakeGithub(t);
  for (const extra of [
    { RUN_ID: "51297153710; echo x" },
    { RUN_ID: "" },
    { GITHUB_TOKEN: "" },
    { GITHUB_REPOSITORY: "o/r/../x" },
  ]) {
    const result = await runScript(github, extra);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /^需要环境变量 GITHUB_REPOSITORY/);
  }
  assert.deepEqual(github.requests, []);
});

test("工作流：监听的名字、汇总作业的名字跟 ci.yml 对得上，重跑的上限跟脚本对得上", () => {
  // 前两处对不上时不报错，只是再也不会重跑：workflow_run 按名字找工作流，汇总作业认不出来就被算成另一处失败。
  const ci = read(".github/workflows/ci.yml");
  const rerun = read(".github/workflows/ci-rerun.yml");
  const ciName = /^name: (.+)$/m.exec(ci)[1];
  assert.match(
    rerun,
    new RegExp(`^  workflow_run:\\n    workflows: \\[${ciName}\\]\\n    types: \\[completed\\]$`, "m"),
  );
  assert.match(ci, new RegExp(`^  ci-gate:\\n    name: ${GATE_JOB}$`, "m"));
  // if 里的上限比脚本的小，后几次重跑不报错地没了；比脚本的大，多起几次 runner 只为了得到一句「不重跑」。
  assert.ok(rerun.includes(`       github.event.workflow_run.run_attempt <= ${MAX_RERUNS} &&\n`));
});
