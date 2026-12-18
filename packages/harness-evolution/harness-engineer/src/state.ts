import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { homePath, replaceFileWithRetry } from "@actspace/shared";

/** 一次运行是怎么被启动的：手动、定时到点、错过之后补跑。 */
export type EvolutionRunTrigger = "manual" | "scheduled" | "catch-up";
/** 一次运行的结果：`failed` 包括「应用退出」这种被切断的情况。 */
export type EvolutionRunOutcome = "completed" | "failed" | "stopped";

export type EvolutionRunRecord = {
  readonly runId: string;
  /** Harness 工程师这次运行的会话；会话建好之前没有。 */
  readonly sessionId?: string;
  readonly trigger: EvolutionRunTrigger;
  readonly startedAt: string;
  /** 没有 `endedAt` 就是还在运行；重启后读到这样的记录，说明应用在运行中退出了。 */
  readonly endedAt?: string;
  readonly outcome?: EvolutionRunOutcome;
  readonly error?: string;
};

/** `<dataRoot>/harness/evolution/state.json`（V2-03 §6）：上次运行、下次定时、是否有错过的定时等着补跑。 */
export type EvolutionState = {
  readonly schemaVersion: 1;
  readonly lastRun?: EvolutionRunRecord;
  /** 下次定时运行的时间，ISO；定时关闭时没有。 */
  readonly nextRunAt?: string;
  /** 到点时应用没开，等着在 Harness 空闲时补跑一次。 */
  readonly missedSchedule?: boolean;
  /**
   * 每个目标上一次处理的开始时间（V1-02 §8.3：只处理上次之后有新记录的 Agent）。键是 Agent id，`main` 是底座（普通会话）。
   * 没有这一项的旧状态，底座用 `lastRun.startedAt`。
   */
  readonly agents?: Readonly<Record<string, { readonly lastRunAt: string }>>;
};

export const EMPTY_EVOLUTION_STATE: EvolutionState = Object.freeze({ schemaVersion: 1 });

export function evolutionStateFile(dataRoot: string): string {
  return homePath(dataRoot, "harnessEvolutionState");
}

// A continuously refreshed state view can otherwise keep the destination open
// across every Windows rename attempt. Order I/O for this one state file only.
const pending = new Map<string, Promise<void>>();
function withStateFile<T>(file: string, action: () => Promise<T>): Promise<T> {
  if (process.platform !== "win32") return action();
  const result = (pending.get(file) ?? Promise.resolve()).then(action);
  const clear = () => { if (pending.get(file) === tail) pending.delete(file); };
  const tail = result.then(clear, clear);
  pending.set(file, tail);
  return result;
}

/** 读不到、不是 JSON 或字段不对时当作空状态，从不抛错。 */
export async function readEvolutionState(dataRoot: string): Promise<EvolutionState> {
  let raw: unknown;
  const file = evolutionStateFile(dataRoot);
  try { raw = JSON.parse(await withStateFile(file, () => readFile(file, "utf8"))); } catch { return EMPTY_EVOLUTION_STATE; }
  return normalizeEvolutionState(raw);
}

export function normalizeEvolutionState(raw: unknown): EvolutionState {
  if (!isRecord(raw)) return EMPTY_EVOLUTION_STATE;
  const lastRun = normalizeRun(raw.lastRun);
  const agents = normalizeAgents(raw.agents);
  return {
    schemaVersion: 1,
    ...(lastRun ? { lastRun } : {}),
    ...(isIso(raw.nextRunAt) ? { nextRunAt: raw.nextRunAt } : {}),
    ...(raw.missedSchedule === true ? { missedSchedule: true } : {}),
    ...(agents ? { agents } : {}),
  };
}

function normalizeAgents(raw: unknown): Record<string, { lastRunAt: string }> | undefined {
  if (!isRecord(raw)) return undefined;
  const entries = Object.entries(raw).flatMap(([id, value]) => isRecord(value) && isIso(value.lastRunAt) ? [[id, { lastRunAt: value.lastRunAt }] as const] : []);
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

function normalizeRun(raw: unknown): EvolutionRunRecord | undefined {
  if (!isRecord(raw) || typeof raw.runId !== "string" || raw.runId === "" || !isIso(raw.startedAt)) return undefined;
  const trigger = raw.trigger === "scheduled" || raw.trigger === "catch-up" ? raw.trigger : "manual";
  const outcome = raw.outcome === "completed" || raw.outcome === "failed" || raw.outcome === "stopped" ? raw.outcome : undefined;
  return {
    runId: raw.runId,
    trigger,
    startedAt: raw.startedAt,
    ...(typeof raw.sessionId === "string" && raw.sessionId !== "" ? { sessionId: raw.sessionId } : {}),
    ...(isIso(raw.endedAt) ? { endedAt: raw.endedAt } : {}),
    ...(outcome ? { outcome } : {}),
    ...(typeof raw.error === "string" && raw.error !== "" ? { error: raw.error } : {}),
  };
}

/** 原子写（临时文件加 rename）。 */
export async function writeEvolutionState(dataRoot: string, state: EvolutionState): Promise<void> {
  const file = evolutionStateFile(dataRoot);
  await withStateFile(file, async () => {
    await mkdir(dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    try {
      await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`);
      await replaceFileWithRetry(process.platform, delay, () => rename(temp, file));
    } catch (error) {
      await unlink(temp).catch(() => undefined);
      throw error;
    }
  });
}

/** 下一次本机时间 `HH:mm` 的整点，严格晚于 `nowMs`。 */
export function nextOccurrence(time: string, nowMs: number): number {
  const [hours, minutes] = time.split(":").map(Number) as [number, number];
  const next = new Date(nowMs);
  next.setHours(hours, minutes, 0, 0);
  if (next.getTime() <= nowMs) next.setDate(next.getDate() + 1);
  return next.getTime();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isIso(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}
