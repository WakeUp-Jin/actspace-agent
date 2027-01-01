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
  options(submissionId: string, sessionId?: string): ComposerSendOptions | undefined;
  /** 为这条提交申请的 run id。 */
  requestedRun(submissionId: string): string | undefined;
  forgetOptions(submissionId: string): void;
  /** 引导的正文：loop 读到后用它在当前回合里显示用户消息。 */
  rememberSteer(sessionId: string, messageId: string, item: QueuedComposerMessage, runId: string): void;
  takeSteer(messageId: string, sessionId: string, runId?: string): QueuedComposerMessage | undefined;
  /** 实时领取可能先于指定命令的回包到达；旧快照不能重新显示已领取的补充。 */
  consumed(sessionId: string, taskId: string): boolean;
  reconcileSteer(sessionId: string, task: TaskRecord): QueuedComposerMessage | undefined;
  evict(sessionId: string): void;
  /** 会话回退后任务快照的修订号变小：丢掉旧快照，下一份快照直接接受；提交的本地选项保留。 */
  forgetSnapshot(sessionId: string): void;
  /** 供 applyTaskSnapshot 写入；较旧的修订返回 null，不写入。 */
  accept(snapshot: TaskSnapshot): { previous: TaskSnapshot | undefined } | null;
}

export function createTaskQueueStore(): TaskQueueStore {
  const snapshots = new Map<string, TaskSnapshot>();
  const submitted = new Map<string, { sessionId: string; options: ComposerSendOptions; agentRunId?: string }>();
  const steers = new Map<string, { sessionId: string; item: QueuedComposerMessage; runId: string; consumed?: boolean }>();
  const key = (sessionId: string, taskId: string) => JSON.stringify([sessionId, taskId]);
  return {
    snapshot: (sessionId) => snapshots.get(sessionId),
    rememberOptions(sessionId, submissionId, options, agentRunId) { submitted.set(submissionId, { sessionId, options, ...(agentRunId ? { agentRunId } : {}) }); },
    options(submissionId, sessionId) {
      const entry = submitted.get(submissionId);
      return sessionId === undefined || entry?.sessionId === sessionId ? entry?.options : undefined;
    },
    requestedRun: (submissionId) => submitted.get(submissionId)?.agentRunId,
    forgetOptions(submissionId) { submitted.delete(submissionId); },
    rememberSteer(sessionId, messageId, item, runId) { steers.set(key(sessionId, messageId), { sessionId, item, runId }); },
    takeSteer(messageId, sessionId, runId) {
      const id = key(sessionId, messageId);
      const entry = steers.get(id);
      if (!entry || entry.consumed || (runId && entry.runId && runId !== entry.runId)) return;
      if (runId) entry.consumed = true;
      else steers.delete(id);
      return entry.item;
    },
    consumed(sessionId, taskId) { return steers.get(key(sessionId, taskId))?.consumed === true; },
    reconcileSteer(sessionId, task) {
      const id = key(sessionId, task.taskId);
      const entry = steers.get(id);
      if (!entry || entry.item.submissionId !== task.submissionId) return;
      if (task.state === "claimed" && task.runId !== entry.runId) return;
      steers.delete(id);
      if (!entry.consumed && task.state === "claimed") return entry.item;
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
  readonly finishSending?: (sessionId: string, submissionId: string) => void;
};

/** 应用 Host 的任务快照：更新队列、结算本地选项，并按运行中的 run / 压缩任务挂上或卸下 live run。 */
export function applyTaskSnapshot(snapshot: TaskSnapshot, { tasks, runs, patchLocal, notice, refreshSession, attachLiveBaseline, finishSending }: TaskSnapshotEffects): void {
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
  const settled: TaskRecord[] = [];
  const running = snapshot.runs.find(run => run.state === "running" && !runs.isTerminal(run.runId));
  const claims = new Map<string, TaskRecord>();
  for (const [index, task] of snapshot.tasks.entries()) {
    // 正常快照按接纳顺序追加。按 id 核实，避免每条未领取消息再扫上一份任务表。
    const priorTask = previous?.tasks[index];
    const before = priorTask?.taskId === task.taskId ? priorTask : previous?.tasks.find(item => item.taskId === task.taskId);
    if (task.state === "pending") {
      if (!task.targetRunId && before?.targetRunId) tasks.takeSteer(task.taskId, snapshot.sessionId);
      continue;
    }
    if (task.state === "claimed") {
      if (before?.state === "pending" && running && existing?.agentRunId === running.runId && task.runId === running.runId &&
          task.taskId !== running.taskId) claims.set(task.taskId, task);
    } else if (before?.state !== task.state) {
      if (before) tasks.reconcileSteer(snapshot.sessionId, task);
      settled.push(task);
    }
  }
  // claimSupplement 按领取前的 queue 取出整批，不按 tasks 的接纳顺序。冷启动没有上一份队列时由历史接管。
  if (claims.size && previous && existing) {
    let added = false;
    for (const id of previous.queue) {
      const task = claims.get(id);
      if (!task) continue;
      const item = tasks.reconcileSteer(snapshot.sessionId, task);
      if (!item) continue; // 实时领取已经插过，或这条不属于当前运行
      finishSending?.(snapshot.sessionId, task.submissionId);
      existing.state.segments.push({ type: "user_message", block: {
        kind: "user", id: `turn:${existing.agentRunId}:steer:${id}`, runId: existing.agentRunId,
        content: item.text, createdAt: new Date().toISOString(), ...item.options,
      } });
      added = true;
    }
    if (added) runs.refresh(snapshot.sessionId);
  }
  for (const task of settled) tasks.forgetOptions(task.submissionId);
  let reread: Promise<unknown> | void = settled.length ? refreshSession(snapshot.sessionId) : undefined;
  const queue = projectTaskQueue(snapshot, task => starting(task) || tasks.consumed(snapshot.sessionId, task.taskId));
  // 未读时两种引导的展示位置不同，领取后却是同一批用户消息。统一缓存，不包括 Space 来信。
  for (const item of queue.steering) {
    if (item.serviceLetter || item.kind !== "message" || !running) continue;
    if (tasks.options(item.submissionId, snapshot.sessionId)?.steerRunId === running.runId) item.inline = true;
    tasks.rememberSteer(snapshot.sessionId, item.id, item, running.runId);
    if (item.inline) finishSending?.(snapshot.sessionId, item.submissionId);
  }
  patchLocal(snapshot.sessionId, { messageQueue: queue });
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
