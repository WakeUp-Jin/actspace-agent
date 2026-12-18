import { readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { MAX_FALLBACK_RECORDS, publishHarnessCommit, readApprovedState, writeApprovedState, type RestartNotice, type StartupSelection } from "@actspace/boot";
import {
  assertEditName, cleanupEdit, EDIT_KEY_MAX, editsDir, editTrigger, harnessPaths, headOf, mergeEdit, readEdit, resumeMerge, snapshotAfterSubmit, writeEdit,
  type EditFailure, type EditRecord, type EffectiveTiming, type MergeInput, type MergeResult, type Trial,
} from "@actspace/harness-repo";
import type { ContextTextGetter } from "@actspace/shared";
import type { PluginEditsAgents } from "./edits.js";

export const HOST_EDIT_SESSION = "host";

type Intent = {
  record: EditRecord;
  selection: StartupSelection;
  previous?: StartupSelection;
  /** A passed candidate, keyed by the actual revision installed before the journal was written. */
  baseline?: string;
  effective: EffectiveTiming;
  at: string;
  create?: Parameters<PluginEditsAgents["create"]>[0];
};
export type Activation = Intent & { before: string; commit: string };
type Hooks = { unloaded?: boolean; revoke?: (name: string) => void; agents?: PluginEditsAgents };
type Result = Exclude<MergeResult, { status: "merged" }> | { status: "merged"; commit: string; ref?: string } | { status: "apply-failed"; failure: EditFailure };

const pathOf = (root: string, name: string) => join(editsDir(root), name + ".apply.json");

export async function readActivation(root: string, name: string): Promise<Activation | undefined> {
  assertEditName(name, EDIT_KEY_MAX);
  try {
    const plan: Activation = JSON.parse(await readFile(pathOf(root, name), "utf8"));
    if (plan.record.name !== name || !plan.record.submittedCommit || !plan.before || !plan.commit) throw new Error("生效记录不完整：" + name);
    return plan;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

export async function activations(root: string): Promise<Activation[]> {
  const files = await readdir(editsDir(root)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return [];
  });
  const suffix = ".apply.json";
  const plans = await Promise.all(files.filter(file => file.endsWith(suffix)).map(file => readActivation(root, file.slice(0, -suffix.length))));
  return plans.filter((plan): plan is Activation => !!plan);
}

/** All callers hold the main write lock. The exact two-parent commit is known before checkout. */
export async function activate(root: string, intent: Intent, fields: MergeInput, hooks: Hooks & { trial?: Trial; getText?: ContextTextGetter }): Promise<Result> {
  const { record } = intent;
  const file = pathOf(root, record.name);
  let plan: Activation | undefined;
  try {
    const merged = await mergeEdit(root, record, fields, {
      trial: hooks.trial, getText: hooks.getText,
      journal: async (commit, trial) => {
        const value = { ...intent, record: { ...record, submittedCommit: trial.submitted }, before: trial.main, commit };
        const temp = file + "." + process.pid + ".tmp";
        await writeFile(temp, JSON.stringify(value) + "\n");
        await rename(temp, file);
        plan = value;
      },
    });
    if (merged.status !== "merged") {
      if (plan) await rm(file, { force: true });
      return merged;
    }
  } catch (error) {
    if (!plan) return { status: "blocked", failures: [{ stage: "sync", message: String(error), nextStep: "" }] };
    return failActivation(root, plan, error);
  }
  return completeActivation(root, plan!, hooks, false);
}

/** A journal also survives a process exit between the last cleanup step and unlink. */
export async function recoverActivations(root: string): Promise<void> {
  for (const plan of await activations(root)) {
    const record = await readEdit(root, plan.record.name);
    if (record?.status === "pending-idle" || record?.status === "pending-restart") {
      const { pending } = await readApprovedState(root, record.agentId);
      if (pending?.edit === record.name && pending.commit === plan.commit) continue;
    }
    if (!record || record.status !== "apply-failed" || record.failure?.message === plan.record.failure?.message) await failActivation(root, plan, "上次生效中断。");
  }
}

export async function failActivation(root: string, plan: Activation, error: unknown) {
  const { record, commit } = plan;
  const state = await readApprovedState(root, record.agentId);
  const head = await headOf(harnessPaths(root).repo);
  const progress = state.approved?.commit === commit ? "main 已合并，批准选择已保存" :
    head === commit ? "main 已合并，批准选择尚未保存" : "目标提交 " + commit + "，当前 main 为 " + head;
  const message = progress + "。生效未完成：" + (error instanceof Error ? error.message : String(error));
  const failure: EditFailure = { stage: "apply", message, nextStep: "" };
  const at = new Date().toISOString();
  await writeEdit(root, { ...record, status: "apply-failed", statusChangedAt: at, statusNote: message, failure });
  if (state.pending?.edit === record.name) {
    const { pending, trying: _trying, ...rest } = state;
    // A retry waits on the merged commit. The first attempt waits on the submitted commit.
    if (pending.commit === commit && record.sessionId !== HOST_EDIT_SESSION && editTrigger(record).kind === "active") {
      const notice: RestartNotice = {
        at, edit: record.name, sessionId: record.sessionId, status: "apply-failed",
        template: { id: "message/plugin-edit/interrupted", variables: { edit: record.displayName ?? record.name, message } },
      };
      rest.notices = [...(rest.notices ?? []), notice].slice(-MAX_FALLBACK_RECORDS);
    }
    await writeApprovedState(root, rest, record.agentId);
  }
  return { status: "apply-failed" as const, failure };
}

export async function completeActivation(root: string, plan: Activation, hooks: Hooks, resume = true) {
  const { record, selection, previous, effective, commit, create, at } = plan;
  const { name, agentId, sessionId } = record;
  try {
    if (resume) await resumeMerge(root, plan.before, commit);
    const state = await readApprovedState(root, agentId);
    const pending = !hooks.unloaded && effective !== "next-step";
    if (state.approved?.commit !== commit || state.pending?.edit === name) {
      if ((state.approved?.commit !== commit && state.approved?.commit !== previous?.commit) || (state.pending && state.pending.edit !== name)) throw new Error("该 Agent 的批准选择或等待生效的修改已改变。");
      const { pending: _pending, trying: _trying, ...rest } = state;
      const approved = { ...selection, commit };
      await writeApprovedState(root, pending ? { ...rest, approved, lastGood: approved } : { ...rest, approved }, agentId);
    }
    if (!hooks.unloaded) publishHarnessCommit(root, commit, agentId);
    if (create) {
      if (!hooks.agents) throw new Error("名册不可用。");
      if (!await hooks.agents.exists(create.agentId)) {
        try { await hooks.agents.create(create); }
        catch (error) { throw new Error("创建 Agent 失败：" + String(error)); }
      }
    }
    if (create?.scope === "session" && hooks.agents?.adopt) {
      const owner = await hooks.agents.targetOf(sessionId);
      if (owner.kind === "base") await hooks.agents.adopt(sessionId, create.agentId);
    }
    hooks.revoke?.(name);
    const ref = (await snapshotAfterSubmit(root, record, commit)).join("、") || undefined;
    if (sessionId !== HOST_EDIT_SESSION && (ref || (pending && editTrigger(record).kind !== "passive"))) {
      const current = await readApprovedState(root, agentId);
      const notices = current.notices ?? [];
      const existing = notices.find(item => item.at === at && item.edit === name);
      if (!existing || (ref && existing.template?.variables?.ref !== ref)) {
        const variables = { edit: record.displayName ?? name, commit: commit.slice(0, 12) };
        const template = ref ? { id: "message/plugin-edit/applied-snapshot", variables: { ...variables, ref } } : { id: "message/plugin-edit/applied", variables };
        const notice: RestartNotice = { at, edit: name, sessionId, status: "applied", template };
        await writeApprovedState(root, { ...current, notices: [...notices.filter(item => item !== existing), notice].slice(-MAX_FALLBACK_RECORDS) }, agentId);
      }
    }
    await cleanupEdit(root, record);
    await rm(pathOf(root, name), { force: true });
    return { status: "merged" as const, commit, ref };
  } catch (error) { return failActivation(root, plan, error); }
}
