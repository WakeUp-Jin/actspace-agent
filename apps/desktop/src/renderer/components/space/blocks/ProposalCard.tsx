import { memo, useState } from "react";
import type { SourceDefinition, SourceField, SubscriptionProposal } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { decideSubscriptionProposal } from "../../../api/subscriptions";
import { describeFailure } from "../../../hooks/use-async-load";
import { SourceIcon } from "../panel/SourceIcon";
import { spaceStoreOf } from "../model/space-store-registry";
import { viewActions } from "../model/view-store";
import { useSourceDefinitions } from "../settings/source-meta";
import { notifySpace } from "../toast/space-toast";
import { CARD_CLASS, EventShell } from "./event-shell";
import { useEventHighlight } from "./use-event-highlight";
import { useArchived } from "./use-parties";
import { jsonEqual, useSpaceSlice } from "./use-space-slice";

function formatValue(field: SourceField, value: unknown): string {
  if (Array.isArray(value)) return value.map((item) => formatValue(field, item)).join("、");
  if (typeof value === "boolean") return value ? "是" : "否";
  if (field.type === "select") return field.options?.find((option) => option.value === value)?.label ?? String(value);
  if (value !== null && typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** 摘要一行：按这个来源的字段表，拼「标签：值 · 标签：值」。字段表还没读到或来源没装时只写原始键值。 */
export function summarizeProposal(proposal: SubscriptionProposal, definition: SourceDefinition | undefined): string {
  const filter = proposal.filter ?? {};
  const fields = definition?.configSchema.filter ?? [];
  const known = new Set(fields.map((field) => field.key));
  const parts: string[] = [];
  for (const field of fields) {
    if (field.type === "secret") continue;
    const value = filter[field.key];
    if (value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0)) continue;
    parts.push(`${field.label}：${formatValue(field, value)}`);
  }
  for (const [key, value] of Object.entries(filter)) {
    if (known.has(key) || value === undefined || value === null || value === "") continue;
    parts.push(`${key}：${formatValue({ key, label: key, type: "text" }, value)}`);
  }
  return parts.join(" · ");
}

/** 订阅提议卡：协调 Agent 想加一条订阅。同意并填写 = 打开设置页订阅表单，保存成功后卡片才变灰；不用 = 直接结束。 */
export const ProposalCard = memo(function ProposalCard({ proposal: initial, eventKey, spaceId }: { proposal: SubscriptionProposal; eventKey: string; spaceId: string }) {
  const lit = useEventHighlight(spaceId, eventKey);
  const archived = useArchived(spaceId);
  const definitions = useSourceDefinitions();
  const [busy, setBusy] = useState(false);
  const proposal = useSpaceSlice(spaceId, (model) => (model.proposals.status === "ready" ? model.proposals.value.find((item) => item.id === initial.id) ?? initial : initial), jsonEqual);
  const definition = definitions.status === "ready" ? definitions.sources.find((item) => item.kind === proposal.source) : undefined;
  const sourceName = definition?.displayName ?? proposal.source;
  const name = proposal.name?.trim() || sourceName;

  const reject = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await decideSubscriptionProposal(spaceId, proposal.id, { decision: "reject" });
      spaceStoreOf(spaceId).reloadProposals();
    } catch (error) {
      notifySpace(describeFailure(error));
    } finally {
      setBusy(false);
    }
  };

  if (proposal.status !== "pending") {
    return (
      <EventShell eventKey={eventKey} lit={lit} label="订阅提议" className="rounded-act-lg border border-dashed border-line px-3 py-2.5">
        <p className="text-act-sm leading-relaxed text-text-faint">
          {proposal.status === "approved" ? `订阅「${name}」已加上。` : `没有加「${name}」这条订阅。`}
        </p>
      </EventShell>
    );
  }
  const summary = summarizeProposal(proposal, definition);
  return (
    <EventShell eventKey={eventKey} lit={lit} label="订阅提议" className={`${CARD_CLASS} flex items-start gap-3 p-3`}>
      <SourceIcon source={proposal.source} size={22} className="mt-px" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-act-sm font-semibold text-text-main">想加一条订阅：{sourceName} · {name}</p>
        <p className="text-act-xs leading-relaxed text-text-muted [overflow-wrap:anywhere]">{proposal.reason}</p>
        {summary ? <p className="text-act-xs leading-relaxed text-text-faint [overflow-wrap:anywhere]" data-proposal-summary>{summary}</p> : null}
        {archived ? null : (
          <div className="mt-1 flex justify-end gap-1.5">
            <Button variant="ghost" size="sm" onClick={() => void reject()} disabled={busy}>不用</Button>
            <Button variant="primary" size="sm" onClick={() => viewActions.openSettings("subscriptions", { kind: "new-subscription", proposalId: proposal.id })} disabled={busy}>同意并填写</Button>
          </div>
        )}
      </div>
    </EventShell>
  );
});
