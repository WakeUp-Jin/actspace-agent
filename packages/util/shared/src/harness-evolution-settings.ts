import type { EvaluationPlace } from "./harness-evaluation";

/**
 * 自进化的设置：`<dataRoot>/harness/evolution/settings.json`（V2-03 §3.7、§6）。
 * 类型、默认值、校验和合并都在这里，不碰文件：`shared` 没有 Node 依赖。读写文件的函数在 `@actspace/harness-repo`
 * （`readEvolutionSettings`、`writeEvolutionSettings`），评估插件和调度插件都用它们。
 */

/** 数据集来源（V2-02 §6）：登记表里的名字，或本机放 Harbor 格式题目的目录。 */
export type EvolutionDatasetSource =
  | { readonly kind: "registry"; readonly name: string }
  | { readonly kind: "directory"; readonly path: string };

export type HarnessEvolutionSettings = {
  readonly schemaVersion: 1;
  readonly schedule: {
    readonly enabled: boolean;
    /** 本机时间，`HH:mm`。 */
    readonly time: string;
  };
  readonly evaluation: {
    readonly place: EvaluationPlace;
    /** 每道题跑几次，1–10。 */
    readonly trialsPerTask: number;
    /**
     * 数据集列表。`<dataRoot>/harness/evolution/tasks/`（自建题目录，默认是空的）永远隐含在内：评估插件发现它里面有题就带上，
     * 页面上把它显示成「自建题（空）」之类的一行，它不存在这个列表里，用户也不能从列表里删掉它。
     */
    readonly datasets: readonly EvolutionDatasetSource[];
    /** 用户确认过「模型的 key 会进入云端容器」（V2-02 §8.3）。第一次切到云端前必须先确认。 */
    readonly cloudConfirmed: boolean;
  };
};

/** `setSettings` 的入参：只写要改的字段。 */
export type HarnessEvolutionSettingsPatch = {
  readonly schedule?: Partial<HarnessEvolutionSettings["schedule"]>;
  readonly evaluation?: Partial<HarnessEvolutionSettings["evaluation"]>;
};

export const DEFAULT_EVOLUTION_DATASET = "terminal-bench-sample@2.0";
export const EVOLUTION_TRIALS_RANGE = Object.freeze({ min: 1, max: 10 });

export const DEFAULT_HARNESS_EVOLUTION_SETTINGS: HarnessEvolutionSettings = Object.freeze({
  schemaVersion: 1,
  schedule: Object.freeze({ enabled: true, time: "03:00" }),
  evaluation: Object.freeze({
    place: "local",
    trialsPerTask: 2,
    datasets: Object.freeze([Object.freeze({ kind: "registry", name: DEFAULT_EVOLUTION_DATASET } as const)]),
    cloudConfirmed: false,
  }),
});

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** `settings.json` 的内容转成设置：读不到、格式不对、字段缺失或不合法的地方一律用默认值。 */
export function normalizeEvolutionSettings(raw: unknown): HarnessEvolutionSettings {
  const defaults = DEFAULT_HARNESS_EVOLUTION_SETTINGS;
  if (!isRecord(raw)) return defaults;
  const schedule = isRecord(raw.schedule) ? raw.schedule : {};
  const evaluation = isRecord(raw.evaluation) ? raw.evaluation : {};
  const datasets = Array.isArray(evaluation.datasets) ? evaluation.datasets.filter(isDatasetSource) : undefined;
  return {
    schemaVersion: 1,
    schedule: {
      enabled: typeof schedule.enabled === "boolean" ? schedule.enabled : defaults.schedule.enabled,
      time: typeof schedule.time === "string" && TIME_PATTERN.test(schedule.time) ? schedule.time : defaults.schedule.time,
    },
    evaluation: {
      place: evaluation.place === "local" || evaluation.place === "cloud" ? evaluation.place : defaults.evaluation.place,
      trialsPerTask: isTrials(evaluation.trialsPerTask) ? evaluation.trialsPerTask : defaults.evaluation.trialsPerTask,
      datasets: datasets ?? defaults.evaluation.datasets,
      cloudConfirmed: typeof evaluation.cloudConfirmed === "boolean" ? evaluation.cloudConfirmed : defaults.evaluation.cloudConfirmed,
    },
  };
}

/** 返回 `patch` 为什么不能用在 `current` 上，可以就返回 `undefined`。 */
export function evolutionSettingsPatchProblem(current: HarnessEvolutionSettings, patch: unknown): string | undefined {
  if (!isRecord(patch)) return "settings patch must be an object";
  for (const key of Object.keys(patch)) if (key !== "schedule" && key !== "evaluation") return `unknown settings field ${key}`;
  if (patch.schedule !== undefined) {
    if (!isRecord(patch.schedule)) return "schedule must be an object";
    for (const key of Object.keys(patch.schedule)) if (key !== "enabled" && key !== "time") return `unknown schedule field ${key}`;
    if (patch.schedule.enabled !== undefined && typeof patch.schedule.enabled !== "boolean") return "schedule.enabled must be a boolean";
    if (patch.schedule.time !== undefined && (typeof patch.schedule.time !== "string" || !TIME_PATTERN.test(patch.schedule.time))) return "schedule.time must be HH:mm";
  }
  if (patch.evaluation !== undefined) {
    const evaluation = patch.evaluation;
    if (!isRecord(evaluation)) return "evaluation must be an object";
    for (const key of Object.keys(evaluation)) if (!["place", "trialsPerTask", "datasets", "cloudConfirmed"].includes(key)) return `unknown evaluation field ${key}`;
    if (evaluation.place !== undefined && evaluation.place !== "local" && evaluation.place !== "cloud") return "evaluation.place must be local or cloud";
    if (evaluation.trialsPerTask !== undefined && !isTrials(evaluation.trialsPerTask)) return `evaluation.trialsPerTask must be an integer from ${EVOLUTION_TRIALS_RANGE.min} to ${EVOLUTION_TRIALS_RANGE.max}`;
    if (evaluation.cloudConfirmed !== undefined && typeof evaluation.cloudConfirmed !== "boolean") return "evaluation.cloudConfirmed must be a boolean";
    if (evaluation.datasets !== undefined && (!Array.isArray(evaluation.datasets) || !evaluation.datasets.every(isDatasetSource))) return "evaluation.datasets must be a list of registry names or directories";
    const confirmed = evaluation.cloudConfirmed ?? current.evaluation.cloudConfirmed;
    if (evaluation.place === "cloud" && !confirmed) return "switching evaluation to the cloud needs the cloud notice confirmed first (evaluation.cloudConfirmed)";
  }
  return undefined;
}

/** 合并：`patch` 里有的字段覆盖 `current`。不合法的 patch 抛 `Error`（消息来自 `evolutionSettingsPatchProblem`）。 */
export function applyEvolutionSettingsPatch(current: HarnessEvolutionSettings, patch: HarnessEvolutionSettingsPatch): HarnessEvolutionSettings {
  const problem = evolutionSettingsPatchProblem(current, patch);
  if (problem) throw new Error(problem);
  return {
    schemaVersion: 1,
    schedule: { ...current.schedule, ...definedFields(patch.schedule) },
    evaluation: { ...current.evaluation, ...definedFields(patch.evaluation) },
  };
}

function definedFields<T extends object>(value: T | undefined): Partial<T> {
  if (!value) return {};
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as Partial<T>;
}

function isTrials(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= EVOLUTION_TRIALS_RANGE.min && value <= EVOLUTION_TRIALS_RANGE.max;
}

function isDatasetSource(value: unknown): value is EvolutionDatasetSource {
  if (!isRecord(value)) return false;
  if (value.kind === "registry") return typeof value.name === "string" && value.name.length > 0;
  if (value.kind === "directory") return typeof value.path === "string" && value.path.length > 0;
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
