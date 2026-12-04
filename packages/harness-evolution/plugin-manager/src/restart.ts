import { MAX_FALLBACK_RECORDS, readApprovedState, publishHarnessCommit, writeApprovedState, type ApprovedState, type FallbackRecord, type RestartNotice, type StartupSelection } from "@actspace/boot";
import { errorText } from "@actspace/harness-control";
import { editTrigger, mergeEdit, readEdit, writeEdit, type EditFailure } from "@actspace/harness-repo";

/** Session id the Host uses for edits it opens itself (settings switches). No Session reads their restart results. */
export const HOST_EDIT_SESSION = "host";

/** How the Host start with the `pending` selection went. */
export type PendingOutcome =
  | { ok: true }
  | { ok: false; error: unknown; /** The custom plugin the error points at, when known. */ pluginId?: string; failure?: EditFailure };

export type FinishPendingResult =
  /** No `pending` in the state. */
  | { status: "none" }
  /** Merged into `main` and promoted to `approved` (and `lastGood`). */
  | { status: "applied"; edit: string; commit: string }
  /** The Host started, but `main` could not take the branch; the edit is kept with the failure. Next start loads `approved`. */
  | { status: "merge-failed"; edit: string; failures: EditFailure[] }
  /** The Host did not start with it; a fallback was recorded and the edit is `restart-failed`. */
  | { status: "restart-failed" | "apply-failed"; edit: string; failure: EditFailure };

/**
 * The restart half of an edit that takes effect on restart (design V1-03 §2.6, plan T3.9). Call it once the Host start
 * with the `pending` level has succeeded or failed. Success merges the edit with the commit fields stored at submit,
 * writes the merged commit as `approved` and `lastGood`, and clears `pending` and `trying`. Failure records a
 * `host` fallback, clears `pending`, keeps the worktree and marks the edit `restart-failed` with the error. Either
 * way a `RestartNotice` is queued for the editing Session.
 */
export async function finishPendingEdit(input: { dataRoot: string; now?: () => Date; mode?: "idle"; restore?: () => Promise<boolean>; /** `main` (default) or an Agent id: whose `pending` it is. */ agentId?: string }, outcome: PendingOutcome): Promise<FinishPendingResult> {
  const { dataRoot } = input;
  const agentId = input.agentId;
  const at = (input.now?.() ?? new Date()).toISOString();
  const state = await readApprovedState(dataRoot, agentId);
  const pending = state.pending;
  if (pending === undefined) return { status: "none" };
  const { edit, ...selection } = pending;
  const { pending: _done, trying: _tried, ...rest } = state;
  const record = await readEdit(dataRoot, edit);
  /** The name the Agent that made the edit knows it by (an Agent's edit key carries its tag). */
  const shown = record?.displayName ?? edit;
  // 被动修改的结果记在修改记录上，不写回 Harness 工程师的会话（V2-01 §8.1）。
  const passive = record !== undefined && editTrigger(record).kind === "passive";
  const notice = (status: RestartNotice["status"], template: NonNullable<RestartNotice["template"]>): RestartNotice[] => record === undefined || record.sessionId === HOST_EDIT_SESSION || passive ? [] : [{ at, edit, sessionId: record.sessionId, status, template }];

  const idle = input.mode === "idle";
  if (!outcome.ok) {
    const stack = outcome.error instanceof Error ? errorText(outcome.error) : undefined;
    const message = (idle && outcome.failure ? outcome.failure.message : stack ?? String(outcome.error)).split("\n").filter(line => !/^\s+at /.test(line)).map(line => line.replace(/^Error: /, "")).join("\n");
    const failure: EditFailure = idle && outcome.failure ? outcome.failure : {
      stage: idle ? "apply" : "restart-load", ...(outcome.pluginId ? { pluginId: outcome.pluginId } : {}), message, ...(stack ? { stack } : {}),
      judgement: `加载修改 ${edit} 时失败${outcome.pluginId ? `，出错的是 ${outcome.pluginId}` : ""}；已经换回旧版本。`,
      nextStep: `按错误里的插件和调用栈改 ${edit} 的代码，再用 plugin_edit_submit 提交；不要了就用 plugin_edit_discard 放弃。`,
    };
    const fallback: FallbackRecord = { at, scope: "host", commit: selection.commit, failure: { message, ...(stack ? { stack } : {}), ...(outcome.pluginId ? { pluginId: outcome.pluginId } : {}) } };
    await write(dataRoot, agentId, rest, idle ? {} : { fallbacks: [...state.fallbacks, fallback] }, notice(idle ? "apply-failed" : "restart-failed", { id: "message/plugin-edit/load-failed", variables: { edit: shown, message, details: idle ? `\n${JSON.stringify(failure, null, 2)}` : "" } }));
    if (record) {
      const { pendingMerge: _merge, ...kept } = record;
      // 被动修改生效失败是「生效失败」，页面上可以重试；主动修改空闲生效失败仍退回编辑中。
      await writeEdit(dataRoot, { ...kept, status: idle ? (passive ? "apply-failed" : "editing") : "restart-failed", statusChangedAt: at, ...(passive ? { statusNote: failure.message } : {}), failure });
    }
    return { status: idle ? "apply-failed" : "restart-failed", edit, failure };
  }

  if (record === undefined) {
    // The record is gone (removed by hand); the selection still started, so keep it as approved without a merge.
    await write(dataRoot, agentId, rest, { approved: selection, lastGood: selection }, []);
    return { status: "applied", edit, commit: selection.commit };
  }
  const fields = record.pendingMerge ?? { kind: "修改" as const, bundle: "harness.yml", summary: record.purpose, changes: [], verification: [] };
  const merged = await mergeEdit(dataRoot, record, { ...fields, verification: [...fields.verification, idle ? "空闲后加载成功" : "重启后加载成功"] });
  if (merged.status !== "merged") {
    if (input.restore && !await input.restore()) throw new Error("合并失败后无法恢复已批准的 Harness");
    const failures: EditFailure[] = merged.status === "blocked" ? merged.failures : [{ stage: "sync", message: "这次修改和 main 一样，没有可合并的内容。", nextStep: merged.nextStep }];
    await write(dataRoot, agentId, rest, {}, notice("merge-failed", { id: "message/plugin-edit/merge-failed", variables: { edit: shown, message: failures[0]?.message ?? "", recovery: idle ? "已换回已批准的版本" : "下次启动会回到已批准的版本" } }));
    const { pendingMerge: _merge, ...kept } = record;
    await writeEdit(dataRoot, { ...kept, status: passive ? "apply-failed" : "editing", statusChangedAt: at, ...(passive ? { statusNote: failures[0]!.message } : {}), failure: failures[0]! });
    return { status: "merge-failed", edit, failures };
  }
  publishHarnessCommit(dataRoot, merged.commit, agentId);
  const approved: StartupSelection = { ...selection, commit: merged.commit };
  await write(dataRoot, agentId, rest, { approved, lastGood: approved }, notice("applied", { id: "message/plugin-edit/applied", variables: { edit: shown, commit: merged.commit.slice(0, 12) } }));
  return { status: "applied", edit, commit: merged.commit };
}

/** 往 `approved.json` 的通知队列里加一条，运行时在会话起来以后写进对应会话（`deliverRestartNotices`）。 */
export async function queueRestartNotice(dataRoot: string, notice: RestartNotice, agentId?: string): Promise<void> {
  const state = await readApprovedState(dataRoot, agentId);
  await writeApprovedState(dataRoot, { ...state, notices: [...(state.notices ?? []), notice].slice(-MAX_FALLBACK_RECORDS) }, agentId);
}

/** Removes the notices that were written into their Sessions. */
export async function clearRestartNotices(dataRoot: string, delivered: readonly RestartNotice[], agentId?: string): Promise<void> {
  if (delivered.length === 0) return;
  const state = await readApprovedState(dataRoot, agentId);
  const done = new Set(delivered.map((notice) => `${notice.edit}\u0000${notice.at}`));
  const notices = (state.notices ?? []).filter((notice) => !done.has(`${notice.edit}\u0000${notice.at}`));
  const { notices: _all, ...rest } = state;
  await writeApprovedState(dataRoot, notices.length > 0 ? { ...rest, notices } : rest, agentId);
}

async function write(dataRoot: string, agentId: string | undefined, base: Omit<ApprovedState, "pending" | "trying">, changes: Partial<ApprovedState>, notices: RestartNotice[]): Promise<void> {
  const all = [...(base.notices ?? []), ...notices].slice(-MAX_FALLBACK_RECORDS);
  await writeApprovedState(dataRoot, { ...base, ...changes, ...(all.length > 0 ? { notices: all } : {}) }, agentId);
}

/** Old notices keep their stored text; V3 notices resolve the current registered template at delivery. */
export function restartNoticeText(notice: RestartNotice, getText: import("@actspace/shared").ContextTextGetter): string {
  return notice.template ? getText(notice.template.id, notice.template.variables) : notice.text!;
}
