import { useState } from "react";
import type { PluginEditReviewContextChange } from "@actspace/shared/runtime-v2";
import { UnifiedDiffLines } from "../messages/FileDiffBlock";
import { DisclosureButton } from "../harness-evolution/evolution-ui";
import { cn } from "../ui/cn";
import { CONTEXT_MODE_CHIP, contextChangeDiff, signedChars } from "./context-change-model";

/**
 * 一组文本条目改动：每个条目一行（箭头、条目 id、种类、常驻长度变化），点开是按行的差异（A 版）。
 * 自进化页「改了什么」和审批卡的「查看改动」共用。
 */
export function ContextChangeEntries({ changes, keyPrefix }: { changes: readonly PluginEditReviewContextChange[]; keyPrefix: string }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) => setOpen((current) => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  return (
    <div className="flex flex-col">
      {changes.map((change) => {
        const expanded = open.has(change.entryId);
        const diff = expanded ? contextChangeDiff(change) : "";
        return (
          <div key={change.entryId}>
            <DisclosureButton variant="file" expanded={expanded} onClick={() => toggle(change.entryId)}>
              <span className="min-w-0 flex-1 truncate text-left" title={change.entryId}>{change.entryId}</span>
              <span className={cn("shrink-0 rounded-full px-2 py-px font-sans text-act-xxs", change.mode === "replace" || change.mode === "skill-replace" ? "bg-info-soft text-on-info" : "bg-surface-subtle text-text-subtle")}>{CONTEXT_MODE_CHIP[change.mode]}</span>
              <span className="w-[76px] shrink-0 text-right font-sans tabular-nums text-text-muted" title="常驻长度变化（字符）">{signedChars(change.residentDelta)}<span className="ml-0.5 text-act-xxs text-text-faint">字符</span></span>
            </DisclosureButton>
            {expanded ? (
              <div className="mb-2 ml-4 mt-1 max-h-[360px] overflow-auto rounded-act-md border border-line bg-surface">
                {diff.trim() === "" ? <p className="m-0 px-2.5 py-2 text-act-xs text-text-faint">没有可显示的内容</p> : <UnifiedDiffLines diff={diff} keyPrefix={`${keyPrefix}-${change.entryId}`} />}
                {change.truncated ? <p className="m-0 px-2.5 pb-2 text-act-xs text-text-faint">改动太长，只显示了前面一部分。</p> : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
