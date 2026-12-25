import { useEffect } from "react";
import { recoverCoordinator, removeCoordinatorItem, resumeCoordinator, type SendCoordinator } from "../../../session/coordinator-submissions";
import { hasComposerDraft, useSessionLocalState, type SessionLocalStore } from "../../../session/session-local-store";
import { Button } from "../../ui/Button";

const rowClass = "flex min-h-9 items-center gap-1 text-act-sm [&+&]:border-t [&+&]:border-line";

function messageLabel(text: string, attachments?: readonly { name: string }[]) {
  return [text, attachments?.map(file => file.name).join("、")].filter(Boolean).join(" · ") || "引用";
}

export function CoordinatorSubmissions({ store, id, send }: { store: SessionLocalStore; id: string; send: SendCoordinator }) {
  const items = useSessionLocalState(store, id, state => state.coordinatorSubmissions);
  const saveFailed = useSessionLocalState(store, id, state => state.coordinatorSaveFailed);
  const edits = useSessionLocalState(store, id, state => state.coordinatorEdits);
  const busy = useSessionLocalState(store, id, hasComposerDraft);
  useEffect(() => { recoverCoordinator(store, id); }, [store, id]);
  if (!items?.length && !edits?.length) return null;
  return (
    <section aria-label="待提交消息" className="-mb-0.5 min-w-0 max-h-36 overflow-y-auto rounded-act-lg border border-composer bg-surface px-2">
      {saveFailed && <div role="alert" className="text-act-xs text-text-muted">待提交消息仅保存在当前窗口</div>}
      {edits?.map((draft, index) => {
        const label = messageLabel(draft.text, draft.attachments);
        return (
          <div key={`edit-${draft.id}-${index}`} className={rowClass}>
            <span className="min-w-0 flex-1 truncate" title={label}>{label}</span>
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => store.update(id, state => {
              if (hasComposerDraft(state) || !state.coordinatorEdits?.includes(draft)) return state;
              return { ...state, draft, coordinatorEdits: state.coordinatorEdits.filter(entry => entry !== draft) };
            })}>取回编辑</Button>
          </div>
        );
      })}
      {items?.map((item, index) => {
        const pending = item.status === "sending";
        const unknown = item.status === "unknown";
        const label = messageLabel(item.text, item.options.attachments);
        const status = item.error ?? (pending ? "提交中" : unknown ? "提交尚未确认" : "等待提交");
        return (
          <div key={item.ticket.id} className={rowClass}>
            <span className="min-w-0 flex-1 truncate" title={label}>{label}</span>
            <span className="max-w-[40%] truncate text-act-xs text-text-muted" title={status}>{status}</span>
            {!pending && index === 0 && <Button size="xs" variant="tonal" onClick={() => resumeCoordinator(store, id, send, item)}>
              {unknown ? "核对提交" : item.status === "failed" ? "重试" : "继续发送"}
            </Button>}
            {!pending && !unknown && <>
              <Button size="xs" variant="ghost" disabled={busy} onClick={() => removeCoordinatorItem(store, id, item, true)}>编辑</Button>
              <Button size="xs" variant="ghost" onClick={() => removeCoordinatorItem(store, id, item, false)}>移除</Button>
            </>}
          </div>
        );
      })}
    </section>
  );
}
