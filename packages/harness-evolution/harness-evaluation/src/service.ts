import { randomUUID } from "node:crypto";
import { access, lstat, mkdir, readdir, realpath, rm, writeFile } from "node:fs/promises";
import * as nodePath from "node:path";
import { delimiter, dirname, join, resolve } from "node:path";
import { isAgentId, readEvolutionSettings } from "@actspace/harness-repo";
import type {
  AgentModelRef,
  EvaluationAbortSignal,
  EvaluationCredentialsPort,
  EvaluationOutcome,
  EvolutionDatasetSource,
  HarnessEvaluationService,
  ModelConnectionPort,
} from "@actspace/shared";
import { homePath, isLexicallyInside } from "@actspace/shared";
import { createEvaluationProviders } from "./components.js";
import { prepareDockerEvaluation } from "./docker.js";
import { checkEnvironment, evaluationEnvironment } from "./environment.js";
import { IncompatibleHarnessError, runHarbor } from "./harbor.js";
import { abortable, abortError } from "./process.js";
import { redactEvaluationArtifacts } from "./redact.js";
import { type EvaluationResources, evaluationArchives, evaluationResources } from "./resources.js";
import {
  BaselineMismatchError,
  ComparisonUnavailableError,
  compareResults,
  environmentRetries,
  readResults,
  replaceRetry,
} from "./results.js";
import { type Baseline, baselineFile, editDirectory, readBaseline, writeJson } from "./storage.js";
import { runReplay, skippedReplay, type ReplayOptions, type ReplayRuntime } from "./replay.js";

export type EvaluationOptions = ReplayOptions & {
  getAgentModel?: (agentId: string) => Promise<AgentModelRef | null | undefined>;
  getSettings?: () => Promise<import("@actspace/shared").HarnessEvolutionSettings> | undefined;
  dataRoot: string;
  modelConnection?: ModelConnectionPort;
  env?: NodeJS.ProcessEnv;
  resources?: EvaluationResources;
  timeoutMs?: number;
  lifetime?: EvaluationAbortSignal;
  /** Host 保存评估登录信息的接口；没有时云端显示为没连接。 */
  credentials?: () => EvaluationCredentialsPort | undefined;
};
const TWO_HOURS = 2 * 60 * 60 * 1000;

async function evaluationModel(options: EvaluationOptions, agentId?: string) {
  const ref = agentId === undefined ? undefined : await options.getAgentModel?.(agentId);
  if (!ref) return options.modelConnection?.resolveDefaultModel();
  const model = await options.modelConnection?.resolveModel?.(ref.model, ref.connectionId);
  // Host 按完整模型键查表。连接被重新绑定时，不能悄悄换到另一条连接。
  return ref.connectionId && model?.provider !== ref.connectionId ? undefined : model;
}

// Harbor 会自行枚举整个题集。不能只验证第一道题就把带有目录链接的题集交给它。
async function hasTasks(directory: string) {
  let found = false;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error(`题集内不能使用链接：${join(directory, entry.name)}`);
    if (!entry.isDirectory()) continue;
    const file = join(directory, entry.name, "task.toml");
    const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (info?.isSymbolicLink()) throw new Error(`题目配置不能使用链接：${file}`);
    if (info?.isFile()) found = true;
  }
  return found;
}

async function evaluationSources(dataRoot: string, datasets: readonly EvolutionDatasetSource[], agentId?: string) {
  if (agentId === undefined) return datasets.filter(source => source.kind === "registry");
  const root = homePath(dataRoot, "harnessEvolutionTasks");
  const agents = join(root, "agents");
  const tasks = join(agents, agentId);
  for (const directory of [root, agents, tasks]) {
    await mkdir(directory, { recursive: true });
    if ((await lstat(directory)).isSymbolicLink()) throw new Error(`自建题目录不能使用链接：${directory}`);
  }
  const realRoot = await realpath(root);
  const sources: EvolutionDatasetSource[] = [];
  for (const source of datasets) {
    if (source.kind === "directory") {
      if (isLexicallyInside(nodePath, root, source.path, { includeRoot: true })) continue;
      const directory = await realpath(source.path);
      if (isLexicallyInside(nodePath, realRoot, directory, { includeRoot: true })) continue;
      await hasTasks(directory);
    }
    sources.push(source);
  }
  if (await hasTasks(tasks)) sources.push({ kind: "directory", path: tasks });
  return sources;
}

export function createHarnessEvaluation(options: EvaluationOptions): HarnessEvaluationService {
  const env = options.env ?? process.env;
  const settingsForEvaluation = () => options.getSettings?.() ?? readEvolutionSettings(options.dataRoot);
  const active = new Set<string>();
  const providers = createEvaluationProviders({ dataRoot: options.dataRoot, env, lifetime: options.lifetime, credentials: () => options.credentials?.(), busy: () => active.size > 0 });
  return {
    checkEnvironment: () => providers.status(),
    installHarbor: input => providers.installHarbor(input),
    connectProvider: input => providers.connect(input),
    disconnectProvider: provider => providers.disconnect(provider),
    adoptBaseline: async ({ editName, version }) => {
      const harnessId = version.split("@", 1)[0]!;
      const root = editDirectory(options.dataRoot, editName, isAgentId(harnessId) ? harnessId : undefined);
      const candidate = await readBaseline(join(root, "candidate.json"));
      if (!candidate) return;
      const { results, schemaVersion, ...identity } = candidate;
      const adopted = { ...identity, version };
      await writeJson(baselineFile(options.dataRoot, adopted), { schemaVersion, ...adopted, results });
    },
    evaluate: async (request, signal) => {
      if (signal?.aborted || options.lifetime?.aborted) throw abortError();
      const root = editDirectory(options.dataRoot, request.editName, request.agentId);
      if (active.has(root)) return { status: "not-evaluated", reason: "error", message: "这个修改正在评估" };
      active.add(root);
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(
        () => {
          timedOut = true;
          controller.abort();
        },
        Math.min(options.timeoutMs ?? TWO_HOURS, TWO_HOURS),
      );
      timer.unref();
      const abort = () => controller.abort();
      signal?.addEventListener("abort", abort, { once: true });
      options.lifetime?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted || options.lifetime?.aborted) controller.abort();
      const resultDir = join(root, `${Date.now()}-${randomUUID().slice(0, 8)}`);
      const logPath = join(resultDir, "harbor.log");
      let secrets: string[] = [];
      let cleanupDocker: (() => Promise<void>) | undefined;
      const clean = (error: unknown) =>
        secrets.reduce(
          (message, secret) => message.replaceAll(secret, "[已隐藏]"),
          error instanceof Error ? error.message : String(error),
        );
      // perf-allow: 仅在 Harbor 整次或单题任务结束后脱敏结果，次数随评估题数增长，不在会话高频路径。
      const scrub = <T>(value: T): T =>
        JSON.parse(
          JSON.stringify(value, (_key, item: unknown) => (typeof item === "string" ? clean(item) : item)),
        ) as T;
      let replayRuntime: ReplayRuntime | undefined;
      let replaySkipReason = "未回放：评估运行环境未准备完成";
      const finish = async (outcome: EvaluationOutcome): Promise<EvaluationOutcome> => {
        let completed = outcome;
        if (request.replay?.length) {
          let replay;
          try {
            replay = replayRuntime && !controller.signal.aborted
              ? await runReplay({ options, request, resultDir, runtime: replayRuntime, signal: controller.signal, clean })
              : skippedReplay(request, controller.signal.aborted ? "未回放：评估已取消或超时" : replaySkipReason);
          } catch (error) { replay = { ...skippedReplay(request, clean(error)), status: "error" as const }; }
          if (signal?.aborted || options.lifetime?.aborted) throw abortError();
          completed = scrub({ ...outcome, replay });
        }
        await writeJson(join(resultDir, "report.json"), completed);
        return completed;
      };
      try {
        await mkdir(resultDir, { recursive: true });
        await writeFile(logPath, "", { mode: 0o600 });
        await rm(join(root, "candidate.json"), { force: true });
        if (request.hostPlugins.length)
          return await finish({ status: "unsupported", message: `命令行容器评估不到 Host 插件：${request.hostPlugins.join("、")}` });
        const settings = (await settingsForEvaluation()).evaluation;
        if (providers.installing())
          return await finish({ status: "not-evaluated", reason: "environment", message: "Harbor 正在安装，装完后再试" });
        const credentials = settings.place === "local" ? {} : await options.credentials?.()?.read().catch(() => ({})) ?? {};
        if (settings.place !== "local") replaySkipReason = "未回放：评估设在云端，工作区只允许在本机 Docker 回放";
        const environment = await checkEnvironment(settings.place, env, await providers.harbor.status(), controller.signal, options.resources, credentials);
        if (!environment.checks.find(check => check.id === "docker")?.ok && settings.place === "local") replaySkipReason = "未回放：没有可用的 Docker";
        if (controller.signal.aborted) throw abortError();
        if (!environment.available)
          return await finish({
            status: "not-evaluated",
            reason: "environment",
            message: environment.checks
              .filter((check) => check.required && !check.ok)
              .map((check) => check.detail)
              .join("；"),
          });
        const harbor = (await providers.harbor.paths())?.harbor;
        if (!harbor) return await finish({ status: "not-evaluated", reason: "environment", message: "没有安装 Harbor" });
        const model = await abortable(evaluationModel(options, request.agentId), controller.signal);
        if (!model?.apiKey || !model.model || !model.baseUrl)
          return await finish({ status: "not-evaluated", reason: "no-model", message: "没有可用的评估模型连接" });
        const connection = evaluationEnvironment(env, { current: model, candidate: model }, settings.place, credentials);
        secrets = connection.secrets;
        const docker = await prepareDockerEvaluation({
          place: settings.place,
          env: connection.env,
          resultDir,
          containerProxy: connection.containerProxy,
          signal: controller.signal,
        });
        cleanupDocker = docker.cleanup;
        const resources = options.resources ?? (await evaluationResources());
        await access(resources.adapter);
        const archives = await evaluationArchives(resources);
        if (settings.place === "local") replayRuntime = {
          harbor, env: docker.env, environment: docker.environment, resources, archives, defaultModel: model,
          addSecrets: values => { secrets = [...new Set([...secrets, ...values])]; },
        };
        const sources = await evaluationSources(options.dataRoot, settings.datasets, request.agentId);
        if (!sources.length) throw new Error("没有可评估的数据集或自建题");
        const datasets = sources.map((source) => (source.kind === "registry" ? source.name : resolve(source.path)));
        const identity = {
          version: request.current.key,
          datasets,
          model: {
            model: model.model,
            provider: model.provider,
            api: model.api,
            baseUrl: model.baseUrl,
            ...(model.authScheme ? { authScheme: model.authScheme } : {}),
          },
          trials: settings.trialsPerTask,
        };
        const currentFile = baselineFile(options.dataRoot, identity);
        let baseline = await readBaseline(currentFile);
        for (let attempt = 0; attempt < 2; attempt++) {
          if (controller.signal.aborted) throw abortError();
          const jobName = `attempt-${attempt + 1}`;
          const versions = baseline ? (["candidate"] as const) : (["current", "candidate"] as const);
          const config = {
            job_name: jobName,
            jobs_dir: resultDir,
            n_attempts: settings.trialsPerTask,
            n_concurrent_trials: 4,
            retry: { max_retries: 0 },
            environment: docker.environment,
            verifier: {
              env: connection.containerProxy
                ? { http_proxy: "${ACTSPACE_CONTAINER_PROXY_URL}", https_proxy: "${ACTSPACE_CONTAINER_PROXY_URL}" }
                : {},
            },
            agents: versions.map((variant) => ({
              import_path: "actspace_agent:ActSpaceAgent",
              model_name: model.model,
              kwargs: {
                variant,
                archives,
                artifact_root: resolve(request[variant].artifactRoot),
                selection_file: resolve(request[variant].selectionFile),
              },
            })),
            datasets: sources.map((source) => {
              if (source.kind === "directory") return { path: resolve(source.path) };
              const separator = source.name.lastIndexOf("@");
              return separator > 0
                ? { name: source.name.slice(0, separator), version: source.name.slice(separator + 1) }
                : { name: source.name };
            }),
          };
          const configPath = join(resultDir, `${jobName}.json`);
          await writeJson(configPath, config);
          try {
            const run = await runHarbor(harbor, configPath, join(resultDir, jobName), {
              env: {
                ...docker.env,
                PYTHONPATH: [dirname(resources.adapter), env.PYTHONPATH].filter(Boolean).join(delimiter),
              },
              signal: controller.signal,
              logPath,
              secrets,
            });
            if (run.code !== 0) throw new Error(`Harbor 退出码 ${run.code}`);
            const results = scrub(await readResults(join(resultDir, jobName), versions, settings.trialsPerTask));
            const retries = environmentRetries(results);
            for (const [index, retry] of retries.entries()) {
              if (!retry.trial.taskConfig) throw new Error(`环境异常题 ${retry.task.task} 缺少重试配置`);
              const retryName = `${jobName}-task-${index + 1}`;
              const retryPath = join(resultDir, `${retryName}.json`);
              const { datasets: _datasets, ...baseConfig } = config;
              // Harbor 0.20.0 的独立 tasks 不为原 source 建指标表；改用 adhoc，题目身份仍按仓库和路径核对。
              await writeJson(retryPath, {
                ...baseConfig,
                job_name: retryName,
                n_attempts: 1,
                agents: config.agents.filter((agent) => agent.kwargs.variant === retry.side),
                tasks: [{ ...retry.trial.taskConfig, source: null }],
              });
              const retried = await runHarbor(harbor, retryPath, join(resultDir, retryName), {
                env: {
                  ...docker.env,
                  PYTHONPATH: [dirname(resources.adapter), env.PYTHONPATH].filter(Boolean).join(delimiter),
                },
                signal: controller.signal,
                logPath,
                secrets,
              });
              if (retried.code !== 0) throw new Error(`Harbor 单题重试退出码 ${retried.code}`);
              const replacement = scrub(await readResults(join(resultDir, retryName), [retry.side], 1));
              replaceRetry(results, retry, replacement[retry.side]!);
            }
            await writeJson(join(resultDir, `${jobName}-trials.json`), results);
            const current = baseline?.results ?? results.current!;
            const candidate = results.candidate!;
            const outcome = compareResults(current, candidate, {
              schemaVersion: 1,
              generatedAt: new Date().toISOString(),
              datasets,
              model: model.model,
              place: settings.place,
              trialsPerTask: settings.trialsPerTask,
              currentFromBaseline: !!baseline,
              resultDir,
            });
            await writeJson(currentFile, { schemaVersion: 2, ...identity, results: current } satisfies Baseline);
            await writeJson(join(root, "candidate.json"), {
              schemaVersion: 2,
              ...identity,
              version: request.candidate.key,
              results: candidate,
            } satisfies Baseline);
            return await finish(outcome);
          } catch (error) {
            if (controller.signal.aborted) throw error;
            await writeJson(join(resultDir, `${jobName}-error.json`), { message: clean(error), ...(error instanceof ComparisonUnavailableError && error.details !== undefined ? { details: error.details } : {}) });
            if (error instanceof ComparisonUnavailableError || error instanceof IncompatibleHarnessError) throw error;
            if (error instanceof BaselineMismatchError) baseline = undefined;
            if (attempt === 1) throw error;
          }
        }
        throw new Error("评估没有返回结果");
      } catch (error) {
        if (signal?.aborted || options.lifetime?.aborted) throw abortError();
        if (!timedOut && error instanceof IncompatibleHarnessError) {
          replayRuntime = undefined;
          replaySkipReason = clean(error);
          return await finish({ status: "not-evaluated", reason: "environment", message: replaySkipReason, logPath });
        }
        const outcome: EvaluationOutcome = {
          status: "not-evaluated",
          reason: timedOut ? "timeout" : "error",
          message: timedOut ? "评估超时（整次最长 2 小时）" : clean(error),
          logPath,
        };
        return await finish(outcome);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        options.lifetime?.removeEventListener("abort", abort);
        try {
          await cleanupDocker?.();
          if (secrets.length) await redactEvaluationArtifacts(resultDir, secrets);
        } finally { active.delete(root); }
      }
    },
  };
}
