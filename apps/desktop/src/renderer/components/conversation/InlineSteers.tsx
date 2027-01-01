import { memo } from "react";
import type { ComposerAttachment } from "@actspace/shared";
import type { SessionLocalStore } from "../../session/session-local-store";
import type { MessageQueueControls } from "../composer/MessageQueueTray";
import { useMessageQueue, type MessageQueueRuntime } from "../composer/use-message-queue";
import { UserMessage } from "../messages/UserMessage";
import { Button } from "../ui/Button";

type Props = {
  sessionId: string;
  onOpenAttachmentPreview: (attachment: ComposerAttachment) => void;
};

/** 放在滚动区末尾，不当成已落盘的提问参与分轮、编辑、历史输入或模型上下文。 */
export const InlineSteers = memo(function InlineSteers({ sessionId, controls, onOpenAttachmentPreview, disabled }: Props & {
  controls: MessageQueueControls;
  disabled?: boolean;
}) {
  return controls.inlineSteers?.map(({ submissionId, taskId, text, options }) => (
    <div key={submissionId} className="min-w-0">
      <UserMessage sessionId={sessionId} onOpenAttachmentPreview={onOpenAttachmentPreview}
        message={{ kind: "user", id: submissionId, content: text, createdAt: "", ...options }} />
      <div className="flex items-center justify-end gap-2 pt-1 text-act-xs text-text-muted">
        <span role="status">{taskId ? "已发送 · 等待 Agent 读取" : "发送中"}</span>
        {taskId ? <Button variant="ghost" size="xs" disabled={disabled} onClick={() => controls.onUnsteer(taskId)}>撤回</Button> : null}
      </div>
    </div>
  )) ?? null;
});

/** 协调页只让末尾的补充消息订阅队列，不让整个 Space 时间线跟着更新。 */
export const CoordinatorSteers = memo(function CoordinatorSteers({ localStore, runtime, ...props }: Props & {
  localStore: SessionLocalStore;
  runtime: MessageQueueRuntime;
}) {
  const controls = useMessageQueue({ localStore, runtime, sessionId: props.sessionId, coordinator: true, running: true, isCompacting: false });
  return <InlineSteers {...props} controls={controls} />;
});
