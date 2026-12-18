import { Check } from "lucide-react";
import type { EvolutionEditSummary } from "@actspace/shared";
import { Button } from "../ui/Button";
import { PlainButton } from "../ui/PlainButton";
import { cn } from "../ui/cn";
import { LinkButton, RowGroup, TONE_TEXT_CLASS } from "./evolution-ui";
import { EvolutionMeta } from "./EvolutionTarget";
import { decidedView, type PendingRow, type QueuedDecision } from "./evolution-model";

/** 点列表上的「拒绝」「批准并起名」进详情页时，要带出的输入行。 */
export type DetailInputMode = "reject" | "name";

/**
 * 待审核列表（V2-03 §3.3）：每条两行，标题单行截断，下面是「改的是谁 · 种类」，原因不在列表上。
 * 点标题进详情页；「批准」直接批准；「拒绝」「批准并起名」进详情页并带出输入行。
 * 决定后那一行变成一句结果，5 秒内可以撤销。
 */
export function EvolutionPending({
  rows,
  onOpen,
  onApprove,
  onUndo,
  onRetry,
}: {
  rows: readonly PendingRow[];
  onOpen: (edit: EvolutionEditSummary, mode?: DetailInputMode) => void;
  onApprove: (edit: EvolutionEditSummary, index: number) => void;
  onUndo: (id: string) => void;
  onRetry: (id: string) => void;
}) {
  return (
    <RowGroup aria-label="待审核的修改" role="list" className="mt-7">
      {rows.map((row, index) => (
        <div role="listitem" key={row.id}>
          {row.kind === "decided" ? (
            <DecidedLine entry={row.entry} onUndo={onUndo} onRetry={onRetry} />
          ) : (
            <PendingItem edit={row.edit} onOpen={onOpen} onApprove={() => onApprove(row.edit, index)} />
          )}
        </div>
      ))}
    </RowGroup>
  );
}

function PendingItem({ edit, onOpen, onApprove }: { edit: EvolutionEditSummary; onOpen: (edit: EvolutionEditSummary, mode?: DetailInputMode) => void; onApprove: () => void }) {
  const creates = edit.createsAgent === true;
  return (
    <div className="flex items-center gap-3 px-4 py-3 transition-colors duration-(--motion-fast) hover:bg-surface-subtle/40">
      <PlainButton data-edit-id={edit.id} onClick={() => onOpen(edit)} className="min-w-0 flex-1 rounded-act-xs">
        <div title={edit.title} className="truncate text-act-base font-medium leading-snug text-text-main">{edit.title}</div>
        <EvolutionMeta edit={edit} />
      </PlainButton>
      <div className="flex shrink-0 gap-1">
        <Button variant="ghost" shape="pill" aria-label={`拒绝 ${edit.title}`} onClick={() => onOpen(edit, "reject")}>拒绝</Button>
        {creates
          ? <Button variant="secondary" shape="pill" aria-label={`批准并起名 ${edit.title}`} onClick={() => onOpen(edit, "name")}>批准并起名</Button>
          : <Button variant="secondary" shape="pill" aria-label={`批准 ${edit.title}`} onClick={onApprove}>批准</Button>}
      </div>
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
