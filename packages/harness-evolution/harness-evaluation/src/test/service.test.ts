import "./node-commands.js";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { editKey, writeEvolutionSettings } from "@actspace/harness-repo";
import { DEFAULT_HARNESS_EVOLUTION_SETTINGS, type EvaluationCredentials, type EvaluationCredentialsPort, type HarnessEvaluationRequest } from "@actspace/shared";
import { createHarnessEvaluation } from "../service.js";
import { installFakeHarbor } from "./harbor-fixture.js";
import { compareResults, type VersionResults } from "../results.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const model = { model: "fixture", provider: "fixture", api: "openai-completions" as const, baseUrl: "https://fixture.invalid", apiKey: "secret-never-write" };
const request: HarnessEvaluationRequest = { editName: "test", current: { key: "main@1", selectionFile: "/current.json", artifactRoot: "/artifacts" }, candidate: { key: "main@2", selectionFile: "/candidate.json", artifactRoot: "/artifacts" }, hostPlugins: [] };
/** 内存里的假登录信息端口：评估只经它拿 Key。 */
function memoryCredentials(initial: EvaluationCredentials = {}) {
  const store: { value: EvaluationCredentials } = { value: initial };
  const port: EvaluationCredentialsPort = {
    read: async () => store.value,
    save: async next => { store.value = { ...store.value, ...next }; },
    clear: async provider => { const { [provider]: _removed, ...rest } = store.value; store.value = rest; },
  };
  return { store, port };
}
async function fixture(mode = "passed", timeoutMs?: number) {
  const root = await mkdtemp(join(tmpdir(), "evaluation-")); roots.push(root);
  const bin = join(root, "bin"); await mkdir(bin);
  await writeEvolutionSettings(root, { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS, evaluation: { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS.evaluation, trialsPerTask: 1 } });
  await writeFile(join(bin, "docker.cjs"), 'console.log("29.3.1");');
  const harbor = `
const fs = require('node:fs'); const path = require('node:path');
if (process.argv.includes('--version')) { console.log('harbor 0.20.0'); process.exit(0); }
const config = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('-c') + 1], 'utf8'));
fs.appendFileSync(process.env.FIXTURE_CALLS, JSON.stringify(config) + '\\n');
const apiKey = process.env.ACTSPACE_EVAL_CANDIDATE_API_KEY;
if (process.env.FIXTURE_ADAPTER) {
 const check = require('node:child_process').spawnSync(process.env.FIXTURE_PYTHON,
   ['-I', '-B', process.env.FIXTURE_ADAPTER, process.argv[process.argv.indexOf('-c') + 1]], {stdio:'inherit'});
 if (check.status !== 0) process.exit(2);
 console.log(apiKey);
}
if (config.environment.type === 'modal') console.log(process.env.MODAL_TOKEN_ID, process.env.MODAL_TOKEN_SECRET);
fs.appendFileSync(process.env.FIXTURE_CALLS + '.env', JSON.stringify({ modal: process.env.MODAL_TOKEN_ID, daytona: process.env.DAYTONA_API_KEY }) + '\\n');
if (process.env.FIXTURE_OUTPUT) {
 const dir = path.join(config.jobs_dir, config.job_name);
 const values = [process.env.MODAL_TOKEN_ID, process.env.MODAL_TOKEN_SECRET, apiKey];
 if (!values.every(Boolean)) process.exit(2);
 fs.mkdirSync(path.join(dir, 'raw'), {recursive:true});
 fs.writeFileSync(path.join(dir,'job.log'), values.join(' '));
 fs.writeFileSync(path.join(dir,'raw/diagnostic.bin'), Buffer.concat([Buffer.from([0,255,1]), Buffer.alloc(65530), Buffer.from(values.join('|') + 'end')]));
 fs.writeFileSync(path.join(process.env.HOME,'ready'), 'ready');
}
if (process.env.FIXTURE_MODE === 'timeout') { setInterval(() => {}, 1000); return; }
if (process.env.FIXTURE_MODE === 'fail' || (process.env.FIXTURE_MODE === 'fail-first' && config.job_name === 'attempt-1')) { console.log(apiKey); process.exit(1); }
const dir = path.join(config.jobs_dir, config.job_name); fs.mkdirSync(dir, {recursive:true});
const invalid = process.env.FIXTURE_INVALID;
if (invalid === 'first' || (invalid === 'replay' && config.verifier.disable) || (invalid === 'retry' && config.tasks)) {
 const logs = path.join(dir, 'first-trial', 'agent');
 fs.mkdirSync(logs, {recursive:true});
 process.on('SIGINT', () => { fs.writeFileSync(path.join(dir, 'interrupted'), 'yes'); process.exit(130); });
 fs.writeFileSync(path.join(logs, 'stderr.log'), '[HARNESS_SELECTION_INVALID] Pinned Harness cannot mount: HarnessControlError: Candidate expands Host shared services');
 setTimeout(() => { fs.writeFileSync(path.join(dir, 'next-trial'), 'unexpected'); process.exit(3); }, 1500);
 return;
}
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
 fs.writeFileSync(path.join(dir, name, 'result.json'), JSON.stringify({task_name: 'task-' + i, task_checksum: (process.env.FIXTURE_CHECKSUM || 'checksum-') + i, source:'sample', config:{agent,task:{path:"task-"+i,source:"sample"}}, agent_result:{n_input_tokens:10,n_output_tokens:2}, verifier_result:{rewards:{reward:agent.kwargs.variant === 'candidate' && process.env.FIXTURE_MODE === 'worse' ? 0 : 1}}, exception_info:process.env.FIXTURE_MODE === 'cli-proxy' && config.job_name === 'attempt-1' && i === 0 && agent.kwargs.variant === 'candidate' ? {exception_type:'NonZeroAgentExitCodeError'} : process.env.FIXTURE_MODE === 'exception' ? {exception_type:'ContainerError'} : process.env.FIXTURE_MODE === 'agent-fail' && agent.kwargs.variant === 'candidate' ? {exception_type:'AgentTimeoutError',exception_message:apiKey} : process.env.FIXTURE_MODE === 'one-env' && agent.kwargs.variant === 'candidate' && i === 0 ? {exception_type:'EnvironmentStartTimeoutError'} : process.env.FIXTURE_MODE === 'both-env' && i === 0 ? {exception_type:'SandboxBuildFailedError'} : null, started_at:'2026-12-01T00:00:00Z',finished_at:'2026-12-01T00:00:01Z'})); count++;
}
if (invalid === 'relocation') {
 const logs = path.join(dir, 'candidate02', 'agent');
 fs.mkdirSync(logs, {recursive:true});
 fs.writeFileSync(path.join(logs, 'stderr.log'), '外来产物重新定位失败：缺少共享模块');
}
fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({finished_at:'done',n_total_trials:count,stats:{n_completed_trials:count,n_errored_trials:0,n_pending_trials:0,n_running_trials:0,n_cancelled_trials:0}}));
`;
  // 应用自己装的 Harbor；mode 为 no-harbor 时模拟没装。
  if (mode !== "no-harbor") await installFakeHarbor(root, { harbor });
  const adapter = join(root, "actspace_agent.py"); await writeFile(adapter, "# fixture\n");
  const calls = join(root, "calls.jsonl");
  const env: NodeJS.ProcessEnv = { HOME: root, PATH: bin, FIXTURE_BIN: bin, FIXTURE_MODE: mode, FIXTURE_CALLS: calls };
  const resources = { archiveRoot: root, adapter };
  const credentials = memoryCredentials();
  const service = createHarnessEvaluation({ dataRoot: root, env, resources, modelConnection: { resolveDefaultModel: async () => model }, timeoutMs, credentials: () => credentials.port });
  return { root, env, resources, service, ...credentials, calls: async () => (await readFile(calls, "utf8")).trim().split("\n").map(line => JSON.parse(line)) };
}

async function expectNoSecrets(root: string, markers: string[]) {
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const data = await readFile(file);
    for (const value of markers) expect(data.includes(value), file).toBe(false);
  }
}

const python = spawnSync(process.platform === "win32" ? "python" : "python3", ["-I", "-c", "import sys; print(sys.executable)"], { encoding: "utf8" });
function checkAdapter(env: NodeJS.ProcessEnv) {
  env.FIXTURE_PYTHON = python.stdout.trim();
  env.FIXTURE_ADAPTER = fileURLToPath(new URL("./adapter-probe.py", import.meta.url));
}

const incompatible = "Linux 命令行包与当前 Harness 不兼容，需在 Linux 上运行 pnpm package:agent-cli --linux-portable 重新打包（开发版产物目录 artifacts/agent-cli-managed/linux-{arm64,x64}/）。";

describe("Harbor 评估", () => {
  it.each(["first", "retry", "relocation"])("选择不兼容立即停止评估 %s，不比较、不写基线、不回放", async invalid => {
    const f = await replayFixture(invalid === "retry" ? "cli-proxy" : "passed");
    f.env.FIXTURE_INVALID = invalid;
    const result = await f.service.evaluate({ ...request, replay: ["s"] });
    expect(result).toMatchObject({ status: "not-evaluated", reason: "environment", message: incompatible, replay: { status: "skipped" } });
    const jobs = await f.calls();
    expect(jobs.map(job => job.job_name)).toEqual(invalid === "retry" ? ["attempt-1", "attempt-1-task-1"] : ["attempt-1"]);
    const last = jobs.at(-1);
    if (invalid !== "relocation") {
      const files = await readdir(join(last.jobs_dir, last.job_name));
      // Windows terminates the child directly, without a catchable SIGINT.
      if (process.platform !== "win32") expect(files).toContain("interrupted");
      expect(files).not.toContain("next-trial");
    }
    expect(await readdir(last.jobs_dir)).not.toContain("attempt-1-trials.json");
    expect(await readdir(dirname(last.jobs_dir))).not.toContain("candidate.json");
    expect(await readdir(join(f.root, "harness/evolution"))).not.toContain("baselines");
    expect(JSON.parse(await readFile(join(last.jobs_dir, "report.json"), "utf8"))).toEqual(result);
  }, 12000);

  it.skipIf(python.status !== 0).each(["deepseek:default", "openrouter:default", "cheaprouter.cc", "AiAPI", "CheapRouter 中转-Gemini"])(
    "连接编号 %s 在两版及候选单题重试中只经环境传递密钥", async provider => {
      const f = await fixture("cli-proxy");
      checkAdapter(f.env);
      const cloud = provider === "openrouter:default";
      if (cloud) {
        const defaults = DEFAULT_HARNESS_EVOLUTION_SETTINGS;
        await writeEvolutionSettings(f.root, { ...defaults, evaluation: { ...defaults.evaluation, place: "modal", trialsPerTask: 1 } });
        await mkdir(join(f.root, "linux-x64"));
        await writeFile(join(f.root, "linux-x64/actspace-agent.tar.gz"), "fixture");
        f.store.value = { modal: { tokenId: "test-modal-id", tokenSecret: "test-modal-secret" } };
      }
      const service = createHarnessEvaluation({ dataRoot: f.root, env: f.env, resources: f.resources, credentials: () => f.port,
        modelConnection: { resolveDefaultModel: async () => ({ ...model, provider }) } });
      const result = await service.evaluate(request);
      expect(result).toMatchObject({ status: "passed" });
      const calls = await f.calls();
      expect(calls).toMatchObject([
        { environment: { type: cloud ? "modal" : "docker" }, agents: [{ kwargs: { variant: "current" } }, { kwargs: { variant: "candidate" } }] },
        { job_name: "attempt-1-task-1", agents: [{ kwargs: { variant: "candidate" } }] },
      ]);
      expect(JSON.stringify({ calls, result })).not.toContain(model.apiKey);
      expect(await readFile(join(calls[0].jobs_dir, "harbor.log"), "utf8")).toContain("[已隐藏]");
      await expectNoSecrets(join(f.root, "harness/evolution"), [model.apiKey]);
    },
  );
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
  it("只带本 Agent 的题，按 Agent 存放结果并提升基线，底座和空目录只跑公开题", async () => {
    const f = await fixture();
    await writeEvolutionSettings(f.root, { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS });
    const tasks = join(f.root, "harness/evolution/tasks");
    for (const folder of ["legacy", "agents/agt_other/other", "agents/agt_test/own"]) {
      await mkdir(join(tasks, folder), { recursive: true });
      await writeFile(join(tasks, folder, "task.toml"), "version = '1.0'");
    }
    const own = { ...request, agentId: "agt_test" };
    const result = await f.service.evaluate(own);
    expect(result.status === "passed" && result.report.current.totalTrials).toBe(6);
    const registry = { name: "terminal-bench-sample", version: "2.0" };
    const [job] = await f.calls();
    expect(job).toMatchObject({ n_attempts: 2, n_concurrent_trials: 4, datasets: [registry, { path: join(tasks, "agents/agt_test") }] });
    expect(dirname(job.jobs_dir)).toBe(join(f.root, "harness/evolution/eval/agents/agt_test/test"));
    await f.service.adoptBaseline({ editName: request.editName, version: "agt_test@2" });
    expect(await f.service.evaluate({ ...own, current: { ...request.candidate, key: "agt_test@2" } }))
      .toMatchObject({ report: { currentFromBaseline: true } });
    await f.service.evaluate(request);
    await f.service.evaluate({ ...request, agentId: "agt_empty" });
    const calls = await f.calls();
    expect(dirname(calls[2].jobs_dir)).toBe(join(f.root, "harness/evolution/eval/test"));
    expect(calls.slice(2).map(call => call.datasets)).toEqual([[registry], [registry]]);
    await expect(f.service.evaluate({ ...request, agentId: "../other" })).rejects.toThrow();
  });
  it("保留显式添加的外部题集，不能通过设置把别人的自建题带进来", async () => {
    const f = await fixture();
    const external = join(f.root, "extra"); await mkdir(external);
    const tasks = join(f.root, "harness/evolution/tasks");
    const defaults = DEFAULT_HARNESS_EVOLUTION_SETTINGS;
    await writeEvolutionSettings(f.root, { ...defaults, evaluation: { ...defaults.evaluation, datasets: [
      ...defaults.evaluation.datasets, { kind: "directory", path: external },
      { kind: "directory", path: tasks }, { kind: "directory", path: join(tasks, "agents/agt_other") },
    ] } });
    await f.service.evaluate({ ...request, agentId: "agt_test" });
    await f.service.evaluate(request);
    const registry = { name: "terminal-bench-sample", version: "2.0" };
    expect((await f.calls()).map(job => job.datasets)).toEqual([[registry, { path: external }], [registry]]);
  });
  it("按带 Agent 标签的仓库键评估和提升基线，仍拒绝非法键", async () => {
    const f = await fixture();
    const agentId = "agt_1234567890";
    const editName = editKey(agentId, "x".repeat(40));
    const own = { ...request, agentId, editName };
    expect(editName).toHaveLength(52);
    expect(await f.service.evaluate(own)).toMatchObject({ status: "passed" });
    const [job] = await f.calls();
    expect(dirname(job.jobs_dir)).toBe(join(f.root, "harness/evolution/eval/agents", agentId, editName));
    await f.service.adoptBaseline({ editName, version: agentId + "@2" });
    expect(await f.service.evaluate({ ...own, current: { ...own.candidate, key: agentId + "@2" } }))
      .toMatchObject({ report: { currentFromBaseline: true } });
    for (const bad of ["../other", "a/b", "x".repeat(61)]) await expect(f.service.evaluate({ ...own, editName: bad })).rejects.toThrow();
  });
  it("外部目录的别名不能带入旧题或其他 Agent 的题", async () => {
    const f = await fixture();
    const tasks = join(f.root, "harness/evolution/tasks");
    const other = join(tasks, "agents/agt_other");
    const own = join(tasks, "agents/agt_test");
    for (const dir of [other, own, tasks]) {
      await mkdir(join(dir, "question"), { recursive: true });
      await writeFile(join(dir, "question/task.toml"), "");
    }
    await symlink(other, join(f.root, "alias"), "junction");
    await symlink(tasks, join(f.root, "legacy"), "junction");
    const defaults = DEFAULT_HARNESS_EVOLUTION_SETTINGS;
    await writeEvolutionSettings(f.root, { ...defaults, evaluation: { ...defaults.evaluation, datasets: [
      ...defaults.evaluation.datasets, { kind: "directory", path: join(f.root, "alias") }, { kind: "directory", path: join(f.root, "legacy") },
    ] } });
    expect(await f.service.evaluate({ ...request, agentId: "agt_test" })).toMatchObject({ status: "passed" });
    expect((await f.calls())[0].datasets).toEqual([{ name: "terminal-bench-sample", version: "2.0" }, { path: own }]);
  });
  it.for(["root", "agents", "owner", "question", "external", "manifest"] as const)("拒绝题集目录链接或配置链接 %s，不把混合目录交给 Harbor", async (kind, context) => {
    const f = await fixture();
    const tasks = join(f.root, "harness/evolution/tasks");
    const agents = join(tasks, "agents");
    const own = join(agents, "agt_test");
    const external = join(f.root, "extra");
    const target = join(f.root, "unrelated");
    await mkdir(target);
    await writeFile(join(target, "task.toml"), "");
    const alias = {
      root: tasks, agents, owner: own, question: join(own, "other"),
      external: join(external, "other"), manifest: join(own, "question/task.toml"),
    }[kind];
    await mkdir(dirname(alias), { recursive: true });
    if (kind === "manifest") {
      try { await symlink(join(target, "task.toml"), alias, "file"); }
      catch (error) {
        if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM") context.skip("Windows did not allow creation of a file symlink");
        throw error;
      }
    } else await symlink(target, alias, "junction");
    if (kind === "question") {
      await mkdir(join(own, "valid"));
      await writeFile(join(own, "valid/task.toml"), "");
    }
    if (kind === "external") {
      const defaults = DEFAULT_HARNESS_EVOLUTION_SETTINGS;
      await writeEvolutionSettings(f.root, { ...defaults, evaluation: { ...defaults.evaluation, datasets: [{ kind: "directory", path: external }] } });
    }
    expect(await f.service.evaluate({ ...request, agentId: "agt_test" })).toMatchObject({ status: "not-evaluated", message: expect.stringContaining("链接") });
    expect(await readdir(f.root)).not.toContain("calls.jsonl");
  });
  it("按名册模型和连接评估两版，只有没选模型才用默认连接", async () => {
    const f = await fixture();
    const ref = { model: "kimi:custom", connectionId: "fixture", thinking: null } as const;
    const getAgentModel = vi.fn(async (id: string) => id === "agt_test" ? ref : null);
    const resolveDefaultModel = vi.fn(async () => model);
    const resolveModel = vi.fn(async () => ({ ...model, model: "custom" }));
    const service = createHarnessEvaluation({ dataRoot: f.root, env: f.env, resources: f.resources, getAgentModel,
      modelConnection: { resolveDefaultModel, resolveModel } });
    const own = { ...request, agentId: "agt_test" };
    expect(await service.evaluate(own)).toMatchObject({ status: "passed", report: { model: "custom" } });
    expect(getAgentModel).toHaveBeenCalledWith("agt_test");
    expect(resolveModel).toHaveBeenCalledWith(ref.model, ref.connectionId);
    expect((await f.calls())[0].agents).toMatchObject([{ model_name: "custom" }, { model_name: "custom" }]);
    resolveModel.mockResolvedValueOnce({ ...model, provider: "other" });
    expect(await service.evaluate(own)).toMatchObject({ status: "not-evaluated", reason: "no-model" });
    expect(resolveDefaultModel).not.toHaveBeenCalled();
    expect(await service.evaluate({ ...request, agentId: "agt_empty" })).toMatchObject({ report: { model: "fixture" } });
    expect(resolveDefaultModel).toHaveBeenCalledOnce();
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
    await expectNoSecrets(results, [model.apiKey]);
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
    const f = await fixture("no-harbor");
    f.env.ACTSPACE_UV_PATH = join(f.root, "no-uv");
    expect(await f.service.checkEnvironment()).toMatchObject({ harbor: { state: "unavailable" }, local: { ok: true } });
    expect(await f.service.evaluate(request)).toMatchObject({ status: "not-evaluated", reason: "environment", message: "没有安装 Harbor" });
    f.env.ACTSPACE_UV_PATH = join(f.root, "uv");
    await writeFile(join(f.root, "uv"), "process.exit(0)");
    expect(await f.service.checkEnvironment()).toMatchObject({ harbor: { state: "missing" } });
    expect(await f.service.evaluate(request)).toMatchObject({ status: "not-evaluated", reason: "environment" });
    expect(await f.service.evaluate({ ...request, hostPlugins: ["host-plugin"] })).toMatchObject({ status: "unsupported" });
    const good = await fixture();
    const noModel = createHarnessEvaluation({ dataRoot: good.root, env: good.env });
    expect(await noModel.evaluate(request)).toMatchObject({ status: "not-evaluated", reason: "no-model" });
    await noModel.adoptBaseline({ editName: "missing", version: "main@3" });
  });
  it("选了 Modal 但没有连接就不评估，环境变量里的 Token 不算连接", async () => {
    const f = await fixture();
    await writeEvolutionSettings(f.root, { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS, evaluation: { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS.evaluation, place: "modal" } });
    await mkdir(join(f.root, "linux-x64"));
    await writeFile(join(f.root, "linux-x64/actspace-agent.tar.gz"), "fixture");
    Object.assign(f.env, { MODAL_TOKEN_ID: "fake-modal-id", MODAL_TOKEN_SECRET: "fake-modal-secret" });
    await writeFile(join(f.root, ".modal.toml"), "");
    expect(await f.service.evaluate(request)).toMatchObject({ status: "not-evaluated", reason: "environment", message: expect.stringContaining("没有连接 Modal") });
    await expect(f.calls()).rejects.toThrow();
  });
  it("云端不检查 Docker，Modal 的登录信息来自应用，日志和结果隐藏两项凭据", async () => {
    const f = await fixture();
    const evaluation = { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS.evaluation, place: "modal" as const };
    await writeEvolutionSettings(f.root, { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS, evaluation });
    await writeFile(join(f.root, "bin/docker.cjs"), 'require("node:fs").writeFileSync(require("node:path").join(process.env.HOME, "docker-called"), "invoked"); process.exit(1);');
    await mkdir(join(f.root, "linux-x64"));
    await writeFile(join(f.root, "linux-x64/actspace-agent.tar.gz"), "fixture");
    f.env.https_proxy = "http://127.0.0.1:7897";
    f.store.value = { modal: { tokenId: "fake-modal-id", tokenSecret: "fake-modal-secret" } };
    const result = await f.service.evaluate({ ...request, replay: ["s"] });
    expect(result).toMatchObject({ status: "passed", replay: { status: "skipped" } });
    const calls = await f.calls();
    expect(calls).toMatchObject([{ environment: { type: "modal" } }]);
    for (const agent of calls[0].agents) expect(agent.kwargs.archives).toEqual({ x64: join(f.root, "linux-x64", "actspace-agent.tar.gz") });
    expect(calls[0].verifier.env).toEqual({});
    const log = await readFile(join(calls[0].jobs_dir, "harbor.log"), "utf8");
    expect(log.trim()).toBe("[已隐藏] [已隐藏]");
    expect(JSON.stringify({ result, calls })).not.toContain("fake-modal-");
    expect(await readdir(f.root)).not.toContain("docker-called");
  });
  it("Daytona：Harbor 收到 daytona 配置，子进程环境里有 Key、没有 Modal 的 Token", async () => {
    const f = await fixture();
    await writeEvolutionSettings(f.root, { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS, evaluation: { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS.evaluation, place: "daytona", trialsPerTask: 1 } });
    await mkdir(join(f.root, "linux-x64"));
    await writeFile(join(f.root, "linux-x64/actspace-agent.tar.gz"), "fixture");
    f.env.MODAL_TOKEN_ID = "env-modal-id";
    f.store.value = { modal: { tokenId: "ak-FAKE-0000000000", tokenSecret: "as-FAKE" }, daytona: { apiKey: "dtn_fake_000000000" } };
    const result = await f.service.evaluate(request);
    expect(result).toMatchObject({ status: "passed" });
    expect(await f.calls()).toMatchObject([{ environment: { type: "daytona" } }]);
    const envs = (await readFile(`${join(f.root, "calls.jsonl")}.env`, "utf8")).trim().split("\n").map(line => JSON.parse(line));
    expect(envs).toEqual([{ daytona: "dtn_fake_000000000" }]);
    expect(JSON.stringify(result)).not.toContain("dtn_fake_");
  });
  it("发布版只有一份命令行包时云端照常评估，任务配置里两种架构都指向这一份", async () => {
    const f = await fixture();
    if (python.status === 0) checkAdapter(f.env);
    await writeEvolutionSettings(f.root, { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS, evaluation: { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS.evaluation, place: "modal", trialsPerTask: 1 } });
    const shared = join(f.root, "actspace-agent.tar.gz");
    await writeFile(shared, "fixture");
    f.store.value = { modal: { tokenId: "fake-modal-id", tokenSecret: "fake-modal-secret" } };
    expect(await f.service.evaluate(request)).toMatchObject({ status: "passed" });
    const calls = await f.calls();
    expect(calls).toMatchObject([{ environment: { type: "modal" } }]);
    for (const agent of calls[0].agents) expect(agent.kwargs.archives).toEqual({ arm64: shared, x64: shared });
  });
  it("Harbor 正在安装时不评估", async () => {
    const f = await fixture("no-harbor");
    await writeEvolutionSettings(f.root, { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS, evaluation: { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS.evaluation, place: "modal" } });
    await writeFile(join(f.root, "uv"), "setTimeout(() => {}, 30000);");
    f.env.ACTSPACE_UV_PATH = join(f.root, "uv");
    const lifetime = new AbortController();
    const service = createHarnessEvaluation({ dataRoot: f.root, env: f.env, resources: f.resources, modelConnection: { resolveDefaultModel: async () => model }, credentials: () => f.port, lifetime: lifetime.signal });
    try {
      expect(await service.installHarbor({})).toMatchObject({ ok: true, status: { harbor: { state: "installing" } } });
      expect(await service.evaluate(request)).toMatchObject({ status: "not-evaluated", reason: "environment", message: "Harbor 正在安装，装完后再试" });
    } finally { lifetime.abort(); }
  });
  it.each(["passed", "fail", "cli-proxy", "cancel", "timeout"])("云端 %s 结束后递归检查所有产物中的两项登录值", async mode => {
    const f = await fixture(mode === "cancel" ? "timeout" : mode, mode === "timeout" ? 2000 : undefined);
    const defaults = DEFAULT_HARNESS_EVOLUTION_SETTINGS;
    await writeEvolutionSettings(f.root, { ...defaults, evaluation: { ...defaults.evaluation, place: "modal", trialsPerTask: 1 } });
    await mkdir(join(f.root, "linux-x64"));
    await writeFile(join(f.root, "linux-x64/actspace-agent.tar.gz"), "fixture");
    const markers = ["test-modal-id-41", "test-modal-secret-52", model.apiKey];
    f.store.value = { modal: { tokenId: markers[0]!, tokenSecret: markers[1]! } };
    Object.assign(f.env, { FIXTURE_OUTPUT: "yes" });
    const controller = new AbortController();
    const run = f.service.evaluate(request, controller.signal);
    if (mode === "cancel") {
      const stopped = expect(run).rejects.toMatchObject({ name: "AbortError" });
      try { await vi.waitFor(async () => expect(await readdir(f.root)).toContain("ready"), { timeout: 3000 }); }
      finally { controller.abort(); }
      await stopped;
    } else {
      const result = await run;
      expect(result).toMatchObject(mode === "fail" || mode === "timeout"
        ? { status: "not-evaluated", reason: mode === "timeout" ? "timeout" : "error" } : { status: "passed" });
      for (const value of markers) expect(JSON.stringify(result)).not.toContain(value);
    }
    const calls = await f.calls();
    expect(calls.map(job => job.job_name)).toEqual(mode === "cli-proxy" ? ["attempt-1", "attempt-1-task-1"]
      : mode === "fail" ? ["attempt-1", "attempt-2"] : ["attempt-1"]);
    for (const job of calls) {
      const log = await readFile(join(job.jobs_dir, job.job_name, "raw/diagnostic.bin"));
      expect(log.subarray(0, 3)).toEqual(Buffer.from([0, 255, 1]));
      expect(log.toString().endsWith("end")).toBe(true);
    }
    await expectNoSecrets(join(f.root, "harness/evolution"), markers);
  }, 10000);
  it("云端没装 Harbor 或只有 arm64 包时说明缺项，~/.modal.toml 不算连接", async () => {
    const f = await fixture("no-harbor");
    await writeEvolutionSettings(f.root, { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS, evaluation: { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS.evaluation, place: "modal" } });
    await writeFile(join(f.root, ".modal.toml"), "");
    f.store.value = { modal: { tokenId: "ak-FAKE-0000000000", tokenSecret: "as-FAKE" } };
    await mkdir(join(f.root, "linux-arm64"));
    await writeFile(join(f.root, "linux-arm64/actspace-agent.tar.gz"), "fixture");
    f.env.ACTSPACE_UV_PATH = join(f.root, "no-uv");
    const status = await f.service.checkEnvironment();
    expect(status.harbor).toEqual({ state: "unavailable" });
    expect(status.modal).toMatchObject({ connected: true });
    expect(await f.service.evaluate(request)).toMatchObject({ status: "not-evaluated", message: expect.stringContaining("没有安装 Harbor") });
    const installed = await fixture();
    await writeEvolutionSettings(installed.root, { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS, evaluation: { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS.evaluation, place: "modal" } });
    installed.store.value = { modal: { tokenId: "ak-FAKE-0000000000", tokenSecret: "as-FAKE" } };
    expect(await installed.service.evaluate(request)).toMatchObject({ status: "not-evaluated", message: expect.stringContaining("linux-x64") });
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
  const archive = join(f.root, "linux-arm64", "actspace-agent.tar.gz");
  await mkdir(dirname(archive)); await writeFile(archive, "fixture");
  const outcome = await f.service.evaluate({ ...request, replay: ["s1", "s2"], reason: "problem" });
  expect(outcome).toMatchObject({ status: "passed", replay: { status: "ran", sessions: [{ sessionId: "s1", status: "ran", originalModel: "original", model: "fixture", modelFallback: true, verdict: "unknown" }, { sessionId: "s2", status: "ran" }] } });
  const calls = await f.calls(); expect(calls).toHaveLength(3);
  for (const call of calls.slice(1)) expect(call).toMatchObject({ n_attempts: 1, verifier: { disable: true }, agents: [{ kwargs: { variant: "current", archives: { arm64: archive } } }, { kwargs: { variant: "candidate", archives: { arm64: archive } } }] });
  expect(calls[1].jobs_dir).not.toBe(calls[2].jobs_dir);
  expect(f.lookup).toHaveBeenCalledWith("original");
  const report = JSON.parse(await readFile(join(dirname(calls[1].jobs_dir), "report.json"), "utf8"));
  expect(report.sessions[0].tracePaths).toHaveProperty("candidate");
});
it.skipIf(python.status !== 0)("回放换连接后两版都只收到原会话的密钥", async () => {
  const f = await replayFixture();
  checkAdapter(f.env);
  const original = { ...model, model: "original", provider: "中转:replay", apiKey: "replay-only-key" };
  f.lookup.mockResolvedValue(original);
  const result = await f.service.evaluate({ ...request, replay: ["s"] });
  expect(result).toMatchObject({ status: "passed", replay: { status: "ran", sessions: [{ model: "original", modelFallback: false }] } });
  await expectNoSecrets(join(f.root, "harness/evolution"), [model.apiKey, original.apiKey]);
});
it("选择不兼容立即停止回放，保留主评估结论并跳过后续会话", async () => {
  const f = await replayFixture();
  f.env.FIXTURE_INVALID = "replay";
  const result = await f.service.evaluate({ ...request, replay: ["s1", "s2", "s3"] });
  expect(result).toMatchObject({ status: "passed", replay: { status: "error", reason: incompatible, sessions: [
    { sessionId: "s1", status: "error", reason: incompatible },
    { sessionId: "s2", status: "skipped", reason: incompatible },
    { sessionId: "s3", status: "skipped", reason: incompatible },
  ] } });
  const jobs = await f.calls();
  expect(jobs.map(job => job.job_name)).toEqual(["attempt-1", "run"]);
  const files = await readdir(join(jobs[1].jobs_dir, "run"));
  if (process.platform !== "win32") expect(files).toContain("interrupted");
  expect(files).not.toContain("next-trial");
  expect(f.lookup).toHaveBeenCalledOnce();
  expect(JSON.parse(await readFile(join(dirname(jobs[1].jobs_dir), "report.json"), "utf8"))).toEqual(result.replay);
}, 10000);

it("原模型连接可用就使用它；回放进程失败不改变评估结论", async () => {
  const f = await replayFixture("replay-fail");
  f.lookup.mockResolvedValue({ ...model, model: "original" });
  const outcome = await f.service.evaluate({ ...request, replay: ["s"] });
  expect(outcome).toMatchObject({ status: "passed", replay: { status: "error", sessions: [{ model: "original", modelFallback: false, status: "error" }] } });
});
it("云端或没有 Docker 明确跳过回放，不上传工作区", async () => {
  const f = await replayFixture();
  await writeEvolutionSettings(f.root, { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS, evaluation: { ...DEFAULT_HARNESS_EVOLUTION_SETTINGS.evaluation, place: "modal" } });
  expect(await f.service.evaluate({ ...request, replay: ["s"] })).toMatchObject({ replay: { status: "skipped", reason: expect.stringContaining("云端") } });
  await writeEvolutionSettings(f.root, DEFAULT_HARNESS_EVOLUTION_SETTINGS);
  await writeFile(join(f.root, "bin/docker.cjs"), "process.exit(1);");
  expect(await f.service.evaluate({ ...request, replay: ["s"] })).toMatchObject({ replay: { status: "skipped", reason: expect.stringContaining("Docker") } });
  expect(f.lookup).not.toHaveBeenCalled();
});
