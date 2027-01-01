import { useMemo, useRef } from "react";
import type { TaskCommand } from "@actspace/shared/runtime-v2";
import { sessionsApi } from "../../api/sessions";
import { withoutServiceLetters } from "../../session/message-queue";
import { splitInlineSteers } from "../../session/inline-steer";
import { returnMessageToInput } from "../../session/return-to-input";
import { useSessionLocalState, type SessionLocalState, type SessionLocalStore } from "../../session/session-local-store";
import type { TaskQueueStore } from "../../session/task-queue";
import type { MessageQueueControls } from "./MessageQueueTray";

/** 队列操作的出口，由 App 提供；主会话和 Space 协调 Agent 共用。 */
export type MessageQueueRuntime = {
  readonly tasks: TaskQueueStore;
  /** 返回 false 表示 Host 拒绝了这次操作（已提示）。 */
  readonly command: (command: TaskCommand) => Promise<boolean>;
  /** 重新取一次任务快照；失败时自己提示。 */
  readonly refresh: (sessionId: string) => void;
  readonly onCommandFailed: (sessionId: string, error: unknown) => void;
};

const selectQueue = (state: SessionLocalState) => state.messageQueue;
const selectApprovalPending = (state: SessionLocalState) => state.approvalPending;

/**
 * 一个会话的消息队列托盘。所有操作只认传进来的 `sessionId`，不看主栏当前选中的会话。
 * 引用稳定：队列和状态不变时返回同一个对象，流式刷新不会重渲染托盘（14 T16）。
 */
export function useMessageQueue({ localStore, runtime, sessionId, running, isCompacting, coordinator = false }: {
  readonly localStore: SessionLocalStore;
  readonly runtime: MessageQueueRuntime;
  readonly sessionId: string | null;
  readonly running: boolean;
  readonly isCompacting: boolean;
  /** Space 协调 Agent：成员来信不算用户排队的消息；空输入框按 Enter 引导第一条。 */
  readonly coordinator?: boolean;
}): MessageQueueControls {
  const projected = useSessionLocalState(localStore, sessionId, selectQueue);
  const sending = useSessionLocalState(localStore, sessionId, state => state.sendingSteers);
  const approvalPending = useSessionLocalState(localStore, sessionId, selectApprovalPending);
  const steeringRef = useRef(new Set<string>());
  const steerBlockedReason = isCompacting ? "压缩中不能引导，完成后会自动发送" : approvalPending ? "等待审批时不能引导" : null;

  return useMemo(() => {
    const { queue, inlineSteers } = splitInlineSteers(coordinator ? withoutServiceLetters(projected) : projected, sending);
    const { tasks } = runtime;
    const currentRunId = () => sessionId ? tasks.snapshot(sessionId)?.runs.find(candidate => candidate.state === "running")?.runId : undefined;
    const run = (build: (sessionId: string, revision: number) => TaskCommand | null): Promise<boolean> => {
      const snapshot = sessionId ? tasks.snapshot(sessionId) : undefined;
      const command = sessionId && snapshot ? build(sessionId, snapshot.revision) : null;
      if (!sessionId || !command) return Promise.resolve(false);
      return runtime.command(command).catch((error: unknown) => {
        runtime.onCommandFailed(sessionId, error);
        return false;
      });
    };
    return {
      queue,
      currentRunId,
      inlineSteers,
      running,
      steerBlockedReason,
      steerOnEmptyEnter: coordinator,
      onSteer(id) {
        const item = queue.items.find(candidate => candidate.id === id);
        const runId = currentRunId();
        // 上一次引导还没有结果时不重复发：连按 Enter 会带着旧修订号被拒。
        if (!sessionId || !item || !runId || steeringRef.current.has(id)) return;
        steeringRef.current.add(id);
        tasks.rememberSteer(sessionId, id, item, runId);
        void run((target, revision) => ({ op: "designate", sessionId: target, taskId: id, runId, revision }))
          .finally(() => steeringRef.current.delete(id));
      },
      onUnsteer(id) { void run((target, revision) => ({ op: "designate", sessionId: target, taskId: id, runId: null, revision })); },
      onRemove(id) { void run((target, revision) => ({ op: "cancel", sessionId: target, taskId: id, revision })); },
      onMoveUp(id) {
        const index = queue.items.findIndex(item => item.id === id);
        if (index > 0) void run((target, revision) => ({ op: "move", sessionId: target, taskId: id, beforeTaskId: queue.items[index - 1].id, revision }));
      },
      onResume() { void run((target, revision) => ({ op: "resume", sessionId: target, revision })); },
      async onEdit(id) {
        const item = queue.items.find(candidate => candidate.id === id);
        if (!sessionId || !item) return;
        const attachments = await Promise.all((item.options.attachments ?? []).map(async attachment => {
          if (attachment.kind !== "image" || !attachment.remoteArtifact) return attachment;
          try {
            const preview = await sessionsApi.readArtifact({ sessionId, artifactPath: attachment.remoteArtifact.artifactId });
            return { ...attachment, previewUrl: preview.dataUrl };
          } catch { return attachment; } // Preview failure must not discard the durable attachment.
        }));
        // 读图和撤回期间输入框仍可用：放回时合并，不覆盖刚打的字。
        if (await run((target, revision) => ({ op: "cancel", sessionId: target, taskId: id, revision }))) {
          returnMessageToInput(localStore, sessionId, { text: item.text, options: { ...item.options, attachments } });
        }
      },
    };
  }, [projected, sending, coordinator, runtime, sessionId, running, steerBlockedReason, localStore]);
}
