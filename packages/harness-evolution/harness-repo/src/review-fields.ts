import type { EvaluationOutcome } from "@actspace/shared";
import type { PluginEditReview } from "@actspace/shared/runtime-v2";

/** Persist review facts before its file is removed on merge or archive. */
export function reviewCommitFields(review: PluginEditReview | undefined, purpose: string, passive: boolean): { rationale: string; evaluation: string } {
  const rationale = [review?.reason || (passive ? purpose : `用户要求：${purpose}`), ...(review?.evidence ?? []).map(item => `${item.text}${item.sessionId ? `（会话 ${item.sessionId}）` : ""}`)].join("；");
  return { rationale, evaluation: passive ? evaluationSummary(review?.evaluation, review?.replay) : "未评估：主动修改，用户当场验证" };
}

export function evaluationSummary(outcome: EvaluationOutcome | undefined, replay?: PluginEditReview["replay"]): string {
  if (!outcome) return "未评估：尚无评估结果";
  const report = outcome.status === "unsupported" || outcome.status === "not-evaluated" ? undefined : outcome.report;
  const result = report ? [`Harbor ${report.datasets.join("、")} ${report.taskCount} 题，当前 ${report.current.correctTrials}/${report.current.totalTrials}，候选 ${report.candidate.correctTrials}/${report.candidate.totalTrials}，${outcome.status === "worse" ? "变差" : report.delta > 0 ? "改善" : "持平"}`, `报告 ${report.resultDir}`] : [`未评估：${"message" in outcome ? outcome.message : "尚无评估结果"}`, ...("logPath" in outcome && outcome.logPath ? [`日志 ${outcome.logPath}`] : [])];
  const replays = replay ?? outcome.replay;
  if (replays) result.push(replays.status !== "ran" ? `${replays.status === "error" ? "回放失败" : "未回放"}：${replays.reason ?? "没有完成回放"}` : `回放 ${replays.sessions.length} 个会话，${replays.sessions.filter(item => item.verdict === "improved").length} 个有改善，${replays.sessions.filter(item => item.verdict === "worse").length} 个变差，${replays.sessions.filter(item => item.verdict === "same").length} 个没看出区别；${replays.sessions.map(item => `${item.sessionId}：${item.reason}`).join("；")}`);
  return result.join("；");
}
