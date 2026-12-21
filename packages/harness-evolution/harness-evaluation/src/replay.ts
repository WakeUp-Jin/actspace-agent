import { access, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { delimiter, dirname, join, resolve } from "node:path";
import type { LlmServiceContract } from "@actspace/llm-service";
import type { ContextTextGetter, EvaluationReplay, EvaluationReplaySession, HarnessEvaluationRequest, ModelConnectionPort, ResolvedModelConnection } from "@actspace/shared";
import { evaluationEnvironment } from "./environment.js";
import { IncompatibleHarnessError, runHarbor } from "./harbor.js";
import { abortable } from "./process.js";
import { compressReplayTrace, judgeReplay, type ReplaySide, type ReplayJudgeOrder } from "./replay-judge.js";
import { copyReplayWorkspace, object, readReplaySession, ReplaySkipped, snapshotReplayUserContext, type ReplaySession, type ReplayStorage } from "./replay-session.js";
import type { EvaluationArchives, EvaluationResources } from "./resources.js";
import { writeJson } from "./storage.js";

export const REPLAY_BASE_IMAGE = "ubuntu:24.04";
export type ReplayRuntime = {
  /** 应用自己装的 Harbor 的可执行文件。 */
  harbor: string; env: NodeJS.ProcessEnv; environment: { type: string }; resources: EvaluationResources; archives: EvaluationArchives;
  defaultModel: ResolvedModelConnection; addSecrets(secrets: readonly string[]): void;
};
export type ReplayOptions = { dataRoot: string; storage?: ReplayStorage; modelConnection?: ModelConnectionPort; llm?: LlmServiceContract; getText?: ContextTextGetter; userHome?: string };
export type ReplayTrial = { trialDir: string; tracePath: string; finalPath: string };

export async function createReplayTask(session: ReplaySession, taskDir: string, signal?: AbortSignal) {
  const snapshot = await copyReplayWorkspace(session.workspaceRoot, join(taskDir, "environment/workspace"), signal);
  await writeFile(join(taskDir, "instruction.md"), session.instruction);
  await writeFile(join(taskDir, "task.toml"), 'version = "1.0"\n[agent]\ntimeout_sec = 1200\n[environment]\nbuild_timeout_sec = 600\n');
  await writeFile(join(taskDir, "environment/Dockerfile"), `FROM ${REPLAY_BASE_IMAGE}\nWORKDIR /workspace\nCOPY workspace/ /workspace/\n`);
  return `使用当前工作区副本（非历史快照）；${snapshot.tracked ? "仅 git 跟踪文件" : "全部普通文件"}，${snapshot.bytes} 字节；符号链接未复制`;
}

/** No verifier/reward is expected. Require one completed trial per side and actual CLI artifacts. */
export async function readReplayTrials(jobDir: string): Promise<Record<ReplaySide, ReplayTrial>> {
  const job = JSON.parse(await readFile(join(jobDir, "result.json"), "utf8"));
  if (!job.finished_at) throw new Error("回放 Harbor 运行没有正常结束");
  const trials: Partial<Record<ReplaySide, ReplayTrial>> = {};
  for (const entry of await readdir(jobDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const trialDir = join(jobDir, entry.name);
    if (!await access(join(trialDir, "result.json")).then(() => true, () => false)) continue;
    const result = JSON.parse(await readFile(join(trialDir, "result.json"), "utf8"));
    const variant = object(object(object(result.config).agent).kwargs).variant;
    if (variant !== "current" && variant !== "candidate") throw new Error("回放试次缺少版本标记");
    if (trials[variant]) throw new Error(`回放出现重复的 ${variant} 试次`);
    if (result.exception_info) throw new Error(`回放 ${variant} 运行失败：${String(object(result.exception_info).exception_type)}`);
    const agent = join(trialDir, "agent");
    const cli = JSON.parse(await readFile(join(agent, "result.json"), "utf8"));
    if (cli.status !== "completed") throw new Error(`回放 ${variant} 命令行未完成`);
    const tracePath = join(agent, "trace.jsonl");
    const finalPath = join(agent, "final-response.md");
    await access(tracePath); await access(finalPath);
    trials[variant] = { trialDir, tracePath, finalPath };
  }
  if (!trials.current || !trials.candidate) throw new Error("回放缺少当前版本或候选版本的轨迹");
  return { current: trials.current, candidate: trials.candidate };
}

export function skippedReplay(request: HarnessEvaluationRequest, reason: string): EvaluationReplay {
  return { status: "skipped", reason, sessions: (request.replay ?? []).slice(0, 3).map(sessionId => ({ sessionId, status: "skipped", reason })) };
}
export async function runReplay(input: {
  options: ReplayOptions; request: HarnessEvaluationRequest; resultDir: string; runtime: ReplayRuntime;
  signal: AbortSignal; clean(value: unknown): string;
}): Promise<EvaluationReplay> {
  const { options, request, resultDir, runtime, signal, clean } = input;
  if (!options.storage) return skippedReplay(request, "未回放：会话存储不可用");
  const root = join(resultDir, "replay");
  await mkdir(root, { recursive: true });
  let context: string | undefined;
  const sessions: EvaluationReplaySession[] = [];
  const ids = [...new Set(request.replay)].slice(0, 3);
  let incompatible: string | undefined;
  for (const [index, sessionId] of ids.entries()) {
    if (signal.aborted) { sessions.push({ sessionId, status: "skipped", reason: "未回放：评估已取消或超时" }); continue; }
    let details: Partial<EvaluationReplaySession> = {};
    const directory = join(root, `session-${index + 1}`);
    try {
      const session = await abortable(readReplaySession(options.storage, sessionId), signal);
      details = { ...(session.title ? { title: session.title } : {}), ...(session.model ? { originalModel: session.model } : {}) };
      const workspaceNote = await createReplayTask(session, join(directory, "tasks", "task"), signal);
      details = { ...details, workspaceNote };
      const resolved = session.model ? await abortable((options.modelConnection?.resolveModel?.(session.model) ?? Promise.resolve(undefined)).catch(() => undefined), signal) : undefined;
      const model = resolved?.apiKey && resolved.baseUrl && resolved.model ? resolved : runtime.defaultModel;
      details = { ...details, model: model.model, modelFallback: model !== resolved };
      context ??= await snapshotReplayUserContext(options.dataRoot, join(root, "user-context"), signal, options.userHome);
      const connection = evaluationEnvironment(runtime.env, { current: model, candidate: model }, "local");
      runtime.addSecrets(connection.secrets);
      const config = {
        job_name: "run", jobs_dir: directory, n_attempts: 1, n_concurrent_trials: 1,
        retry: { max_retries: 0 }, environment: runtime.environment, verifier: { disable: true },
        agents: (["current", "candidate"] as const).map(variant => ({ import_path: "actspace_agent:ActSpaceAgent", model_name: model.model, kwargs: {
          variant, archives: runtime.archives, artifact_root: resolve(request[variant].artifactRoot), selection_file: resolve(request[variant].selectionFile), user_context_root: context,
        } })), datasets: [{ path: join(directory, "tasks") }],
      };
      const configPath = join(directory, "job.json");
      await writeJson(configPath, config);
      const run = await runHarbor(runtime.harbor, configPath, join(directory, config.job_name), { env: { ...connection.env, PYTHONPATH: [dirname(runtime.resources.adapter), runtime.env.PYTHONPATH].filter(Boolean).join(delimiter) }, signal, logPath: join(directory, "harbor.log"), secrets: connection.secrets });
      if (run.code !== 0) throw new Error(`回放 Harbor 退出码 ${run.code}`);
      const trials = await readReplayTrials(join(directory, "run"));
      details = { ...details, tracePaths: { current: trials.current.tracePath, candidate: trials.candidate.tracePath }, trialDirs: { current: trials.current.trialDir, candidate: trials.candidate.trialDir } };
      let judgement: { verdict: "improved" | "worse" | "same" | "unknown"; reason: string; judgeOrder?: ReplayJudgeOrder };
      if (!options.llm) judgement = { verdict: "unknown", reason: "两版已回放，判定模型服务不可用" };
      else {
        try {
          const traces = { current: clean(await compressReplayTrace(trials.current.tracePath, trials.current.finalPath)), candidate: clean(await compressReplayTrace(trials.candidate.tracePath, trials.candidate.finalPath)) };
          judgement = await abortable(judgeReplay({ llm: options.llm, getText: options.getText, reason: request.reason ?? "", task: session.instruction, traces, signal }), signal);
        } catch (error) { judgement = { verdict: "unknown", reason: `两版已回放，未能判定：${clean(error)}` }; }
      }
      const completed: EvaluationReplaySession = { ...details, sessionId, status: "ran", ...judgement, reason: clean(judgement.reason) };
      await writeJson(join(directory, "judge.json"), completed);
      sessions.push(completed);
    } catch (error) {
      sessions.push({ ...details, sessionId, status: error instanceof ReplaySkipped || signal.aborted ? "skipped" : "error", reason: clean(error) });
      if (error instanceof IncompatibleHarnessError) {
        incompatible = clean(error);
        for (const id of ids.slice(index + 1)) sessions.push({ sessionId: id, status: "skipped", reason: incompatible });
        break;
      }
    }
  }
  const result: EvaluationReplay = incompatible
    ? { status: "error", reason: incompatible, sessions }
    : { status: sessions.some(session => session.status === "ran") ? "ran" : sessions.some(session => session.status === "error") ? "error" : "skipped", sessions };
  await writeJson(join(root, "report.json"), result);
  return result;
}
