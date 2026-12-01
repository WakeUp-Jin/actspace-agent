import { useState } from "react";
import type { EvolutionEditSummary } from "@actspace/shared";
import { Button } from "../ui/Button";
import { harnessEvolutionApi } from "../../api/harness-evolution";
import { cn } from "../ui/cn";
import { DisclosureButton, RowGroup, RunningText, TONE_TEXT_CLASS } from "./evolution-ui";
import { friendlyError, processingNote, processingStatus } from "./evolution-model";

/**
 * 「还有 N 个在处理中」：评估中、已批准排队、已过期、生效失败，默认收起（V2-03 §3.5）。
 * 评估中没有按钮；已批准没有按钮；已过期可以放弃；生效失败可以重试。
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
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<unknown>, failure: string) => {
    setBusy(true);
    setError(null);
    try {
      const result = await action();
      const outcome = result as { outcome?: string; message?: string } | undefined;
      if (outcome?.outcome === "failed" || outcome?.outcome === "expired") setError(outcome.message ?? failure);
      onChanged();
    } catch (cause) {
      setError(friendlyError(cause, failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-act-md text-text-main">{edit.title}</div>
        {note ? <div className="text-act-xs leading-normal text-text-muted">{note}</div> : null}
        {error && error !== note ? <div role="alert" className="mt-1 text-act-xs text-danger">{error}</div> : null}
      </div>
      <span className={cn("shrink-0 text-act-xs", status.tone === "running" ? undefined : TONE_TEXT_CLASS[status.tone])}>
        {status.tone === "running" ? <RunningText text={status.text} /> : status.text}
      </span>
      {edit.status === "failed" ? (
        <Button variant="secondary" shape="pill" busy={busy} disabled={busy} aria-label={`重试 ${edit.title}`} onClick={() => void run(() => harnessEvolutionApi.retry(edit.id), "重试失败。")}>重试</Button>
      ) : null}
      {edit.status === "expired" ? (
        <Button variant="ghost" shape="pill" busy={busy} disabled={busy} aria-label={`放弃 ${edit.title}`} onClick={() => void run(() => harnessEvolutionApi.abandon(edit.id), "放弃失败。")}>放弃</Button>
      ) : null}
    </div>
  );
}
