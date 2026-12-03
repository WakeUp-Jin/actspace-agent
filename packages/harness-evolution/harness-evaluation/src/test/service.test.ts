import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeEvolutionSettings } from "@actspace/harness-repo";
import { DEFAULT_HARNESS_EVOLUTION_SETTINGS, type HarnessEvaluationRequest } from "@actspace/shared";
import { createHarnessEvaluation } from "../service.js";
import { compareResults, type VersionResults } from "../results.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const model = { model: "fixture", provider: "fixture", api: "openai-completions" as const, baseUrl: "https://fixture.invalid", apiKey: "secret-never-write" };
const request: HarnessEvaluationRequest = { editName: "test", current: { key: "main@1", selectionFile: "/current.json", artifactRoot: "/artifacts" }, candidate: { key: "main@2", selectionFile: "/candidate.json", artifactRoot: "/artifacts" }, hostPlugins: [] };
async function fixture(mode = "passed", timeoutMs?: number) {
  const root = await mkdtemp(join(tmpdir(), "evaluation-")); roots.push(root);
  const bin = join(root, "bin"); await mkdir(bin);
  await writeEvolutionSettings(root, { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS, evaluation: { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS.evaluation, trialsPerTask: 1 } });
  await writeFile(join(bin, "docker"), '#!/bin/sh\necho 29.3.1\n');
  await writeFile(join(bin, "python3"), `#!/bin/sh\necho 'Python ${mode === "old-python" ? "3.11.9" : "3.13.0"}'\n`);
  const harbor = `#!${process.execPath}
const fs = require('node:fs'); const path = require('node:path');
if (process.argv.includes('--version')) { console.log('harbor 0.20.0'); process.exit(0); }
const config = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('-c') + 1], 'utf8'));
fs.appendFileSync(process.env.FIXTURE_CALLS, JSON.stringify(config) + '\\n');
if (process.env.FIXTURE_MODE === 'timeout') { setInterval(() => {}, 1000); return; }
if (process.env.FIXTURE_MODE === 'fail' || (process.env.FIXTURE_MODE === 'fail-first' && config.job_name === 'attempt-1')) { console.log(process.env.FIXTURE_API_KEY); process.exit(1); }
const dir = path.join(config.jobs_dir, config.job_name); fs.mkdirSync(dir, {recursive:true});
if (config.verifier.disable) {
 if (process.env.FIXTURE_MODE === 'replay-fail') process.exit(1);
 for (const agent of config.agents) {
  const trial = path.join(dir, agent.kwargs.variant); fs.mkdirSync(path.join(trial, 'agent'), {recursive:true});
  fs.writeFileSync(path.join(trial, 'result.json'),JSON.stringify({config:{agent},verifier_result:null}));
  fs.writeFileSync(path.join(trial, 'agent/result.json'),JSON.stringify({status:'completed'}));
  fs.writeFileSync(path.join(trial, 'agent/trace.jsonl'),'');
  fs.writeFileSync(path.join(trial, 'agent/final-response.md'),agent.kwargs.variant);
 }
 fs.writeFileSync(path.join(dir,'result.json'),JSON.stringify({finished_at:'done'})); process.exit(0);
}
let count = 0;
for (const agent of config.agents) for (let r = 0; r < config.n_attempts; r++) for (const i of (config.tasks ? config.tasks.map(t => Number(t.path.slice(-1))) : [0,1,2])) {
 const name = agent.kwargs.variant + r + i; fs.mkdirSync(path.join(dir, name));
 if (process.env.FIXTURE_MODE === 'cli-proxy' && config.job_name === 'attempt-1' && i === 0 && agent.kwargs.variant === 'candidate') { fs.mkdirSync(path.join(dir,name,'agent')); fs.writeFileSync(path.join(dir,name,'agent/result.json'),JSON.stringify({error:{code:'proxy'}})); }
 if (process.env.FIXTURE_MODE === 'verifier-env' && i === 0) { fs.mkdirSync(path.join(dir,name,'verifier')); fs.writeFileSync(path.join(dir,name,'verifier/test-stdout.txt'),'qemu: uncaught target signal 11 (Segmentation fault) - core dumped'); }
 if (process.env.FIXTURE_MODE === 'missing-result' && config.job_name === 'attempt-1' && i === 0) { fs.writeFileSync(path.join(dir,name,'config.json'),JSON.stringify({agent,task:{path:'task-'+i,source:'sample'}})); count++; continue; }
 fs.writeFileSync(path.join(dir, name, 'result.json'), JSON.stringify({task_name: 'task-' + i, task_checksum: (process.env.FIXTURE_CHECKSUM || 'checksum-') + i, source:'sample', config:{agent,task:{path:"task-"+i,source:"sample"}}, agent_result:{n_input_tokens:10,n_output_tokens:2}, verifier_result:{rewards:{reward:agent.kwargs.variant === 'candidate' && process.env.FIXTURE_MODE === 'worse' ? 0 : 1}}, exception_info:process.env.FIXTURE_MODE === 'cli-proxy' && config.job_name === 'attempt-1' && i === 0 && agent.kwargs.variant === 'candidate' ? {exception_type:'NonZeroAgentExitCodeError'} : process.env.FIXTURE_MODE === 'exception' ? {exception_type:'ContainerError'} : process.env.FIXTURE_MODE === 'agent-fail' && agent.kwargs.variant === 'candidate' ? {exception_type:'AgentTimeoutError',exception_message:process.env.FIXTURE_API_KEY} : process.env.FIXTURE_MODE === 'one-env' && agent.kwargs.variant === 'candidate' && i === 0 ? {exception_type:'EnvironmentStartTimeoutError'} : process.env.FIXTURE_MODE === 'both-env' && i === 0 ? {exception_type:'SandboxBuildFailedError'} : null, started_at:'2026-12-01T00:00:00Z',finished_at:'2026-12-01T00:00:01Z'})); count++;
}
fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({finished_at:'done',n_total_trials:count,stats:{n_completed_trials:count,n_errored_trials:0,n_pending_trials:0,n_running_trials:0,n_cancelled_trials:0}}));
`;
  await writeFile(join(bin, "harbor"), harbor);
  for (const command of ["docker", "python3", "harbor"]) await chmod(join(bin, command), 0o755);
  const adapter = join(root, "actspace_agent.py"); await writeFile(adapter, "# fixture\n");
  const calls = join(root, "calls.jsonl");
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FIXTURE_MODE: mode, FIXTURE_CALLS: calls };
  const service = createHarnessEvaluation({ dataRoot: root, env, resources: { archiveRoot: root, adapter }, modelConnection: { resolveDefaultModel: async () => model }, timeoutMs });
  return { root, env, service, calls: async () => (await readFile(calls, "utf8")).trim().split("\n").map(line => JSON.parse(line)) };
}

describe("Harbor 评估", () => {
  it("保存报告、复用当前基线，并在批准后提升候选基线", async () => {
    const f = await fixture();
    const first = await f.service.evaluate(request);
    expect(first.status).toBe("passed");
    if (first.status !== "passed") throw new Error(JSON.stringify(first));
    expect(first.report).toMatchObject({ taskCount: 3, currentFromBaseline: false, current: { meanScore: 1, inputTokens: 30 }, candidate: { meanScore: 1 } });
    expect((await f.calls())[0].agents).toHaveLength(2);
    const second = await f.service.evaluate({ ...request, editName: "next" });
    expect(second.status === "passed" && second.report.currentFromBaseline).toBe(true);
    expect((await f.calls())[1].agents.map((a: { kwargs: { variant: string } }) => a.kwargs.variant)).toEqual(["candidate"]);
    await f.service.adoptBaseline({ editName: "next", version: "main@2" });
    const third = await f.service.evaluate({ ...request, editName: "adopted", current: request.candidate });
    expect(third.status === "passed" && third.report.currentFromBaseline).toBe(true);
    const files = await readdir(join(f.root, "harness/evolution/baselines")); expect(files).toHaveLength(2);
    expect(JSON.stringify(await f.calls())).not.toContain(model.apiKey);
  });
  it("连续失败只重试一次且日志脱敏", async () => {
    const f = await fixture("fail");
    const result = await f.service.evaluate(request);
    expect(result).toMatchObject({ status: "not-evaluated", reason: "error" });
    expect(await f.calls()).toHaveLength(2);
    if (result.status === "not-evaluated") expect(await readFile(result.logPath!, "utf8")).not.toContain(model.apiKey);
  });
  it("基线下的普通错误重试仍只跑候选；题目变化才重跑当前版本", async () => {
    const f = await fixture();
    await f.service.evaluate(request);
    f.env.FIXTURE_MODE = "fail-first";
    expect((await f.service.evaluate({ ...request, editName: "retried" })).status).toBe("passed");
    expect((await f.calls()).map(call => call.agents.length)).toEqual([2, 1, 1]);
    f.env.FIXTURE_MODE = "passed";
    Object.assign(f.env, { FIXTURE_CHECKSUM: "changed-" });
    const refreshed = await f.service.evaluate({ ...request, editName: "changed" });
    expect(refreshed.status === "passed" && refreshed.report.currentFromBaseline).toBe(false);
    expect((await f.calls()).slice(-2).map(call => call.agents.length)).toEqual([1, 2]);
  });
  it("按设置重复做题，并接入非空的自建题目录", async () => {
    const f = await fixture();
    await writeEvolutionSettings(f.root, { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS });
    const tasks = join(f.root, "harness/evolution/tasks/fixture"); await mkdir(tasks, { recursive: true }); await writeFile(join(tasks, "task.toml"), "version = '1.0'");
    const result = await f.service.evaluate(request);
    expect(result.status === "passed" && result.report.current.totalTrials).toBe(6);
    expect((await f.calls())[0]).toMatchObject({ n_attempts: 2, datasets: [{ name: "terminal-bench-sample", version: "2.0" }, { path: join(f.root, "harness/evolution/tasks") }] });
  });
  it("解析默认模型的等待也在整次上限内", async () => {
    const f = await fixture();
    const service = createHarnessEvaluation({ dataRoot: f.root, env: f.env, timeoutMs: 2000, modelConnection: { resolveDefaultModel: () => new Promise(() => {}) } });
    expect(await service.evaluate(request)).toMatchObject({ status: "not-evaluated", reason: "timeout" });
  });
  it("环境异常重试后剩余题少于一半才未评估", async () => {
    const f = await fixture("exception");
    expect(await f.service.evaluate(request)).toMatchObject({ status: "not-evaluated", reason: "error", message: expect.stringContaining("少于一半") });
    expect(await f.calls()).toHaveLength(7);
  });
  it("Agent 超时记零并正常变差，不重试", async () => {
    const f = await fixture("agent-fail");
    expect(await f.service.evaluate(request)).toMatchObject({ status: "worse", report: { candidate: { meanScore: 0 }, tasks: expect.arrayContaining([expect.objectContaining({ candidate: expect.objectContaining({ exceptions: [expect.objectContaining({ type: "AgentTimeoutError", kind: "agent" })] }) })]) } });
    expect(await f.calls()).toHaveLength(1);
    const results = join(f.root, "harness/evolution/eval/test");
    const [run] = await readdir(results);
    expect(await readFile(join(results, run!, "attempt-1-trials.json"), "utf8")).not.toContain(model.apiKey);
    expect(await readFile(join(results, run!, "report.json"), "utf8")).not.toContain(model.apiKey);
  });
  it("两边同题环境异常各重试一次后剔除，剩余题决定 N", async () => {
    const f = await fixture("both-env");
    expect(await f.service.evaluate(request)).toMatchObject({ status: "passed", report: { taskCount: 2, taskWeight: 0.5, excludedTasks: [expect.objectContaining({ task: "task-0" })] } });
    expect((await f.calls()).map(call => call.tasks?.length ?? 3)).toEqual([3, 1, 1]);
    expect((await f.calls()).slice(1).map(call => call.tasks[0].source)).toEqual([null, null]);
  });
  it("CLI 代理错误即使被 Harbor 包成非零退出，也只重试该题并恢复成绩", async () => {
    const f = await fixture("cli-proxy");
    expect(await f.service.evaluate(request)).toMatchObject({ status: "passed", report: { taskCount: 3, candidate: { meanScore: 1 } } });
    expect((await f.calls()).map(call => call.tasks?.length ?? 3)).toEqual([3, 1]);
  });
  it("只有一边环境异常，重试该题一次后未评估", async () => {
    const f = await fixture("one-env");
    const outcome = await f.service.evaluate(request);
    expect(outcome).toMatchObject({ status: "not-evaluated", message: expect.stringContaining("只有一边") });
    // 页面上是一句话；完整的异常在结果目录的 error.json 里。
    expect(outcome.status === "not-evaluated" && outcome.message).not.toContain("{");
    const resultDir = dirname((outcome as { logPath: string }).logPath);
    const errorFile = (await readdir(resultDir)).find(name => name.endsWith("-error.json"))!;
    expect(JSON.parse(await readFile(join(resultDir, errorFile), "utf8"))).toMatchObject({ details: { task: "task-0", candidate: [{ kind: "environment" }] } });
    expect(await f.calls()).toHaveLength(2);
  });
  it("读不到逐题结果只重试该题，恢复后正常比较", async () => {
    const f = await fixture("missing-result");
    expect(await f.service.evaluate(request)).toMatchObject({ status: "passed", report: { taskCount: 3, current: { meanScore: 1 }, candidate: { meanScore: 1 } } });
    expect((await f.calls()).map(call => call.tasks?.length ?? 3)).toEqual([3, 1, 1]);
  });
  it("验证器没有向 Harbor 抛异常，但仿真器崩溃仍按环境重试并剔除", async () => {
    const f = await fixture("verifier-env");
    expect(await f.service.evaluate(request)).toMatchObject({ status: "passed", report: { taskCount: 2, excludedTasks: [expect.objectContaining({ task: "task-0", current: [expect.objectContaining({ type: "VerifierEnvironmentError" })] })] } });
    expect(await f.calls()).toHaveLength(3);
  });
  it("返回变差并保留零分作为正常题目成绩", async () => {
    const f = await fixture("worse");
    expect(await f.service.evaluate(request)).toMatchObject({ status: "worse", report: { delta: -1, candidate: { meanScore: 0 } } });
    expect(await f.calls()).toHaveLength(1);
  });
  it("整次超时停止进程，不重试；调用方取消抛 AbortError", async () => {
    const f = await fixture("timeout", 2000);
    expect(await f.service.evaluate(request)).toMatchObject({ status: "not-evaluated", reason: "timeout" });
    expect(await f.calls()).toHaveLength(1);
    const controller = new AbortController();
    const promise = f.service.evaluate({ ...request, editName: "cancel" }, controller.signal);
    setTimeout(() => controller.abort(), 100);
    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
  });
  it("检查缺失环境、无模型和 Host 修改，不启动 Harbor", async () => {
    const f = await fixture("old-python");
    expect(await f.service.checkEnvironment()).toMatchObject({ available: false, checks: expect.arrayContaining([expect.objectContaining({ id: "python", ok: false })]) });
    expect(await f.service.evaluate(request)).toMatchObject({ status: "not-evaluated", reason: "environment" });
    expect(await f.service.evaluate({ ...request, hostPlugins: ["host-plugin"] })).toMatchObject({ status: "unsupported" });
    const good = await fixture();
    const noModel = createHarnessEvaluation({ dataRoot: good.root, env: good.env });
    expect(await noModel.evaluate(request)).toMatchObject({ status: "not-evaluated", reason: "no-model" });
    await noModel.adoptBaseline({ editName: "missing", version: "main@3" });
  });
  it("云端需要 Daytona Key 和凭据确认", async () => {
    const f = await fixture();
    await writeEvolutionSettings(f.root, { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS, evaluation: { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS.evaluation, place: "cloud" } });
    expect(await f.service.checkEnvironment()).toMatchObject({ available: false });
    f.env.DAYTONA_API_KEY = "fixture-daytona";
    expect(await f.service.evaluate(request)).toMatchObject({ status: "not-evaluated", reason: "environment", message: expect.stringContaining("尚未确认") });
  });
});

it.each([[1, 1, "passed"], [1, 2 / 3, "passed"], [1, 1 / 3, "worse"], [0, 1, "passed"]] as const)("平均分 %s → %s：%s", (a, b, status) => {
  const version = (score: number): VersionResults => ({ summary: { meanScore: score, totalTrials: 3, correctTrials: 0 }, tasks: Object.fromEntries([0, 1, 2].map(i => [String(i), { task: String(i), checksum: String(i), scores: [score] }])) });
  expect(compareResults(version(a), version(b), { schemaVersion: 1, generatedAt: new Date().toISOString(), datasets: ["sample"], model: "fixture", place: "local", trialsPerTask: 1, currentFromBaseline: false, resultDir: "/results" }).status).toBe(status);
});

it("剔除环境异常后正好剩一半可以比较，少于一半则不能比较", () => {
  const version = (excluded: number): VersionResults => ({ summary: { meanScore: 0, totalTrials: 4, correctTrials: 0 }, tasks: Object.fromEntries([0, 1, 2, 3].map(i => [String(i), { task: String(i), checksum: String(i), scores: [i < excluded ? 0 : 1], attempts: [{ score: i < excluded ? 0 : 1, inputTokens: 10, outputTokens: 2, durationMs: 100, ...(i < excluded ? { exception: { trial: 1, kind: "environment" as const, type: "RuntimeError", message: "容器不可用" } } : {}) }] }])) });
  const metadata = { schemaVersion: 1 as const, generatedAt: new Date().toISOString(), datasets: ["sample"], model: "fixture", place: "local" as const, trialsPerTask: 1, currentFromBaseline: false, resultDir: "/results" };
  expect(compareResults(version(2), version(2), metadata)).toMatchObject({ status: "passed", report: { taskCount: 2, taskWeight: 0.5, current: { meanScore: 1, totalTrials: 2, inputTokens: 20 } } });
  expect(() => compareResults(version(3), version(3), metadata)).toThrow("少于一半");
});

async function replayFixture(mode = "passed") {
  const f = await fixture(mode);
  const workspace = join(f.root, "workspace"); await mkdir(workspace); await writeFile(join(workspace, "note.txt"), "note");
  const lookup = vi.fn(async (_model: string): Promise<typeof model | undefined> => undefined);
  const storage = { inspect: async () => ({ header: { cwd: workspace }, events: [{ type: "user/message", surface: { kind: "append" }, data: { messageId: "m", content: "original task" } }, { type: "request/header", data: { model: "original" } }] }) } as never;
  const service = createHarnessEvaluation({ dataRoot: f.root, userHome: join(f.root, "empty-home"), env: f.env, resources: { archiveRoot: f.root, adapter: join(f.root, "actspace_agent.py") }, storage, modelConnection: { resolveDefaultModel: async () => model, resolveModel: lookup } });
  return { ...f, service, lookup };
}
it("评估之后每个会话独立运行两版，回退模型、无分数结果写进报告", async () => {
  const f = await replayFixture();
  const outcome = await f.service.evaluate({ ...request, replay: ["s1", "s2"], reason: "problem" });
  expect(outcome).toMatchObject({ status: "passed", replay: { status: "ran", sessions: [{ sessionId: "s1", status: "ran", originalModel: "original", model: "fixture", modelFallback: true, verdict: "unknown" }, { sessionId: "s2", status: "ran" }] } });
  const calls = await f.calls(); expect(calls).toHaveLength(3);
  for (const call of calls.slice(1)) expect(call).toMatchObject({ n_attempts: 1, verifier: { disable: true }, agents: [{ kwargs: { variant: "current" } }, { kwargs: { variant: "candidate" } }] });
  expect(calls[1].jobs_dir).not.toBe(calls[2].jobs_dir);
  expect(f.lookup).toHaveBeenCalledWith("original");
  const report = JSON.parse(await readFile(join(dirname(calls[1].jobs_dir), "report.json"), "utf8"));
  expect(report.sessions[0].tracePaths).toHaveProperty("candidate");
});
it("原模型连接可用就使用它；回放进程失败不改变评估结论", async () => {
  const f = await replayFixture("replay-fail");
  f.lookup.mockResolvedValue({ ...model, model: "original" });
  const outcome = await f.service.evaluate({ ...request, replay: ["s"] });
  expect(outcome).toMatchObject({ status: "passed", replay: { status: "error", sessions: [{ model: "original", modelFallback: false, status: "error" }] } });
});
it("云端或没有 Docker 明确跳过回放，不上传工作区", async () => {
  const f = await replayFixture();
  await writeEvolutionSettings(f.root, { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS, evaluation: { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS.evaluation, place: "cloud" } });
  expect(await f.service.evaluate({ ...request, replay: ["s"] })).toMatchObject({ replay: { status: "skipped", reason: expect.stringContaining("云端") } });
  await writeEvolutionSettings(f.root, DEFAULT_HARNESS_EVOLUTION_SETTINGS);
  await writeFile(join(f.root, "bin/docker"), "#!/bin/sh\nexit 1\n");
  expect(await f.service.evaluate({ ...request, replay: ["s"] })).toMatchObject({ replay: { status: "skipped", reason: expect.stringContaining("Docker") } });
  expect(f.lookup).not.toHaveBeenCalled();
});
