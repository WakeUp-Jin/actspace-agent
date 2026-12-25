import { useEffect } from "react";
import { recoverCoordinator, removeCoordinatorItem, resumeCoordinator, type SendCoordinator } from "../../../session/coordinator-submissions";
import { useSessionLocalState, type SessionLocalStore } from "../../../session/session-local-store";
import { Button } from "../../ui/Button";

export function CoordinatorSubmissions({ store, id, send }: { store: SessionLocalStore; id: string; send: SendCoordinator }) {
  const items = useSessionLocalState(store, id, state => state.coordinatorSubmissions);
  const saveFailed = useSessionLocalState(store, id, state => state.coordinatorSaveFailed);
  const busy = useSessionLocalState(store, id, state => Boolean(state.composerText || state.attachments?.length || state.annotationDraft?.length));
  useEffect(() => { recoverCoordinator(store, id); }, [store, id]);
  if (!items?.length) return null;
  return (
    <section aria-label="待提交消息" className="-mb-0.5 min-w-0 max-h-36 overflow-y-auto rounded-act-lg border border-composer bg-surface px-2">
      {saveFailed && <div role="alert" className="text-act-xs text-text-muted">待提交消息仅保存在当前窗口</div>}
      {items.map((item, index) => {
        const pending = item.status === "sending";
        const unknown = item.status === "unknown";
        const files = item.options.attachments?.map(file => file.name).join("、");
        const label = [item.text, files].filter(Boolean).join(" · ") || "引用";
        const status = item.error ?? (pending ? "提交中" : unknown ? "提交尚未确认" : "等待提交");
        return (
          <div key={item.ticket.id} className="flex min-h-9 items-center gap-1 text-act-sm [&+&]:border-t [&+&]:border-line">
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
