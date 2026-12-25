import { useEffect, useMemo, useRef } from "react";
import type { TaskCommand } from "@actspace/shared/runtime-v2";
import { sessionsApi } from "../../api/sessions";
import { hasComposerDraft, useSessionLocalState, type SessionLocalStore } from "../../session/session-local-store";
import type { TaskQueueStore } from "../../session/task-queue";
import type { MessageQueueControls } from "./MessageQueueTray";

export type QueueRuntime = {
  taskQueue: TaskQueueStore;
  taskCommand: (command: TaskCommand) => Promise<boolean>;
  refreshTaskQueue: (sessionId: string) => Promise<void>;
  onFailure: (notice: { sessionId: string; text: string }) => void;
};

/** 绑定输入框自己的会话，不能用主栏选中的会话代替 Space 协调者。 */
export function useMessageQueue(localStore: SessionLocalStore, runtime: QueueRuntime | undefined, sessionId: string | null,
  running: boolean, compacting: boolean, coordinator = false): MessageQueueControls | undefined {
  const projected = useSessionLocalState(localStore, sessionId, state => state.messageQueue);
  const approvalPending = useSessionLocalState(localStore, sessionId, state => state.approvalPending);
  const steering = useRef(new Set<string>());
  useEffect(() => {
    if (!runtime || !sessionId) return;
    let active = true;
    void runtime.refreshTaskQueue(sessionId).catch(() => {
      if (active) runtime.onFailure({ sessionId, text: "队列状态读取失败，请稍后重试。" });
    });
    return () => { active = false; };
  }, [runtime, sessionId]);

  return useMemo(() => {
    if (!runtime) return;
    // 成员来信由 Space 投递，不是用户可以删除、编辑或引导的任务。
    const queue = coordinator ? { ...projected, items: projected.items.filter(item => !item.serviceLetter),
      steering: projected.steering.filter(item => !item.serviceLetter) } : projected;
    const { taskQueue, taskCommand, onFailure } = runtime;
    const snapshot = () => sessionId ? taskQueue.snapshot(sessionId) : undefined;
    const steerBlockedReason = compacting ? "压缩中不能引导，完成后会自动发送"
      : approvalPending ? "等待审批时不能引导"
      : coordinator && running && !snapshot()?.runs.some(run => run.state === "running") ? "启动后可以引导" : null;
    const execute = (command: TaskCommand) => taskCommand(command).catch(() => {
      onFailure({ sessionId: command.sessionId, text: "队列操作没有完成，请重试。" });
      return false;
    });
    return {
      queue, running, steerBlockedReason, steerOnEmptyEnter: coordinator,
      onSteer(id) {
        const current = snapshot();
        const runId = current?.runs.find(run => run.state === "running")?.runId;
        if (!sessionId || !current || !runId || steerBlockedReason || steering.current.has(id)) return;
        const item = localStore.get(sessionId).messageQueue.items.find(item => item.id === id);
        if (item?.kind !== "message") return;
        steering.current.add(id);
        taskQueue.rememberSteer(sessionId, id, item);
        void execute({ op: "designate", sessionId, taskId: id, runId, revision: current.revision })
          .finally(() => steering.current.delete(id));
      },
      onUnsteer(id) {
        const current = snapshot();
        if (sessionId && current) void execute({ op: "designate", sessionId, taskId: id, runId: null, revision: current.revision });
      },
      onResume() {
        const current = snapshot();
        if (sessionId && current) void execute({ op: "resume", sessionId, revision: current.revision });
      },
      onRemove(id) {
        const current = snapshot();
        if (sessionId && current) void execute({ op: "cancel", sessionId, taskId: id, revision: current.revision });
      },
      onMoveUp(id) {
        const current = snapshot();
        const index = queue.items.findIndex(item => item.id === id);
        if (sessionId && current && index > 0) void execute({ op: "move", sessionId, taskId: id, beforeTaskId: queue.items[index - 1].id, revision: current.revision });
      },
      async onEdit(id) {
        const current = snapshot();
        const item = queue.items.find(item => item.id === id);
        if (!sessionId || !current || !item) return;
        const attachments = await Promise.all((item.options.attachments ?? []).map(async attachment => {
          if (attachment.kind !== "image" || !attachment.remoteArtifact) return attachment;
          try {
            const preview = await sessionsApi.readArtifact({ sessionId, artifactPath: attachment.remoteArtifact.artifactId });
            return { ...attachment, previewUrl: preview.dataUrl };
          } catch { return attachment; }
        }));
        if (!await execute({ op: "cancel", sessionId, taskId: id, revision: current.revision })) return;
        const draft = { id: Date.now(), sessionId, text: item.text, ...item.options, attachments };
        // 读图和撤回期间仍可输入。回执只检查原会话，不能覆盖用户刚写的内容。
        localStore.update(sessionId, state => coordinator && hasComposerDraft(state)
          ? { ...state, coordinatorEdits: [...(state.coordinatorEdits ?? []), draft] }
          : { ...state, draft });
      },
    } satisfies MessageQueueControls;
  }, [runtime, sessionId, projected, running, compacting, approvalPending, coordinator, localStore]);
}
