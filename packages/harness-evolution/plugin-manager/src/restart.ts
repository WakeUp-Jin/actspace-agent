import { MAX_FALLBACK_RECORDS, readApprovedState, writeApprovedState, type ApprovedState, type FallbackRecord, type RestartNotice, type StartupSelection } from "@actspace/boot";
import { mergeEdit, readEdit, writeEdit, type EditFailure } from "@actspace/harness-repo";

/** Session id the Host uses for edits it opens itself (settings switches). No Session reads their restart results. */
export const HOST_EDIT_SESSION = "host";

/** How the Host start with the `pending` selection went. */
export type PendingOutcome =
  | { ok: true }
  | { ok: false; error: unknown; /** The custom plugin the error points at, when known. */ pluginId?: string };

export type FinishPendingResult =
  /** No `pending` in the state. */
  | { status: "none" }
  /** Merged into `main` and promoted to `approved` (and `lastGood`). */
  | { status: "applied"; edit: string; commit: string }
  /** The Host started, but `main` could not take the branch; the edit is kept with the failure. Next start loads `approved`. */
  | { status: "merge-failed"; edit: string; failures: EditFailure[] }
  /** The Host did not start with it; a fallback was recorded and the edit is `restart-failed`. */
  | { status: "restart-failed"; edit: string; failure: EditFailure };

/**
 * The restart half of an edit that takes effect on restart (design 14 §2.6, plan T3.9). Call it once the Host start
 * with the `pending` level has succeeded or failed. Success merges the edit with the commit fields stored at submit,
 * writes the merged commit as `approved` and `lastGood`, and clears `pending` and `trying`. Failure records a
 * `host` fallback, clears `pending`, keeps the worktree and marks the edit `restart-failed` with the error. Either
 * way a `RestartNotice` is queued for the editing Session.
 */
export async function finishPendingEdit(input: { home: string; dataRoot: string; now?: () => Date }, outcome: PendingOutcome): Promise<FinishPendingResult> {
  const { home, dataRoot } = input;
  const at = (input.now?.() ?? new Date()).toISOString();
  const state = await readApprovedState(dataRoot);
  const pending = state.pending;
  if (pending === undefined) return { status: "none" };
  const { edit, ...selection } = pending;
  const { pending: _done, trying: _tried, ...rest } = state;
  const record = await readEdit(dataRoot, edit);
  const notice = (status: RestartNotice["status"], text: string): RestartNotice[] => record === undefined || record.sessionId === HOST_EDIT_SESSION ? [] : [{ at, edit, sessionId: record.sessionId, status, text }];

  if (!outcome.ok) {
    const message = outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
    const stack = outcome.error instanceof Error ? outcome.error.stack : undefined;
    const failure: EditFailure = {
      stage: "restart-load", ...(outcome.pluginId ? { pluginId: outcome.pluginId } : {}), message, ...(stack ? { stack } : {}),
      judgement: `重启后加载修改 ${edit} 时 Host 没能启动${outcome.pluginId ? `，出错的是 ${outcome.pluginId}` : ""}；这次启动换回了上一级。`,
      nextStep: `按错误里的插件和调用栈改 ${edit} 的代码，再用 plugin_edit_submit 提交；不要了就用 plugin_edit_discard 放弃。`,
    };
    const fallback: FallbackRecord = { at, scope: "host", commit: selection.commit, failure: { message, ...(stack ? { stack } : {}), ...(outcome.pluginId ? { pluginId: outcome.pluginId } : {}) } };
    await write(dataRoot, rest, { fallbacks: [...state.fallbacks, fallback] }, notice("restart-failed", `重启后修改 ${edit} 没能加载，已经换回上一级。错误：${message}。worktree 还在，按错误改了再提交；详情用 harness_inspect 查 edits。`));
    if (record) {
      const { pendingMerge: _merge, ...kept } = record;
      await writeEdit(dataRoot, { ...kept, status: "restart-failed", failure });
    }
    return { status: "restart-failed", edit, failure };
  }

  if (record === undefined) {
    // The record is gone (removed by hand); the selection still started, so keep it as approved without a merge.
    await write(dataRoot, rest, { approved: selection, lastGood: selection }, []);
    return { status: "applied", edit, commit: selection.commit };
  }
  const fields = record.pendingMerge ?? { kind: "修改" as const, bundle: "harness.yml", summary: record.purpose, changes: [], verification: [] };
  const merged = await mergeEdit(home, dataRoot, record, { ...fields, verification: [...fields.verification, "重启后加载成功"] });
  if (merged.status !== "merged") {
    const failures: EditFailure[] = merged.status === "blocked" ? merged.failures : [{ stage: "sync", message: "这次修改和 main 一样，没有可合并的内容。", nextStep: merged.nextStep }];
    await write(dataRoot, rest, {}, notice("merge-failed", `重启后修改 ${edit} 加载成功，但合并进 main 失败：${failures[0]?.message ?? ""}。下次启动会回到已批准的版本。按 harness_inspect 的 edits 里的错误处理后重新提交。`));
    const { pendingMerge: _merge, ...kept } = record;
    await writeEdit(dataRoot, { ...kept, status: "editing", failure: failures[0]! });
    return { status: "merge-failed", edit, failures };
  }
  const approved: StartupSelection = { ...selection, commit: merged.commit };
  await write(dataRoot, rest, { approved, lastGood: approved }, notice("applied", `重启后修改 ${edit} 已经生效，并合并进 main（提交 ${merged.commit.slice(0, 12)}）。`));
  return { status: "applied", edit, commit: merged.commit };
}

/** Removes the notices that were written into their Sessions. */
export async function clearRestartNotices(dataRoot: string, delivered: readonly RestartNotice[]): Promise<void> {
  if (delivered.length === 0) return;
  const state = await readApprovedState(dataRoot);
  const done = new Set(delivered.map((notice) => `${notice.edit}\u0000${notice.at}`));
  const notices = (state.notices ?? []).filter((notice) => !done.has(`${notice.edit}\u0000${notice.at}`));
  const { notices: _all, ...rest } = state;
  await writeApprovedState(dataRoot, notices.length > 0 ? { ...rest, notices } : rest);
}

async function write(dataRoot: string, base: Omit<ApprovedState, "pending" | "trying">, changes: Partial<ApprovedState>, notices: RestartNotice[]): Promise<void> {
  const all = [...(base.notices ?? []), ...notices].slice(-MAX_FALLBACK_RECORDS);
  await writeApprovedState(dataRoot, { ...base, ...changes, ...(all.length > 0 ? { notices: all } : {}) });
}
