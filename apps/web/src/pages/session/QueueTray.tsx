import { ListOrdered } from "lucide-react";
import type { QueuedMessage } from "../../sessions/composer-state";
import { PillButton } from "../../ui/PillButton";

/** 输入框上沿的排队托盘：本轮结束后按顺序发送，每条一行，右侧「撤回」。 */
export function QueueTray({ items, onCancel, connected, paused = false, onResume, resumeDisabled = false }: {
  readonly items: readonly QueuedMessage[];
  readonly onCancel: (taskId: string) => void;
  readonly connected: boolean;
  readonly paused?: boolean;
  readonly onResume?: () => void;
  readonly resumeDisabled?: boolean;
}) {
  if (items.length === 0 && !paused) return null;
  return (
    <div className="queue-tray anim-rise" aria-label="排队中的消息">
      {paused ? <div className="queue-row"><span className="min-w-0 flex-1" role="status">队列已暂停</span><PillButton tone="text" size="xs" disabled={!connected || resumeDisabled} onClick={onResume}>继续发送</PillButton></div> : null}
      {items.map(item => (
        <div key={item.taskId} className="queue-row">
          <ListOrdered size={14} aria-hidden className="flex-none text-text-faint" />
          <span className="min-w-0 flex-1 truncate" title={item.text}>{item.text}</span>
          <PillButton tone="text" size="xs" disabled={!connected} onClick={() => onCancel(item.taskId)}>撤回</PillButton>
        </div>
      ))}
    </div>
  );
}
