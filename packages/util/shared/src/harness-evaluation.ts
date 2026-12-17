/**
 * 评估的共享契约：评估结果（存进审阅内容）、`harness.evaluation` 服务的接口，以及评估取模型连接用的 Host 接口。
 * 设计见 docs/design-docs/自进化的方案设计/V2-02-评估-用Harbor对比两个版本.md；页面怎么显示见 V2-03 §3.4。
 *
 * 只有类型、常量和校验，没有 Node 依赖：`shared` 同时跑在浏览器和 Node 里。服务键（`serviceKey`）由用到它的包自己建，
 * 这里只给 id。
 */

export const HARNESS_EVALUATION_SERVICE_ID = "harness.evaluation" as const;
/** 评估通过 Host 取得 Agent 的模型连接，未指定模型时用默认连接。 */
export const MODEL_CONNECTION_HOST_PORT_ID = "actspace.host.model-connection" as const;
export const EVALUATION_CREDENTIALS_HOST_PORT_ID = "actspace.host.evaluation-credentials" as const;

/** 取消信号。`shared` 的 `lib` 里没有 DOM 和 Node 类型，所以这里写结构；真正的 `AbortSignal` 可以直接传。 */
export interface EvaluationAbortSignal {
  readonly aborted: boolean;
  addEventListener(type: "abort", listener: () => void, options?: { readonly once?: boolean }): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

/** 评估在哪跑：本机 Docker，或一家云端沙箱。 */
export type EvaluationPlace = "local" | "modal" | "daytona";
export type EvaluationCloudProvider = Exclude<EvaluationPlace, "local">;
export const EVALUATION_CLOUD_PROVIDERS = ["modal", "daytona"] as const satisfies readonly EvaluationCloudProvider[];

/** 一个版本在一次评估里的总成绩。得分是判分脚本给的数（0–1），一道题跑多次取平均。 */
export type EvaluationVersionScore = {
  /** 所有题、所有次数的平均得分。 */
  readonly meanScore: number;
  /** 满分的次数；页面上的「12 / 20」和「多做对 N 次」用它。 */
  readonly correctTrials: number;
  readonly totalTrials: number;
  /** 只展示，不参与判定。 */
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly durationMs?: number;
};

export type EvaluationTrialException = { readonly trial: number; readonly kind: "agent" | "environment"; readonly type: string; readonly message: string };
export type EvaluationTaskVersionScore = { readonly meanScore: number; readonly correctTrials: number; readonly exceptions?: readonly EvaluationTrialException[] };

/** 「每道题」里的一行：两个版本各做对几次。 */
export type EvaluationTaskScore = {
  readonly task: string;
  readonly trials: number;
  readonly current: EvaluationTaskVersionScore;
  readonly candidate: EvaluationTaskVersionScore;
};

/** 评估报告（V2-02 §7）。 */
export type EvaluationReport = {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  /** 数据集来源的名字或目录。 */
  readonly datasets: readonly string[];
  readonly model: string;
  /** `"cloud"` 只出现在旧报告里（当时云端只有 Modal）。 */
  readonly place: EvaluationPlace | "cloud";
  readonly trialsPerTask: number;
  readonly taskCount: number;
  /** 一道题的分量，`1 / taskCount`；变差的阈值。 */
  readonly taskWeight: number;
  readonly current: EvaluationVersionScore;
  readonly candidate: EvaluationVersionScore;
  /** `candidate.meanScore - current.meanScore`。 */
  readonly delta: number;
  readonly tasks: readonly EvaluationTaskScore[];
  /** 两边重试后仍有环境异常而剔除的题，不参与 N 和平均分。 */
  readonly excludedTasks?: readonly { readonly task: string; readonly current: readonly EvaluationTrialException[]; readonly candidate: readonly EvaluationTrialException[] }[];
  /** 当前版本的成绩来自基线（这次只跑了候选）。 */
  readonly currentFromBaseline: boolean;
  /** Harbor 的结果目录，与两个版本的选择文件放在同一修改目录下。 */
  readonly resultDir: string;
};

/** 没评估的原因：环境缺东西、评估本身出错（重试一次后仍错）、超时、没有可用的模型。 */
export type EvaluationNotRunReason = "environment" | "error" | "timeout" | "no-model";

export type EvaluationReplayVerdict = "improved" | "worse" | "same" | "unknown";
export type EvaluationReplaySession = {
  readonly sessionId: string;
  readonly title?: string;
  readonly status: "ran" | "skipped" | "error";
  readonly verdict?: EvaluationReplayVerdict;
  /** Judgement, or the reason this session was skipped/failed. */
  readonly reason: string;
  readonly model?: string;
  readonly originalModel?: string;
  readonly modelFallback?: boolean;
  /** Replay uses today's workspace, not a snapshot from the original conversation. */
  readonly workspaceNote?: string;
  readonly tracePaths?: { readonly current: string; readonly candidate: string };
  readonly trialDirs?: { readonly current: string; readonly candidate: string };
  /** Records the anonymous comparison order for review. */
  readonly judgeOrder?: readonly ["current", "candidate"] | readonly ["candidate", "current"];
};

export type EvaluationReplay = {
  readonly status: "ran" | "skipped" | "error";
  readonly reason?: string;
  readonly sessions: readonly EvaluationReplaySession[];
};

/**
 * 评估的四种结果（V2-02 §7、§8）：
 * - `passed`：通过，带报告；
 * - `worse`：变差，带报告；这种修改退回 Harness 工程师，不进待审核，所以审阅内容里不会存它；
 * - `not-evaluated`（未评估）：带原因和日志位置，修改照常进待审核；
 * - `unsupported`（评估不到）：改动里有 Host 插件，容器里跑的是命令行，评估不到；修改照常进待审核。
 */
export type EvaluationOutcome = (
  | { readonly status: "passed"; readonly report: EvaluationReport }
  | { readonly status: "worse"; readonly report: EvaluationReport }
  | { readonly status: "not-evaluated"; readonly reason: EvaluationNotRunReason; readonly message: string; readonly logPath?: string }
  | { readonly status: "unsupported"; readonly message: string }
) & { readonly replay?: EvaluationReplay };

/** 评估要比的一个版本：基线键，加命令行 `--harness` 吃的选择文件（`SelectionDescription` 的 JSON）和它指向的产物目录。 */
export type HarnessEvaluationVersion = {
  /** Harness 版本键，基线按「版本、数据集、模型」保存；格式同 `HarnessRevisionKey`（`<harnessId>@<revision>`）。 */
  readonly key: string;
  readonly selectionFile: string;
  /** 选择文件里的产物都在这个目录下（`<dataRoot>/harness/artifacts`），只读。 */
  readonly artifactRoot: string;
};

export type HarnessEvaluationRequest = {
  /** 选择自建题、模型和结果目录。底座不传，只跑公开题。 */
  readonly agentId?: string;
  /** 修改的名字。 */
  readonly editName: string;
  readonly current: HarnessEvaluationVersion;
  readonly candidate: HarnessEvaluationVersion;
  /** 这次修改动到的 Host 插件（`SubmitResult.hostPlugins`）。不为空就直接返回 `unsupported`，不启动 Harbor。 */
  readonly hostPlugins: readonly string[];
  /** Passive edits only, at most three session ids. */
  readonly replay?: readonly string[];
  /** Problem the anonymous replay comparison should assess. */
  readonly reason?: string;
};

export type EvaluationEnvironmentCheckId = "docker" | "harbor" | "credentials";

export type EvaluationEnvironmentCheck = {
  readonly id: EvaluationEnvironmentCheckId;
  readonly ok: boolean;
  /** Docker 只在本机必需，登录信息只在云端必需。 */
  readonly required: boolean;
  /** 有就写版本，没有就写缺什么。 */
  readonly detail?: string;
};

export type EvaluationEnvironment = {
  /** 所有必需项都满足。 */
  readonly available: boolean;
  readonly checks: readonly EvaluationEnvironmentCheck[];
};

/** Host 一侧保存评估登录信息的接口，评估插件用它读写。 */
export type EvaluationCredentials = {
  readonly modal?: { readonly tokenId: string; readonly tokenSecret: string };
  readonly daytona?: { readonly apiKey: string; readonly apiUrl?: string };
};

export interface EvaluationCredentialsPort {
  read(): Promise<EvaluationCredentials>;
  /** 只写入参里给出的那一家，另一家不动。`daytona.apiUrl` 是 `undefined` 时删掉已存的地址。 */
  save(credentials: EvaluationCredentials): Promise<void>;
  clear(provider: EvaluationCloudProvider): Promise<void>;
}

export type EvaluationEnvironmentItem = { readonly ok: boolean; readonly detail?: string };

/** 应用自己装的 Harbor 的状态：没装、要更新（清单变了）、正在装、装失败，或这台机器上没有随应用的 uv。 */
export type EvaluationHarborState = "installed" | "missing" | "outdated" | "installing" | "failed" | "unavailable";

export type EvaluationHarborStatus = {
  readonly state: EvaluationHarborState;
  /** `installed` 时的 Harbor 版本。 */
  readonly version?: string;
  /** `failed` 时的原因：安装输出最后一行非空内容，已去掉密钥，最长 300 字符。 */
  readonly error?: string;
};

export type EvaluationProviderStatus = {
  readonly connected: boolean;
  /** 已保存的 Key 的遮盖写法，只用于显示。Modal 取 Token ID，Daytona 取 API Key。 */
  readonly label?: string;
  /** 只有 Daytona，且用户改过时才有。 */
  readonly apiUrl?: string;
};

export type EvaluationEnvironmentStatus = {
  /** 应用自己装的 Harbor，三种环境都要。 */
  readonly harbor: EvaluationHarborStatus;
  /** 本机 Docker。 */
  readonly local: EvaluationEnvironmentItem;
  readonly modal: EvaluationProviderStatus;
  readonly daytona: EvaluationProviderStatus;
};

/** 安装 Harbor 的入参。代理地址只在这次安装里用，不保存。 */
export type EvaluationHarborInstallInput = { readonly proxyUrl?: string };

export type EvaluationHarborInstallResult =
  | { readonly ok: true; readonly status: EvaluationEnvironmentStatus }
  | { readonly ok: false; readonly reason: "invalid" | "busy" | "unavailable"; /** 直接显示给用户的一句话。 */ readonly message: string };

export type EvaluationProviderConnectInput =
  | { readonly provider: "modal"; readonly tokenId?: string; readonly tokenSecret?: string }
  | { readonly provider: "daytona"; readonly apiKey?: string; readonly apiUrl?: string };

export type EvaluationProviderFailure = "invalid" | "busy" | "harbor" | "rejected" | "network" | "unavailable";

export type EvaluationProviderResult =
  | { readonly ok: true; readonly status: EvaluationEnvironmentStatus; /** 这一家之前没连过，这次连上了。 */ readonly newlyConnected?: boolean }
  | { readonly ok: false; readonly reason: EvaluationProviderFailure; /** 直接显示给用户的一句话。 */ readonly message: string };

/** 遮盖已保存的 Key 用于显示：长度不少于 12 时前 4 位 + `…` + 后 4 位，更短时 `…` + 后 2 位。 */
export function maskCredential(value: string): string {
  if (value.length >= 12) return `${value.slice(0, 4)}…${value.slice(-4)}`;
  return `…${value.slice(-2)}`;
}

const PROVIDER_VALUE_MAX = 4096;
const CONNECT_FIELDS: Readonly<Record<EvaluationCloudProvider, readonly string[]>> = {
  modal: ["provider", "tokenId", "tokenSecret"],
  daytona: ["provider", "apiKey", "apiUrl"],
};

/**
 * 连接入参的形状检查，合法返回 `undefined`。它不知道有没有已保存的值，所以「都留空」在这里算合法。
 * 留空表示沿用已保存的值；Daytona 的 `apiUrl` 空字符串表示恢复默认地址。
 */
export function evaluationProviderConnectProblem(input: unknown): string | undefined {
  if (!isRecord(input)) return "input must be an object";
  const provider = input.provider;
  if (provider !== "modal" && provider !== "daytona") return "provider must be modal or daytona";
  const allowed = CONNECT_FIELDS[provider];
  for (const key of Object.keys(input)) if (!allowed.includes(key)) return `unknown field: ${key}`;
  for (const key of allowed) {
    if (key === "provider") continue;
    const value = input[key];
    if (value === undefined) continue;
    if (typeof value !== "string") return `${key} must be a string`;
    if (value.length > PROVIDER_VALUE_MAX) return `${key} is too long`;
  }
  if (provider === "modal") {
    const filled = (key: string) => typeof input[key] === "string" && (input[key] as string).trim().length > 0;
    if (filled("tokenId") !== filled("tokenSecret")) return "tokenId and tokenSecret must be given together";
  } else if (typeof input.apiUrl === "string") {
    const url = input.apiUrl.trim();
    if (url.length > 0 && !/^https?:\/\//i.test(url)) return "apiUrl must start with http:// or https://";
  }
  return undefined;
}

/** `{ provider }` 的形状检查：只有 `provider` 一个字段，值是 `modal` 或 `daytona`。 */
export function evaluationProviderProblem(input: unknown): string | undefined {
  if (!isRecord(input)) return "input must be an object";
  for (const key of Object.keys(input)) if (key !== "provider") return `unknown field: ${key}`;
  return input.provider === "modal" || input.provider === "daytona" ? undefined : "provider must be modal or daytona";
}

/** 安装入参的形状检查，合法返回 `undefined`。只允许 `proxyUrl` 一个键；去掉首尾空白后为空算没填。 */
export function evaluationHarborInstallProblem(input: unknown): string | undefined {
  if (!isRecord(input)) return "input must be an object";
  for (const key of Object.keys(input)) if (key !== "proxyUrl") return `unknown field: ${key}`;
  const value = input.proxyUrl;
  if (value === undefined) return undefined;
  if (typeof value !== "string") return "proxyUrl must be a string";
  if (value.length > PROVIDER_VALUE_MAX) return "proxyUrl is too long";
  const url = value.trim();
  if (url.length > 0 && !/^https?:\/\//i.test(url)) return "proxyUrl must start with http:// or https://";
  return undefined;
}

/**
 * `harness.evaluation`：评估插件（`@actspace/harness-evaluation`）提供的 Host 服务。
 * 调用方是修改流程（`PluginEdits`，P2）和 `harness.evolution`（环境检查，P5）。
 */
export interface HarnessEvaluationService {
  /**
   * 当前版本和候选版本跑同一批题，对比、判定。当前版本已有基线时只跑候选。
   * 评估本身出错（Harbor、Docker、容器）时自动重试一次，还错就返回 `not-evaluated`；整次最长 2 小时。
   * `signal` 被取消时 reject，抛 `AbortError`，不当成一种结果。
   */
  evaluate(request: HarnessEvaluationRequest, signal?: EvaluationAbortSignal): Promise<EvaluationOutcome>;
  checkEnvironment(): Promise<EvaluationEnvironmentStatus>;
  /** 开始安装应用自己的 Harbor（含 Modal、Daytona 组件），立刻返回，不等装完；进度看 `checkEnvironment` 里的 `harbor`。 */
  installHarbor(input: EvaluationHarborInstallInput): Promise<EvaluationHarborInstallResult>;
  /** 验证并保存这一家的登录信息；留空的值沿用已保存的。 */
  connectProvider(input: EvaluationProviderConnectInput): Promise<EvaluationProviderResult>;
  /** 清掉这一家保存的内容。 */
  disconnectProvider(provider: EvaluationCloudProvider): Promise<EvaluationProviderResult>;
  /**
   * 候选批准生效后，按 version 中的 Harness id 定位修改目录，把候选结果存为该版本的基线。
   * 没有对应的评估结果时什么也不做。
   */
  adoptBaseline(input: { readonly editName: string; readonly version: string }): Promise<void>;
}

/** 模型连接，评估把它转成容器里的环境变量：`LLM_PROVIDER`、`LLM_API`、`<PROVIDER>_BASE_URL`、`<PROVIDER>_API_KEY`、`LLM_PROXY_URL`。 */
export type ResolvedModelConnection = {
  /** 传给命令行 `--model` 的模型 id。 */
  readonly model: string;
  readonly provider: string;
  readonly api: "openai-completions" | "openai-responses" | "anthropic-messages";
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly proxyUrl?: string;
  /** Anthropic 自定义连接的鉴权方式，与桌面连接配置一致。 */
  readonly authScheme?: "x-api-key" | "bearer";
};

/** 没有默认模型或缺 key 时返回 `undefined`，评估据此返回 `not-evaluated`（原因 `no-model`）。 */
export interface ModelConnectionPort {
  resolveDefaultModel(): Promise<ResolvedModelConnection | undefined>;
  /** 按名册里的模型键或回放记录里的 API 模型名查找。 */
  resolveModel?(model: string, connectionId?: string): Promise<ResolvedModelConnection | undefined>;
}

const ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T/;

/** 返回 `value` 为什么不是合法的 `EvaluationOutcome`，合法就返回 `undefined`。 */
export function evaluationOutcomeProblem(value: unknown): string | undefined {
  if (!isRecord(value)) return "evaluation must be an object";
  if (value.replay !== undefined) { const problem = evaluationReplayProblem(value.replay); if (problem) return problem; }
  switch (value.status) {
    case "passed":
    case "worse":
      return evaluationReportProblem(value.report);
    case "not-evaluated":
      if (value.reason !== "environment" && value.reason !== "error" && value.reason !== "timeout" && value.reason !== "no-model") return "evaluation.reason is invalid";
      if (typeof value.message !== "string" || value.message.length === 0) return "evaluation.message must be a non-empty string";
      if (value.logPath !== undefined && typeof value.logPath !== "string") return "evaluation.logPath must be a string";
      return undefined;
    case "unsupported":
      return typeof value.message === "string" && value.message.length > 0 ? undefined : "evaluation.message must be a non-empty string";
    default:
      return "evaluation.status must be passed, worse, not-evaluated or unsupported";
  }
}

/** Shared by report and review decoding. Replay evidence never changes the Harbor outcome. */
export function evaluationReplayProblem(value: unknown): string | undefined {
  if (!isRecord(value)) return "replay must be an object";
  if (typeof value.status !== "string" || !["ran", "skipped", "error"].includes(value.status)) return "replay.status is invalid";
  if (value.reason !== undefined && typeof value.reason !== "string") return "replay.reason must be a string";
  if (!Array.isArray(value.sessions) || value.sessions.length > 3) return "replay.sessions must contain at most 3 sessions";
  for (const [index, session] of value.sessions.entries()) {
    const path = `replay.sessions[${index}]`;
    if (!isRecord(session)) return `${path} must be an object`;
    for (const key of ["sessionId", "reason"] as const) if (typeof session[key] !== "string" || session[key].length === 0) return `${path}.${key} must be a non-empty string`;
    if (typeof session.status !== "string" || !["ran", "skipped", "error"].includes(session.status)) return `${path}.status is invalid`;
    if ((session.status === "ran" || session.verdict !== undefined) && (typeof session.verdict !== "string" || !["improved", "worse", "same", "unknown"].includes(session.verdict))) return `${path}.verdict is invalid`;
    for (const key of ["title", "model", "originalModel", "workspaceNote"] as const) if (session[key] !== undefined && typeof session[key] !== "string") return `${path}.${key} must be a string`;
    if (session.modelFallback !== undefined && typeof session.modelFallback !== "boolean") return `${path}.modelFallback must be a boolean`;
    for (const key of ["tracePaths", "trialDirs"] as const) {
      const paths = session[key];
      if (paths !== undefined && (!isRecord(paths) || typeof paths.current !== "string" || paths.current.length === 0 || typeof paths.candidate !== "string" || paths.candidate.length === 0)) return `${path}.${key} must contain current and candidate paths`;
    }
    if (session.status === "ran" && session.tracePaths === undefined) return `${path}.tracePaths is required for a completed replay`;
    if (session.judgeOrder !== undefined && (!Array.isArray(session.judgeOrder) || session.judgeOrder.length !== 2 || !((session.judgeOrder[0] === "current" && session.judgeOrder[1] === "candidate") || (session.judgeOrder[0] === "candidate" && session.judgeOrder[1] === "current")))) return `${path}.judgeOrder is invalid`;
  }
  return undefined;
}

/** Keeps model-written replay explanations bounded in approval payloads; trace paths remain intact. */
export function truncateEvaluationReplay(replay: EvaluationReplay): EvaluationReplay {
  const cut = (text: string) => text.length > 1000 ? `${text.slice(0, 999)}…` : text;
  return { ...replay, ...(replay.reason === undefined ? {} : { reason: cut(replay.reason) }), sessions: replay.sessions.slice(0, 3).map(session => ({
    ...session, reason: cut(session.reason), ...(session.title === undefined ? {} : { title: cut(session.title) }),
    ...(session.workspaceNote === undefined ? {} : { workspaceNote: cut(session.workspaceNote) }),
  })) };
}

function evaluationReportProblem(report: unknown): string | undefined {
  if (!isRecord(report)) return "evaluation.report must be an object";
  if (report.schemaVersion !== 1) return "evaluation.report.schemaVersion must be 1";
  if (typeof report.generatedAt !== "string" || !ISO_PATTERN.test(report.generatedAt)) return "evaluation.report.generatedAt must be an ISO timestamp";
  if (!Array.isArray(report.datasets) || report.datasets.some((item) => typeof item !== "string")) return "evaluation.report.datasets must be an array of strings";
  for (const field of ["model", "resultDir"] as const) if (typeof report[field] !== "string" || report[field].length === 0) return `evaluation.report.${field} must be a non-empty string`;
  if (report.place !== "local" && report.place !== "modal" && report.place !== "daytona" && report.place !== "cloud") return "evaluation.report.place must be local, modal, daytona or cloud";
  for (const field of ["trialsPerTask", "taskCount"] as const) if (!Number.isSafeInteger(report[field]) || (report[field] as number) < 1) return `evaluation.report.${field} must be a positive integer`;
  for (const field of ["taskWeight", "delta"] as const) if (typeof report[field] !== "number" || !Number.isFinite(report[field])) return `evaluation.report.${field} must be a number`;
  if (typeof report.currentFromBaseline !== "boolean") return "evaluation.report.currentFromBaseline must be a boolean";
  for (const side of ["current", "candidate"] as const) {
    const score = report[side];
    if (!isRecord(score)) return `evaluation.report.${side} must be an object`;
    if (typeof score.meanScore !== "number" || !Number.isFinite(score.meanScore)) return `evaluation.report.${side}.meanScore must be a number`;
    for (const field of ["correctTrials", "totalTrials"] as const) if (!Number.isSafeInteger(score[field]) || (score[field] as number) < 0) return `evaluation.report.${side}.${field} must be a non-negative integer`;
    for (const field of ["inputTokens", "outputTokens", "durationMs"] as const) if (score[field] !== undefined && (typeof score[field] !== "number" || !Number.isFinite(score[field]))) return `evaluation.report.${side}.${field} must be a number`;
  }
  if (!Array.isArray(report.tasks)) return "evaluation.report.tasks must be an array";
  for (const [index, task] of report.tasks.entries()) {
    if (!isRecord(task)) return `evaluation.report.tasks[${index}] must be an object`;
    if (typeof task.task !== "string" || task.task.length === 0) return `evaluation.report.tasks[${index}].task must be a non-empty string`;
    if (!Number.isSafeInteger(task.trials) || (task.trials as number) < 1) return `evaluation.report.tasks[${index}].trials must be a positive integer`;
    for (const side of ["current", "candidate"] as const) {
      const score = task[side];
      if (!isRecord(score) || typeof score.meanScore !== "number" || !Number.isFinite(score.meanScore) || !Number.isSafeInteger(score.correctTrials)) return `evaluation.report.tasks[${index}].${side} is invalid`;
    }
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
