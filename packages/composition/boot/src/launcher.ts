import { rename } from "node:fs/promises";
import { approvedStatePath, ApprovedStateCorruptError, BASE_HARNESS_ID, readApprovedState, writeApprovedState, MAX_FALLBACK_RECORDS, type ApprovedState, type FallbackRecord, type LaunchLevel, type StartupSelection } from "./approved-state.js";

/**
 * The launcher: the one fixed part of startup (design V1-03 §4). It only reads and writes
 * `approved.json`; it does not depend on any plugin, so a broken custom plugin can never stop it
 * from choosing a lower level.
 */

/** Fallback order. */
export const LAUNCH_LEVELS: readonly LaunchLevel[] = ["pending", "approved", "last-good", "builtin"];

export type LaunchChoice = { level: LaunchLevel; selection?: StartupSelection };

export function nextLevel(level: LaunchLevel): LaunchLevel | undefined {
  return LAUNCH_LEVELS[LAUNCH_LEVELS.indexOf(level) + 1];
}

export function selectionAt(state: ApprovedState, level: LaunchLevel): StartupSelection | undefined {
  if (level === "pending") return state.pending;
  if (level === "approved") return state.approved;
  if (level === "last-good") return state.lastGood;
  return undefined;
}

/**
 * Picks the highest level that has a selection, starting at `from` (default `pending`).
 * `customDisabled` (the settings switch) always gives `builtin`. A commit that crashed the process
 * (a `trying` mark still present, or one listed in `crashed`) is never tried again, at any level.
 * Pure: recording the crash is `prepareLaunch`'s job.
 */
export function chooseSelection(state: ApprovedState, options: { customDisabled: boolean; from?: LaunchLevel }): LaunchChoice {
  if (options.customDisabled) return { level: "builtin" };
  const crashed = new Set(state.crashed ?? []);
  if (state.trying) crashed.add(state.trying.commit);
  for (const level of LAUNCH_LEVELS.slice(LAUNCH_LEVELS.indexOf(options.from ?? "pending"))) {
    if (level === "builtin") return { level };
    const selection = selectionAt(state, level);
    // perf-allow: once per startup; the caller keeps the selection after the state is rewritten.
    if (selection && !crashed.has(selection.commit)) return { level, selection: structuredClone(selection) };
  }
  return { level: "builtin" };
}

/** A `pending` edit whose restart crashed the process; the caller marks it `restart-failed` (plugin-manager `finishPendingEdit`). */
export type CrashedPending = { edit: string; commit: string; message: string };

/**
 * Reads the state, turns a leftover `trying` mark (the previous attempt crashed before reporting)
 * into a crashed commit that is never tried again, and chooses where to start. A crash at `pending`
 * is returned as `crashedPending` instead of being recorded here, so the edit's own failure path
 * records it once. An `approved.json` that is not valid is moved aside (`approved.json.corrupt-<time>`)
 * and startup goes on from an empty state, with a fallback record saying why.
 */
export async function prepareLaunch(dataRoot: string, options: { customDisabled: boolean; now?: () => Date; /** `main` (default) or an Agent id: the Agent's own approved state. */ harnessId?: string }): Promise<LaunchChoice & { state: ApprovedState; crashedPending?: CrashedPending }> {
  const now = options.now ?? (() => new Date());
  const harnessId = options.harnessId ?? BASE_HARNESS_ID;
  let state = await readLaunchState(dataRoot, now, harnessId);
  let crashedPending: CrashedPending | undefined;
  if (state.trying) {
    const { trying, ...rest } = state;
    const level = LAUNCH_LEVELS.find((item) => selectionAt(state, item)?.commit === trying.commit);
    const message = `上次启动在加载提交 ${trying.commit} 时进程中途退出（${trying.startedAt} 开始），这个版本不再尝试，这次从下一级启动。`;
    const crashed = [...(state.crashed ?? []).filter((commit) => commit !== trying.commit), trying.commit].slice(-MAX_FALLBACK_RECORDS);
    if (level === "pending" && state.pending) {
      crashedPending = { edit: state.pending.edit, commit: trying.commit, message };
      state = { ...rest, crashed };
    } else {
      const record: FallbackRecord = { at: now().toISOString(), scope: "host", commit: trying.commit, failure: { message } };
      state = { ...rest, crashed, fallbacks: [...state.fallbacks, record].slice(-MAX_FALLBACK_RECORDS) };
    }
    await writeApprovedState(dataRoot, state, harnessId);
  }
  return { ...chooseSelection(state, options), state, ...(crashedPending ? { crashedPending } : {}) };
}

/** `readApprovedState`, except that a corrupt file is moved aside and replaced by an empty state that records why. */
async function readLaunchState(dataRoot: string, now: () => Date, harnessId: string): Promise<ApprovedState> {
  try {
    return await readApprovedState(dataRoot, harnessId);
  } catch (error) {
    if (!(error instanceof ApprovedStateCorruptError)) throw error;
    const path = approvedStatePath(dataRoot, harnessId);
    const aside = `${path}.corrupt-${now().toISOString().replace(/[:.]/g, "-")}`;
    await rename(path, aside);
    const state: ApprovedState = { schemaVersion: 1, fallbacks: [{ at: now().toISOString(), scope: "host", commit: "", failure: { message: `${error.message} 已改名为 ${aside} 留存，这次从内置版本启动；已批准的修改仍在 Harness 仓库的 main 上。` } }] };
    await writeApprovedState(dataRoot, state, harnessId);
    return state;
  }
}

/** Called right before loading a selection. Still present at the next startup means this attempt crashed. */
export async function markTrying(dataRoot: string, commit: string, now: () => Date = () => new Date(), harnessId: string = BASE_HARNESS_ID): Promise<void> {
  const state = await readApprovedState(dataRoot, harnessId);
  await writeApprovedState(dataRoot, { ...state, trying: { commit, startedAt: now().toISOString() } }, harnessId);
}

/** Clears the `trying` mark without recording anything: the attempt stopped for a reason that is not the selection's (e.g. another process holds the profile). */
export async function clearTrying(dataRoot: string, harnessId: string = BASE_HARNESS_ID): Promise<void> {
  const { trying, ...state } = await readApprovedState(dataRoot, harnessId);
  if (trying !== undefined) await writeApprovedState(dataRoot, state, harnessId);
}

/**
 * Called after a startup succeeded: clears `trying` and remembers the selection as the last one that
 * worked. A `pending` selection that succeeded is merged and promoted by the caller (T3.9), not here.
 */
export async function markSucceeded(dataRoot: string, level: LaunchLevel, selection?: StartupSelection, harnessId: string = BASE_HARNESS_ID): Promise<void> {
  const { trying: _done, ...state } = await readApprovedState(dataRoot, harnessId);
  // perf-allow: once per startup, a small selection copied into the state file.
  await writeApprovedState(dataRoot, level === "builtin" || selection === undefined ? state : { ...state, lastGood: structuredClone(selection) }, harnessId);
}

/**
 * Appends a fallback record (keeping the latest 20). `clearTrying` also clears the `trying` mark of
 * that commit: the launcher passes it when the Host start itself failed. A bundle skipped inside a
 * Host start that goes on keeps the mark, so a crash later in the same start is still seen.
 */
export async function recordFallback(dataRoot: string, record: FallbackRecord, options: { clearTrying?: boolean; harnessId?: string } = {}): Promise<void> {
  const harnessId = options.harnessId ?? BASE_HARNESS_ID;
  const state = await readApprovedState(dataRoot, harnessId);
  const { trying, ...rest } = state;
  const keep = trying !== undefined && !(options.clearTrying && trying.commit === record.commit);
  await writeApprovedState(dataRoot, { ...rest, ...(keep ? { trying } : {}), fallbacks: [...state.fallbacks, record].slice(-MAX_FALLBACK_RECORDS) }, harnessId);
}
