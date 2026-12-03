import { pluginEditText } from "./texts.js";
import { editTrigger, type EditRecord, type EffectiveTiming, type StoredReview } from "@actspace/harness-repo";
import type {
  EvaluationEnvironment, EvaluationNotRunReason, EvaluationOutcome, EvaluationReport, EvolutionEditDetail, EvolutionEditStatus, EvolutionEffectiveTiming,
} from "@actspace/shared";

// 被动修改（V2-01 §8）里不依赖修改流程状态的那部分：评估结果的文字、页面上的状态映射。

/** 评估变差退回编辑中时，修改记录的 `statusNote` 以它开头；放弃时据此记下原因类型。 */
export const EVALUATION_WORSE_NOTE = "评估变差";

/** 容器里跑的是命令行，Host 插件的改动评估不到（V2-03 §3.4）。 */
export const UNSUPPORTED_MESSAGE = "评估在容器里跑命令行版本，Host 插件的改动跑不到，所以没有评估结果。";

export function notEvaluated(reason: EvaluationNotRunReason, message: string, logPath?: string): EvaluationOutcome {
  return { status: "not-evaluated", reason, message, ...(logPath ? { logPath } : {}) };
}

/** `checkEnvironment` 里必需而缺的项，合成一句话；都满足返回 `undefined`。 */
export function environmentProblem(environment: EvaluationEnvironment): string | undefined {
  if (environment.available) return undefined;
  const missing = environment.checks.filter((check) => check.required && !check.ok).map((check) => `${check.id}${check.detail ? `（${check.detail}）` : ""}`);
  return `评估环境缺：${missing.join("、") || "未知"}`;
}

/** 提交信息「验证」一栏里写评估的结果。 */
export function evaluationVerification(outcome: EvaluationOutcome | undefined): string {
  switch (outcome?.status) {
    case "passed": return "评估通过";
    case "unsupported": return "评估不到";
    case "not-evaluated": return "未评估";
    default: return "未评估";
  }
}

const percent = (value: number) => `${Math.round(value * 1000) / 10}%`;

/** 评估变差退回编辑中时，写在修改记录 `statusNote` 上的一句话。 */
export function worseNote(report: EvaluationReport): string {
  return `${EVALUATION_WORSE_NOTE}：平均得分 ${percent(report.current.meanScore)} → ${percent(report.candidate.meanScore)}`;
}

/** 评估变差时投递给 Harness 工程师会话的报告（V2-02 §4）：它读完接着改再提交，或者放弃。 */
export function renderWorseNotice(edit: string, purpose: string, report: EvaluationReport, getText?: import("@actspace/shared").ContextTextGetter): string {
  const worseTasks = report.tasks.filter((task) => task.candidate.meanScore < task.current.meanScore);
  const lines = [
    `修改 ${edit}（${purpose}）评估变差，已退回编辑中，没有进入待审核。`,
    `平均得分：现在 ${percent(report.current.meanScore)}（${report.current.correctTrials} / ${report.current.totalTrials}），改了以后 ${percent(report.candidate.meanScore)}（${report.candidate.correctTrials} / ${report.candidate.totalTrials}），差 ${percent(report.delta)}；一道题的分量是 ${percent(report.taskWeight)}。`,
    `数据集：${report.datasets.join("、")}；模型：${report.model}；每题 ${report.trialsPerTask} 次，共 ${report.taskCount} 题。`,
    ...(worseTasks.length > 0 ? ["变差的题：", ...worseTasks.map((task) => `  ${task.task}：现在 ${task.current.correctTrials} / ${task.trials}，改了以后 ${task.candidate.correctTrials} / ${task.trials}`)] : []),
    `Harbor 的结果目录：${report.resultDir}`,
    `下一步：读结果目录里变差的题，改 worktree 里的代码后再用 plugin_edit_submit 提交；这个改法不对的话，用 plugin_edit_discard 放弃。`,
  ];
  return pluginEditText("evaluation-worse", { edit, purpose, report: lines.slice(1, -1).join("\n") }, getText);
}

/** 修改记录 → 页面上的状态；编辑中不上页面（返回 `undefined`）。 */
export function evolutionStatusOf(status: EditRecord["status"]): EvolutionEditStatus | undefined {
  switch (status) {
    case "evaluating": return "evaluating";
    case "pending-review": return "pending-review";
    case "approved-queued": case "pending-idle": case "pending-restart": return "approved";
    case "expired": return "expired";
    case "apply-failed": case "restart-failed": return "failed";
    case "editing": return undefined;
  }
}

function approvedTiming(record: EditRecord, stored: StoredReview | undefined): EvolutionEffectiveTiming | undefined {
  if (record.status === "pending-idle") return "idle";
  if (record.status === "pending-restart") return "restart";
  return stored?.review.effective satisfies EffectiveTiming | undefined;
}

/** 被动修改在页面上的详情；不是被动修改，或还在编辑中，返回 `undefined`。 */
export function toEvolutionDetail(record: EditRecord, stored: StoredReview | undefined, agent?: { agentId: string; agentName?: string; createsAgent?: true }): EvolutionEditDetail | undefined {
  const trigger = editTrigger(record);
  const status = evolutionStatusOf(record.status);
  if (trigger.kind !== "passive" || status === undefined) return undefined;
  const effective = status === "approved" ? approvedTiming(record, stored) : undefined;
  return {
    id: record.name,
    ...(agent ? { agentId: agent.agentId, ...(agent.agentName ? { agentName: agent.agentName } : {}), ...(agent.createsAgent ? { createsAgent: true } : {}) } : {}),
    title: record.purpose,
    ...(stored?.review.reason ? { reason: stored.review.reason } : {}),
    status,
    ...(stored?.review.kinds ? { kinds: stored.review.kinds } : {}),
    ...(record.statusNote ? { statusNote: record.statusNote } : {}),
    ...(effective ? { effective } : {}),
    runId: trigger.runId,
    ...(stored ? { review: stored.review } : {}),
  };
}
