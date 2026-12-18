import { useState } from "react";
import type { EvolutionEditSummary } from "@actspace/shared";
import { Button } from "../ui/Button";
import { harnessEvolutionApi } from "../../api/harness-evolution";
import { cn } from "../ui/cn";
import { DisclosureButton, ReasonBox, RowGroup, RunningText, TONE_TEXT_CLASS } from "./evolution-ui";
import { EvolutionMeta } from "./EvolutionTarget";
import { friendlyError, processingNote, processingStatus } from "./evolution-model";

/**
 * 「还有 N 个在处理中」：评估中、已批准排队、需要更新、生效失败，默认收起（V2-03 §3.5）。
 * 每条是标题加一行小字，状态在右边；评估中、已批准不能点进去也没有按钮；需要更新和生效失败多一句说明，可以拒绝（理由选填），生效失败还可以重试。
 */
export function EvolutionProcessing({ edits, onChanged }: { edits: readonly EvolutionEditSummary[]; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  if (edits.length === 0) return null;
  return (
    <section aria-label="处理中的修改" className="mt-6">
      <div className="px-1">
        <DisclosureButton expanded={open} onClick={() => setOpen((value) => !value)}>还有 {edits.length} 个在处理中</DisclosureButton>
      </div>
      {open ? (
        <RowGroup className="mt-2.5">
          {edits.map((edit) => <ProcessingRow key={edit.id} edit={edit} onChanged={onChanged} />)}
        </RowGroup>
      ) : null}
    </section>
  );
}

function ProcessingRow({ edit, onChanged }: { edit: EvolutionEditSummary; onChanged: () => void }) {
  const status = processingStatus(edit);
  const note = processingNote(edit);
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<unknown>, failure: string) => {
    setBusy(true);
    setError(null);
    try {
      const result = await action();
      const outcome = result as { outcome?: string; message?: string } | undefined;
      if (outcome?.outcome === "failed" || outcome?.outcome === "needs-update") setError(outcome.message ?? failure);
      onChanged();
    } catch (cause) {
      setError(friendlyError(cause, failure));
    } finally {
      setBusy(false);
    }
  };

  const reject = (reason?: string) => {
    setRejecting(false);
    void run(() => harnessEvolutionApi.decide({ id: edit.id, decision: "reject", ...(reason ? { reason } : {}) }), "拒绝失败。");
  };

  return (
    <div className="px-4 py-3">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div title={edit.title} className="truncate text-act-md text-text-main">{edit.title}</div>
          <EvolutionMeta edit={edit} />
          {note ? <div className="mt-1 text-act-xs leading-normal text-text-muted">{note}</div> : null}
          {error && error !== note ? <div role="alert" className="mt-1 text-act-xs text-danger">{error}</div> : null}
        </div>
        <span className={cn("shrink-0 text-act-xs", status.tone === "running" ? undefined : TONE_TEXT_CLASS[status.tone])}>
          {status.tone === "running" ? <RunningText text={status.text} /> : status.text}
        </span>
        {edit.status === "failed" ? (
          <Button variant="secondary" shape="pill" busy={busy} disabled={busy} aria-label={`重试 ${edit.title}`} onClick={() => void run(() => harnessEvolutionApi.retry(edit.id), "重试失败。")}>重试</Button>
        ) : null}
        {edit.status === "needs-update" || edit.status === "failed" ? (
          <Button variant="ghost" shape="pill" disabled={busy || rejecting} aria-label={`拒绝 ${edit.title}`} onClick={() => setRejecting(true)}>拒绝</Button>
        ) : null}
      </div>
      {rejecting ? <ReasonBox title={edit.title} onCancel={() => setRejecting(false)} onSubmit={reject} /> : null}
    </div>
  );
}
