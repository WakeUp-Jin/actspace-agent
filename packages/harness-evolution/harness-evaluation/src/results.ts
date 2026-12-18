import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { EvaluationReport, EvaluationTrialException, EvaluationVersionScore } from "@actspace/shared";
import { incompatibleHarness } from "./harbor.js";

type Trial = { score: number; exception?: EvaluationTrialException; taskConfig?: Record<string, unknown>; inputTokens: number; outputTokens: number; durationMs: number };
type HarborFailure = { exception_type: string; exception_message?: string; exception_traceback?: string };
type HarborTrialConfig = { agent?: { kwargs?: { variant?: "current" | "candidate" } }; task?: Record<string, unknown> };
type HarborTrial = { config?: HarborTrialConfig; task_name: string; task_checksum?: string; source?: string; task_id?: { path?: string }; exception_info?: HarborFailure; step_results?: { exception_info?: HarborFailure }[]; verifier_result?: { rewards?: { reward?: number } }; agent_result?: { n_input_tokens?: number; n_output_tokens?: number }; started_at?: string; finished_at?: string };
type TaskScore = { task: string; checksum: string; scores: number[]; attempts?: Trial[] };
export type VersionResults = { summary: EvaluationVersionScore; tasks: Record<string, TaskScore> };
export type Results = Partial<Record<"current" | "candidate", VersionResults>>;
export class BaselineMismatchError extends Error {}
/** 没法比较：`message` 是给人看的短句；完整的异常放在 `details`，由调用方写进报告文件。 */
export class ComparisonUnavailableError extends Error {
  constructor(message: string, readonly details?: unknown) { super(message); this.name = "ComparisonUnavailableError"; }
}
const SIDE_LABEL = { current: "当前版本", candidate: "候选版本" } as const;
const clip = (text: string, length: number) => text.length > length ? `${text.slice(0, length)}…` : text;
/** 一次异常的一句话：类型加消息的第一行；带 stderr 的多行消息再补最后一行（错误通常在末尾）。 */
export function describeException(error: EvaluationTrialException): string {
  const lines = error.message.split("\n").map(line => line.trim()).filter(Boolean);
  const first = lines[0] ?? "";
  const last = lines.length > 1 ? lines[lines.length - 1]! : "";
  const text = [first, last && last !== first ? last : ""].filter(Boolean).map(line => clip(line, 120)).join(" / ");
  return `${error.type}${text && text !== error.type ? `：${text}` : ""}`;
}
/** 一边的异常，最多写前两次。 */
function describeSide(errors: readonly EvaluationTrialException[]): string {
  const shown = errors.slice(0, 2).map(error => `第 ${error.trial} 次 ${describeException(error)}`).join("；");
  return errors.length > 2 ? `${shown}；共 ${errors.length} 次` : shown;
}
const agentErrors = new Set(["AgentTimeoutError", "NonZeroAgentExitCodeError", "OutputTokenExceededError", "ContextWindowExceededError", "ContextLengthExceededError", "OutputLengthExceededError", "AgentSafetyRefusalError", "ContentPolicyViolationError", "UnsupportedModelParametersError"]);
const connectionErrors = new Set(["authentication", "permission", "quota", "rate-limit", "provider", "proxy", "network", "timeout", "malformed-stream"]);

/** 安装也会抛 NonZeroAgentExitCodeError，先看阶段，不能只看类型。 */
export function classifyException(error: HarborFailure, stderr = "", cliCode?: string): "agent" | "environment" {
  if (/_setup_agent|self\.install\(|async def install|EnvironmentStart|SandboxBuild/.test(error.exception_traceback ?? "") || incompatibleHarness(stderr)) return "environment";
  if (error.exception_type === "NonZeroAgentExitCodeError" && cliCode && connectionErrors.has(cliCode)) return "environment";
  if (agentErrors.has(error.exception_type)) return "agent";
  return "environment";
}
/** Harbor 只看 reward 时，会漏掉判分脚本把仿真器或依赖安装失败写成零分的情况。 */
export function verifierEnvironmentFailure(output: string): string | undefined {
  if (/qemu: uncaught target signal|exec format error/i.test(output)) return "验证器的容器架构或仿真器执行失败";
  if (/(?:Failed to fetch|failed to download|Failed to download|could not download)[^\n]*(?:404|Not Found)|HTTP status client error \(404 Not Found\) for url/.test(output)) return "验证器依赖下载 404";
  return undefined;
}
const summary = (trials: Trial[]): EvaluationVersionScore => ({ meanScore: trials.length ? trials.reduce((n, t) => n + t.score, 0) / trials.length : 0, correctTrials: trials.filter(t => t.score === 1).length, totalTrials: trials.length, inputTokens: trials.reduce((n, t) => n + t.inputTokens, 0), outputTokens: trials.reduce((n, t) => n + t.outputTokens, 0), durationMs: trials.reduce((n, t) => n + t.durationMs, 0) });
const attempts = (task: TaskScore): Trial[] => task.attempts ?? task.scores.map(score => ({ score, inputTokens: 0, outputTokens: 0, durationMs: 0 }));
function keyOf(config: HarborTrialConfig | undefined, name: string, source: string): string { return JSON.stringify(config?.task ? [config.task.git_url ?? "local", config.task.path] : [source, name]); }

/** 退出 0 也要逐题检查；Agent 失败记零，环境失败留给单题重试。 */
export async function readResults(jobDir: string, sides: readonly ("current" | "candidate")[], trials: number): Promise<Results> {
  const job = JSON.parse(await readFile(join(jobDir, "result.json"), "utf8"));
  if (!job.finished_at || job.stats?.n_pending_trials !== 0 || job.stats?.n_running_trials !== 0 || job.stats?.n_cancelled_trials !== 0) throw new Error("Harbor 任务未完成，请查看逐题 result.json");
  const results: Results = {};
  let count = 0;
  for (const entry of await readdir(jobDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = join(jobDir, entry.name);
    let result: HarborTrial;
    try { result = JSON.parse(await readFile(join(directory, "result.json"), "utf8")); }
    catch (error) {
      const config: HarborTrialConfig | undefined = await readFile(join(directory, "config.json"), "utf8").then(JSON.parse).catch(() => undefined);
      if (!config) continue;
      result = { config, task_name: String(config.task?.path).split("/").pop()!, exception_info: { exception_type: "ResultFileReadError", exception_message: `逐题 result.json 读取失败：${error instanceof Error ? error.message : String(error)}` } };
    }
    const side = result.config?.agent?.kwargs?.variant;
    if (!side || !sides.includes(side)) throw new Error(`Harbor 返回未知版本：${String(side)}`);
    const failures = [result.exception_info, ...(result.step_results ?? []).map(step => step.exception_info)].filter((failure): failure is HarborFailure => !!failure);
    const cliCode: string | undefined = failures.length ? await readFile(join(directory, "agent/result.json"), "utf8").then(text => {
      const value = JSON.parse(text) as { error?: { code?: unknown } };
      return typeof value.error?.code === "string" ? value.error.code : undefined;
    }).catch(() => undefined) : undefined;
    let exception: EvaluationTrialException | undefined;
    for (const failure of failures) {
      const stderr = await readFile(join(directory, "agent/stderr.log"), "utf8").catch(() => "");
      const kind = classifyException(failure, stderr, cliCode);
      if (!exception || kind === "environment") exception = { trial: 0, kind, type: failure.exception_type, message: `${failure.exception_message ?? failure.exception_type}${cliCode ? `；CLI 错误码：${cliCode}` : ""}${stderr ? `\n${stderr.slice(-16_384)}` : ""}` };
    }
    const verifierOutput = await readFile(join(directory, "verifier/test-stdout.txt"), "utf8").catch(() => "");
    const verifierFailure = verifierEnvironmentFailure(verifierOutput);
    if (verifierFailure) exception = { trial: 0, kind: "environment", type: "VerifierEnvironmentError", message: verifierFailure };
    const reward = exception ? 0 : result.verifier_result?.rewards?.reward;
    if (typeof reward !== "number" || !Number.isFinite(reward) || reward < 0 || reward > 1 || typeof result.task_name !== "string") throw new Error(`Harbor 题目 ${result.task_name} 缺少有效奖励`);
    if (!exception && typeof result.task_checksum !== "string") throw new Error(`Harbor 题目 ${result.task_name} 缺少校验信息`);
    const key = keyOf(result.config, result.task_name, result.source ?? result.task_id?.path ?? "local");
    const version = results[side] ??= { summary: summary([]), tasks: {} };
    const task = version.tasks[key] ??= { task: result.task_name, checksum: result.task_checksum ?? "", scores: [], attempts: [] };
    if (task.checksum && result.task_checksum && task.checksum !== result.task_checksum) throw new Error(`评估期间题目发生变化：${result.task_name}`);
    if (exception) exception = { ...exception, trial: task.scores.length + 1 };
    const duration = Date.parse(result.finished_at ?? "") - Date.parse(result.started_at ?? "");
    task.attempts!.push({ score: reward, exception, taskConfig: result.config?.task, inputTokens: result.agent_result?.n_input_tokens ?? 0, outputTokens: result.agent_result?.n_output_tokens ?? 0, durationMs: Number.isFinite(duration) && duration >= 0 ? duration : 0 });
    task.scores.push(reward); count++;
  }
  if (count !== job.n_total_trials || count !== job.stats.n_completed_trials) throw new Error("Harbor 的汇总与逐题结果数量不一致");
  for (const side of sides) {
    const version = results[side];
    if (!version || !Object.keys(version.tasks).length || Object.values(version.tasks).some(task => task.scores.length !== trials)) throw new Error(`Harbor 的 ${side} 题目或次数不完整`);
    version.summary = summary(Object.values(version.tasks).flatMap(attempts));
  }
  return results;
}

export function environmentRetries(results: Results) {
  return Object.entries(results).flatMap(([side, version]) => Object.entries(version.tasks).flatMap(([key, task]) => attempts(task).flatMap((trial, index) => trial.exception?.kind === "environment" ? [{ side: side as "current" | "candidate", key, index, task, trial }] : [])));
}
export function replaceRetry(results: Results, retry: ReturnType<typeof environmentRetries>[number], replacement: VersionResults): void {
  const task = replacement.tasks[retry.key];
  if (!task || Object.keys(replacement.tasks).length !== 1) throw new Error("单题重试返回了不同的题目");
  if (retry.task.checksum && task.checksum && retry.task.checksum !== task.checksum) throw new Error("单题重试期间题目发生变化");
  const target = results[retry.side]!.tasks[retry.key]!;
  const trial = attempts(task)[0]!;
  target.attempts![retry.index] = { ...trial, ...(trial.exception ? { exception: { ...trial.exception, trial: retry.index + 1 } } : {}) };
  target.scores[retry.index] = trial.score;
  if (!target.checksum) target.checksum = task.checksum;
}

export function compareResults(current: VersionResults, candidate: VersionResults, metadata: Omit<EvaluationReport, "current" | "candidate" | "tasks" | "taskCount" | "taskWeight" | "delta" | "excludedTasks">): { status: "passed" | "worse"; report: EvaluationReport } {
  const keys = Object.keys(current.tasks).sort();
  if (!keys.length || JSON.stringify(keys) !== JSON.stringify(Object.keys(candidate.tasks).sort())) throw new BaselineMismatchError("当前版本与候选的题目集合不一致，基线需要重跑");
  const excludedTasks: NonNullable<EvaluationReport["excludedTasks"]>[number][] = [];
  const included: string[] = [];
  const tasks = keys.flatMap(key => {
    const a = current.tasks[key]!; const b = candidate.tasks[key]!;
    const errors = (task: TaskScore) => attempts(task).flatMap(t => t.exception ? [t.exception] : []);
    const ae = errors(a), be = errors(b);
    const envA = ae.some(e => e.kind === "environment"), envB = be.some(e => e.kind === "environment");
    if (envA && envB) { excludedTasks.push({ task: a.task, current: ae, candidate: be }); return []; }
    if (envA || envB) {
      const side = envA ? "current" : "candidate";
      throw new ComparisonUnavailableError(`题目 ${a.task} 只有一边环境异常，无法公平比较。${SIDE_LABEL[side]}：${describeSide((envA ? ae : be).filter(e => e.kind === "environment"))}`, { task: a.task, current: ae, candidate: be });
    }
    if (a.checksum !== b.checksum || a.scores.length !== b.scores.length) throw new BaselineMismatchError(`题目 ${a.task} 内容或次数不同，基线需要重跑`);
    included.push(key);
    const score = (task: TaskScore) => ({ meanScore: task.scores.reduce((n, s) => n + s, 0) / task.scores.length, correctTrials: task.scores.filter(s => s === 1).length, exceptions: errors(task) });
    return [{ task: a.task, trials: a.scores.length, current: score(a), candidate: score(b) }];
  });
  if (!included.length || included.length < keys.length / 2) {
    const shown = excludedTasks.slice(0, 3).map(item => `${item.task}（${[item.current.find(e => e.kind === "environment") ? `当前版本 ${describeException(item.current.find(e => e.kind === "environment")!)}` : "", item.candidate.find(e => e.kind === "environment") ? `候选版本 ${describeException(item.candidate.find(e => e.kind === "environment")!)}` : ""].filter(Boolean).join("；")}）`).join("；");
    throw new ComparisonUnavailableError(`环境异常剔除后只剩 ${included.length}/${keys.length} 道题，少于一半，无法比较。剔除的题：${shown}${excludedTasks.length > 3 ? `；另有 ${excludedTasks.length - 3} 道` : ""}`, { excludedTasks });
  }
  // 老单测构造没有 attempts；真实结果和基线均按保留题重新汇总。
  const aggregate = (version: VersionResults) => Object.values(version.tasks).every(t => t.attempts) ? summary(included.flatMap(key => attempts(version.tasks[key]!))) : { ...version.summary, meanScore: included.flatMap(key => version.tasks[key]!.scores).reduce((n, s) => n + s, 0) / included.flatMap(key => version.tasks[key]!.scores).length };
  const a = aggregate(current), b = aggregate(candidate);
  const delta = b.meanScore - a.meanScore;
  const taskWeight = 1 / included.length;
  const status = -delta - taskWeight > Number.EPSILON * 8 ? "worse" : "passed";
  return { status, report: { ...metadata, current: a, candidate: b, tasks, excludedTasks, delta, taskCount: included.length, taskWeight } };
}
