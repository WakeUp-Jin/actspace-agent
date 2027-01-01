import type { TaskReceipt } from "@actspace/shared/runtime-v2";
import type { MessageQueueRuntime } from "../components/composer/use-message-queue";
import { newInlineSubmissionId, queuedMessageFromTask, type QueuedComposerMessage, type SessionMessageQueue } from "./message-queue";
import type { SessionLocalStore } from "./session-local-store";
import type { LiveRunStore } from "./live-runs/live-run-store";

/** 快捷键到 Host 指定之间只有 submissionId；有 taskId 时才允许撤回。 */
export type InlineSteer = Pick<QueuedComposerMessage, "text" | "options"> & {
  readonly submissionId: string;
  readonly taskId?: string;
};

export function startSendingSteer(store: SessionLocalStore, sessionId: string, text: string, options: InlineSteer["options"]) {
  let submissionId = newInlineSubmissionId();
  store.update(sessionId, state => ({ ...state, sendingSteers: [...(state.sendingSteers ?? []), { submissionId, text, options }] }));
  return {
    inlineSubmissionId: submissionId,
    onReuseSubmission(actualId: string) {
      store.update(sessionId, state => !state.sendingSteers ? state : {
        ...state, sendingSteers: state.sendingSteers.map(item => item.submissionId === submissionId ? { ...item, submissionId: actualId } : item),
      });
      submissionId = actualId;
    },
    finish() { finishSendingSteer(store, sessionId, submissionId); },
  };
}

export function finishSendingSteer(store: SessionLocalStore, sessionId: string, submissionId: string) {
  store.update(sessionId, state => {
    if (!state.sendingSteers?.some(item => item.submissionId === submissionId)) return state;
    const remaining = state.sendingSteers.filter(item => item.submissionId !== submissionId);
    return { ...state, sendingSteers: remaining.length ? remaining : undefined };
  });
}

/** 只看本会话的在途提交和未领取任务。Host 已接纳、指定尚未完成时，普通队列中不能再操作同一条。 */
export function splitInlineSteers(projected: SessionMessageQueue, sending: readonly InlineSteer[] = []) {
  const inlineSteers: InlineSteer[] = [];
  const steering = projected.steering.filter(item => {
    if (!item.inlineSubmissionId) return true;
    inlineSteers.push({ submissionId: item.inlineSubmissionId, taskId: item.id, text: item.text, options: item.options });
    return false;
  });
  if (!inlineSteers.length && !sending.length) return { queue: projected };
  const confirmed = new Set(inlineSteers.map(item => item.submissionId));
  const inFlight = new Set(sending.map(item => item.submissionId));
  for (const item of sending) if (!confirmed.has(item.submissionId)) inlineSteers.push(item);
  const items = projected.items.filter(item => !item.inlineSubmissionId || !inFlight.has(item.inlineSubmissionId));
  return { queue: { ...projected, items, steering }, inlineSteers };
}

export function canStillSteer(local: SessionLocalStore, runs: LiveRunStore, sessionId: string, runId: string): boolean {
  const run = runs.get(sessionId);
  const state = local.get(sessionId);
  return run?.agentRunId === runId && !run.aborting && !runs.isTerminal(runId) && !run.operationTaskId &&
    !state.approvalPending && !state.messageQueue.paused && run.state.activeCompactions.get(runId)?.status !== "running";
}

/** 提交已被接纳。无论指定成功与否，都不能再走发送失败时的草稿恢复，也不能改派给别的运行。 */
export async function designateAcceptedSteer(
  runtime: MessageQueueRuntime, sessionId: string, runId: string, receipt: TaskReceipt,
  allowed: boolean, notice: (text: string) => void,
) {
  const { tasks } = runtime;
  const snapshot = tasks.snapshot(sessionId);
  const task = snapshot?.tasks.find(candidate => candidate.taskId === receipt.task.taskId && candidate.submissionId === receipt.task.submissionId);
  if (!snapshot || !task || snapshot.revision < receipt.revision) {
    notice("消息已接收，暂时无法确认队列状态。");
    return;
  }
  if (task.state !== "pending" || task.targetRunId !== null) {
    if (task.targetRunId !== runId && task.runId !== runId) notice("当前运行已结束，请查看最新消息。");
    return;
  }
  const item = queuedMessageFromTask(sessionId, task);
  if (!allowed || !item.inlineSubmissionId || snapshot.paused || !snapshot.runs.some(run => run.runId === runId && run.state === "running")) {
    notice("无法引导当前运行，消息已加入队列。");
    return;
  }
  tasks.rememberSteer(sessionId, task.taskId, item, runId);
  try {
    const accepted = await runtime.command({ op: "designate", sessionId, taskId: task.taskId, runId, revision: snapshot.revision });
    if (!accepted) tasks.takeSteer(task.taskId, sessionId);
  } catch (error) {
    runtime.onCommandFailed(sessionId, error);
    runtime.refresh(sessionId);
  }
}
