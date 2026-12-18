import { isBackgroundWake, isOlderTaskSnapshot, taskOperation, wasRunRemovedByRewind, type SubmitTaskInput, type TaskContentEnvelope, type TaskRecord, type TaskSnapshot } from "@actspace/shared/runtime-v2";
import type { ComposerSendOptions } from "../components/Composer";
import type { SessionLocalState } from "./session-local-store";
import { projectTaskQueue, serviceCallLetter, taskAttachments, type QueuedComposerMessage } from "./message-queue";
import type { LiveRunStore } from "./live-runs/live-run-store";
import { createCompactionBlock, createEmptyStreamingState, upsertCompactionSegment } from "@actspace/client/live";

// Host 任务队列在 renderer 的缓存（14 S6，从 App 的 taskSnapshotsRef / submittedOptionsRef / steerContentRef 迁入）。
// 每项都记下所属会话，归档 / 移除会话时整体释放。

export interface TaskQueueStore {
  snapshot(sessionId: string): TaskSnapshot | undefined;
  /**
   * 提交时带上的附件预览等本地选项；任务结算后释放。`agentRunId` 是空闲发送时为这条任务申请的 run id：
   * 乐观 run 用这个 id 先显示用户消息，托盘不再把这条任务当排队消息（agent-edit-resend-rewind.md §5.5）。
   */
  rememberOptions(sessionId: string, submissionId: string, options: ComposerSendOptions, agentRunId?: string): void;
  options(submissionId: string): ComposerSendOptions | undefined;
  /** 为这条提交申请的 run id。 */
  requestedRun(submissionId: string): string | undefined;
  forgetOptions(submissionId: string): void;
  /** 引导的正文：loop 读到后用它在当前回合里显示用户消息。 */
  rememberSteer(sessionId: string, messageId: string, item: QueuedComposerMessage): void;
  takeSteer(messageId: string): QueuedComposerMessage | undefined;
  evict(sessionId: string): void;
  /** 会话回退后任务快照的修订号变小：丢掉旧快照，下一份快照直接接受；提交的本地选项保留。 */
  forgetSnapshot(sessionId: string): void;
  /** 供 applyTaskSnapshot 写入；较旧的修订返回 null，不写入。 */
  accept(snapshot: TaskSnapshot): { previous: TaskSnapshot | undefined } | null;
}

export function createTaskQueueStore(): TaskQueueStore {
  const snapshots = new Map<string, TaskSnapshot>();
  const submitted = new Map<string, { sessionId: string; options: ComposerSendOptions; agentRunId?: string }>();
  const steers = new Map<string, { sessionId: string; item: QueuedComposerMessage }>();
  return {
    snapshot: (sessionId) => snapshots.get(sessionId),
    rememberOptions(sessionId, submissionId, options, agentRunId) { submitted.set(submissionId, { sessionId, options, ...(agentRunId ? { agentRunId } : {}) }); },
    options: (submissionId) => submitted.get(submissionId)?.options,
    requestedRun: (submissionId) => submitted.get(submissionId)?.agentRunId,
    forgetOptions(submissionId) { submitted.delete(submissionId); },
    rememberSteer(sessionId, messageId, item) { steers.set(messageId, { sessionId, item }); },
    takeSteer(messageId) {
      const entry = steers.get(messageId);
      steers.delete(messageId);
      return entry?.item;
    },
    evict(sessionId) {
      snapshots.delete(sessionId);
      for (const [id, entry] of submitted) if (entry.sessionId === sessionId) submitted.delete(id);
      for (const [id, entry] of steers) if (entry.sessionId === sessionId) steers.delete(id);
    },
    forgetSnapshot(sessionId) { snapshots.delete(sessionId); },
    accept(snapshot) {
      const previous = snapshots.get(snapshot.sessionId);
      if (previous && isOlderTaskSnapshot(snapshot, previous)) return null;
      snapshots.set(snapshot.sessionId, snapshot);
      return { previous: (previous?.historyGeneration ?? 0) === (snapshot.historyGeneration ?? 0) ? previous : undefined };
    },
  };
}

export type TaskSnapshotEffects = {
  readonly tasks: TaskQueueStore;
  readonly runs: LiveRunStore;
  readonly patchLocal: (sessionId: string, patch: Partial<SessionLocalState>) => void;
  readonly notice: (sessionId: string, text: string) => void;
  /** 有任务结算时重读 durable 页。 */
  readonly refreshSession: (sessionId: string) => Promise<unknown> | void;
  /** 重新挂上运行中的 run 后，取它的实时底稿（见 live-runs/live-baseline.ts）。 */
  readonly attachLiveBaseline?: (sessionId: string, agentRunId: string) => void;
};

/** 应用 Host 的任务快照：更新队列、结算本地选项，并按运行中的 run / 压缩任务挂上或卸下 live run。 */
export function applyTaskSnapshot(snapshot: TaskSnapshot, { tasks, runs, patchLocal, notice, refreshSession, attachLiveBaseline }: TaskSnapshotEffects): void {
  const prior = tasks.snapshot(snapshot.sessionId);
  const accepted = tasks.accept(snapshot);
  if (!accepted) return;
  const { previous } = accepted;
  const live = runs.get(snapshot.sessionId);
  if (live && wasRunRemovedByRewind(live.agentRunId, prior, snapshot)) {
    runs.markTerminal(live.agentRunId);
    runs.end(snapshot.sessionId, live);
  }
  for (const run of snapshot.runs) if (run.state !== "running") runs.markTerminal(run.runId);
  const existing = runs.get(snapshot.sessionId);
  // 乐观 run 正是为这条任务申请的：它正在开始，消息已在消息流里，不进托盘。
  const starting = (task: TaskRecord) => existing !== undefined && tasks.requestedRun(task.submissionId) === existing.agentRunId;
  // 先认出乐观 run 的任务，再释放结算任务的本地选项（申请的 run id 也在里面）。
  const optimistic = existing && !existing.operationTaskId ? snapshot.tasks.find(starting) : undefined;
  const settled = snapshot.tasks.filter(task => !["pending", "claimed"].includes(task.state) && previous?.tasks.find(item => item.taskId === task.taskId)?.state !== task.state);
  for (const task of settled) tasks.forgetOptions(task.submissionId);
  let reread: Promise<unknown> | void = settled.length ? refreshSession(snapshot.sessionId) : undefined;
  const queue = projectTaskQueue(snapshot, starting);
  patchLocal(snapshot.sessionId, { messageQueue: queue });
  const running = snapshot.runs.find(run => run.state === "running" && !runs.isTerminal(run.runId));
  const operation = snapshot.tasks.find(task => task.state === "claimed" && task.runId === null && taskOperation(task.content));
  // Initial hydration must not replay notices from historical operations.
  for (const task of settled.filter(task => previous && taskOperation(task.content))) {
    const result = task.result && typeof task.result === "object" && !Array.isArray(task.result) ? task.result as Record<string, unknown> : {};
    if (task.state === "failed") {
      const block = createCompactionBlock({ agentRunId: task.taskId, status: "failed", errorMessage: typeof result.error === "string" ? result.error : "压缩失败，可以重试。" });
      patchLocal(snapshot.sessionId, { compactionFailure: block });
    } else if (task.state === "completed" && result.compacted === false) {
      notice(snapshot.sessionId, "对话还很短，暂时不需要压缩");
    }
  }
  if (existing?.operationTaskId && !operation) runs.end(snapshot.sessionId);
  // 乐观 run 的任务没开始就结束了（被取消、开始前失败）：卸下它。
  if (existing && optimistic && optimistic.state !== "pending" && optimistic.state !== "claimed" && !snapshot.runs.some(run => run.runId === existing.agentRunId)) runs.end(snapshot.sessionId, existing);
  if (operation && !runs.has(snapshot.sessionId)) {
    const state = createEmptyStreamingState();
    upsertCompactionSegment(state, operation.taskId);
    state.activeCompactions.set(operation.taskId, createCompactionBlock({ agentRunId: operation.taskId, status: "running", startedAt: new Date().toISOString() }));
    runs.start({ sessionId: snapshot.sessionId, agentRunId: operation.taskId, operationTaskId: operation.taskId, recovered: true,
      state, userBlock: null, aborting: false });
  }
  // 快照明确说这一轮（同一个 runId）已终止：卸下它。快照里没有这一轮（旧快照、别的轮次）不算，不能误清；
  // 另一轮或还没确认的本机乐观发送 runId 不同，同样不受影响。
  if (!running && existing && !existing.operationTaskId && snapshot.runs.some(run => run.runId === existing.agentRunId && run.state !== "running")) {
    if (existing.recovered) runs.end(snapshot.sessionId);
    else {
      // 从实时开始的轮次（切走时错过了结束事件）：先重读落盘消息，再卸下，避免这一轮在两者之间消失。
      reread ??= refreshSession(snapshot.sessionId);
      void Promise.resolve(reread).catch(() => undefined).then(() => { runs.end(snapshot.sessionId, existing); });
    }
  }
  if (running && !runs.has(snapshot.sessionId)) {
    const state = createEmptyStreamingState();
    state.waitingForModel = true;
    runs.start({
      sessionId: snapshot.sessionId, agentRunId: running.runId, recovered: true,
      state, userBlock: null, aborting: false,
    });
    attachLiveBaseline?.(snapshot.sessionId, running.runId);
  }
  const currentRun = runs.get(snapshot.sessionId);
  const initial = running && snapshot.tasks.find(task => task.taskId === running.taskId);
  // 后台任务唤醒的 run 没有用户消息，回合开头是 durable 的分隔行。
  if (currentRun && initial && !currentRun.userBlock && !isBackgroundWake(initial.content)) {
    const content = initial.content as TaskContentEnvelope;
    const original = content?.kind === "composer-task" ? content.original as unknown as SubmitTaskInput : null;
    const submittedOptions = tasks.options(initial.submissionId);
    currentRun.userBlock = { kind: "user", id: `turn:${currentRun.agentRunId}:user:0`, runId: currentRun.agentRunId, content: original?.userInput ?? serviceCallLetter(initial.content) ?? (typeof initial.content === "string" ? initial.content : ""), createdAt: new Date().toISOString(),
      attachments: submittedOptions?.attachments ?? taskAttachments(snapshot.sessionId, content), fileReferences: original?.fileReferences, responseAnnotations: original?.responseAnnotations };
    runs.refresh(snapshot.sessionId);
  }
}
