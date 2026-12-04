import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Check } from "lucide-react";
import { EVOLUTION_DECISION_REASON_MAX_CHARS, type ContextResidentUsage, type EvolutionEditDetail, type EvolutionEditSummary } from "@actspace/shared";
import { Button } from "../ui/Button";
import { PlainButton } from "../ui/PlainButton";
import { cn } from "../ui/cn";
import { SettingsInput } from "../settings/SettingsPrimitives";
import { EvolutionDetail } from "./EvolutionDetail";
import { KindPills, LinkButton, RowGroup, TONE_TEXT_CLASS } from "./evolution-ui";
import { EvolutionNameDialog } from "./EvolutionNameDialog";
import { EvolutionTarget } from "./EvolutionTarget";
import { decidedView, kindLabels, type PendingRow, type QueuedDecision } from "./evolution-model";

/**
 * 待审核列表（版式 D1：标题 + 一句原因，列表上没有小字、胶囊和图标）。
 * 点标题展开三个标签页；点「拒绝」出现理由框，Enter 提交；决定后那一行变成一句结果，5 秒内可以撤销。
 */
export function EvolutionPending({
  rows,
  resident,
  detailVersion,
  onDecide,
  onUndo,
  onRetry,
  onOpenSession,
  onDetailLoaded,
}: {
  rows: readonly PendingRow[];
  /** 现在的常驻用量；上下文改动的「批准后」用它算。 */
  resident?: ContextResidentUsage;
  /** 每条修改的详情版本；Host 推来某条变了的通知时加一，展开着的详情重新取。 */
  detailVersion: (id: string) => number;
  onDecide: (edit: EvolutionEditSummary, index: number, decision: "approve" | "reject", reason?: string, agentName?: string) => void;
  onUndo: (id: string) => void;
  onRetry: (id: string) => void;
  onOpenSession?: (sessionId: string) => void;
  onDetailLoaded: (detail: EvolutionEditDetail) => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);

  return (
    <RowGroup aria-label="待审核的修改" role="list" className="mt-7">
      {rows.map((row, index) => (
        <div role="listitem" key={row.id}>
          {row.kind === "decided" ? (
            <DecidedLine entry={row.entry} onUndo={onUndo} onRetry={onRetry} />
          ) : (
            <PendingItem
              edit={row.edit}
              open={openId === row.id}
              rejecting={rejectingId === row.id}
              refreshKey={detailVersion(row.id)}
              resident={resident}
              onToggle={() => setOpenId((current) => (current === row.id ? null : row.id))}
              onStartReject={() => setRejectingId(row.id)}
              onCancelReject={() => setRejectingId(null)}
              onApprove={(agentName) => { setOpenId(null); onDecide(row.edit, index, "approve", undefined, agentName); }}
              onReject={(reason) => { setRejectingId(null); setOpenId(null); onDecide(row.edit, index, "reject", reason); }}
              onOpenSession={onOpenSession}
              onDetailLoaded={onDetailLoaded}
            />
          )}
        </div>
      ))}
    </RowGroup>
  );
}

function PendingItem({
  edit, open, rejecting, refreshKey, resident, onToggle, onStartReject, onCancelReject, onApprove, onReject, onOpenSession, onDetailLoaded,
}: {
  edit: EvolutionEditSummary;
  open: boolean;
  rejecting: boolean;
  refreshKey: number;
  resident?: ContextResidentUsage;
  onToggle: () => void;
  onStartReject: () => void;
  onCancelReject: () => void;
  onApprove: (agentName?: string) => void;
  onReject: (reason?: string) => void;
  onOpenSession?: (sessionId: string) => void;
  onDetailLoaded: (detail: EvolutionEditDetail) => void;
}) {
  const [naming, setNaming] = useState(false);
  const creates = edit.createsAgent === true;
  return (
    <div className={cn("px-4 py-3.5 transition-colors duration-(--motion-fast)", open ? "bg-surface-subtle/50" : "hover:bg-surface-subtle/40")}>
      <div className="flex items-start gap-3">
        <PlainButton aria-expanded={open} onClick={onToggle} className="min-w-0 flex-1 rounded-act-xs">
          <div className="text-act-base font-medium leading-snug text-text-main">{edit.title}</div>
          {edit.reason ? <div className="mt-0.5 text-act-sm leading-normal text-text-muted">{edit.reason}</div> : null}
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <EvolutionTarget agentId={edit.agentId} agentName={edit.agentName} createsAgent={creates} />
            <KindPills labels={kindLabels(edit.kinds)} />
          </div>
        </PlainButton>
        {rejecting ? null : (
          <div className="flex shrink-0 gap-1 pt-px">
            <Button variant="ghost" shape="pill" aria-label={`拒绝 ${edit.title}`} onClick={onStartReject}>拒绝</Button>
            <Button variant={open ? "primary" : "secondary"} shape="pill" aria-label={`${creates ? "批准并起名" : "批准"} ${edit.title}`} onClick={creates ? () => setNaming(true) : () => onApprove()}>{creates ? "批准并起名" : "批准"}</Button>
          </div>
        )}
      </div>
      {naming ? (
        <EvolutionNameDialog
          defaultName={edit.agentName ?? ""}
          description={edit.reason}
          onCancel={() => setNaming(false)}
          onConfirm={(name) => { setNaming(false); onApprove(name); }}
        />
      ) : null}
      {rejecting ? <ReasonBox title={edit.title} onCancel={onCancelReject} onSubmit={onReject} /> : null}
      {open ? <EvolutionDetail editId={edit.id} refreshKey={refreshKey} resident={resident} onOpenSession={onOpenSession} onLoaded={onDetailLoaded} /> : null}
    </div>
  );
}

function ReasonBox({ title, onCancel, onSubmit }: { title: string; onCancel: () => void; onSubmit: (reason?: string) => void }) {
  const [reason, setReason] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  const submit = () => onSubmit(reason.trim() || undefined);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // 输入法选字时的 Enter 不是提交。
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") { event.preventDefault(); submit(); }
    else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onCancel(); }
  };
  return (
    <div className="mt-3 flex items-center gap-2">
      <SettingsInput
        ref={input}
        width="full"
        aria-label={`拒绝 ${title} 的理由`}
        placeholder="为什么不要？（选填，Harness 工程师以后会参考）"
        maxLength={EVOLUTION_DECISION_REASON_MAX_CHARS}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <Button variant="ghost" shape="pill" onClick={onCancel}>取消</Button>
      <Button variant="danger-solid" shape="pill" onClick={submit}>拒绝</Button>
    </div>
  );
}

/** 决定后那一行：写结果；5 秒内（等待发送）可以撤销，发送失败可以重试或放弃。 */
function DecidedLine({ entry, onUndo, onRetry }: { entry: QueuedDecision; onUndo: (id: string) => void; onRetry: (id: string) => void }) {
  const view = decidedView({ decision: entry.decision, effective: entry.effective, result: entry.result, error: entry.error });
  return (
    <div role="status" className="flex items-center gap-2 px-4 py-3.5 text-act-sm text-text-muted">
      {view.check ? <Check size={14} aria-hidden="true" className="shrink-0 text-success" /> : null}
      {view.prefix ? <span className="shrink-0">{view.prefix}</span> : null}
      <b title={entry.title} className="min-w-0 truncate font-medium text-text-main">{entry.title}</b>
      {/* 结果永远一行：标题先被截断让位；失败、过期带一长句原因时，结果最多占一半宽并截断（完整原因在 title 里）。 */}
      {view.suffix ? <span title={view.suffix} className={cn("shrink-0 max-w-[50%] truncate whitespace-nowrap", TONE_TEXT_CLASS[view.tone])}>· {view.suffix}</span> : null}
      <span className="ml-auto flex shrink-0 items-center gap-3">
        {entry.phase === "waiting" ? <LinkButton onClick={() => onUndo(entry.id)} aria-label={`撤销 ${entry.title}`}>撤销</LinkButton> : null}
        {entry.phase === "failed" ? (
          <>
            <LinkButton onClick={() => onRetry(entry.id)} aria-label={`重试 ${entry.title}`}>重试</LinkButton>
            <LinkButton onClick={() => onUndo(entry.id)} aria-label={`撤销 ${entry.title}`}>撤销</LinkButton>
          </>
        ) : null}
      </span>
    </div>
  );
}
