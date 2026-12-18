import { Box } from "lucide-react";
import { AgentAvatar } from "../space/avatar/AgentAvatar";
import { useAgent } from "../space/model/use-roster";
import { DELETED_AGENT_NAME } from "../sidebar/AgentRowMarker";
import { cn } from "../ui/cn";
import type { EvolutionEditSummary } from "@actspace/shared";
import { kindsText } from "./evolution-model";

const TAG_CLASS = "inline-flex h-4.5 items-center whitespace-nowrap rounded-act-pill bg-info-soft px-1.75 text-act-xxs text-info";

/** 「改的是 {头像}{名}」：这条修改改的是哪个 Agent 的 harness。底座写「底座」；批准会长出新 Agent 的写「新的 Agent」。 */
export function EvolutionTarget({ agentId, agentName, createsAgent = false, size = "xs" }: { agentId?: string; agentName?: string; createsAgent?: boolean; size?: "xs" | "sm" }) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5 text-text-faint", size === "sm" ? "text-act-sm" : "text-act-xs")}>
      <span className="shrink-0">改的是</span>
      {createsAgent ? <span className={TAG_CLASS}>新的 Agent</span> : agentId && agentId !== "main" ? <ExistingTarget agentId={agentId} agentName={agentName} /> : (
        <span className="inline-flex items-center gap-1 text-text-muted"><Box size={12} aria-hidden="true" />底座</span>
      )}
    </span>
  );
}

function ExistingTarget({ agentId, agentName }: { agentId: string; agentName?: string }) {
  const lookup = useAgent(agentId);
  const missing = lookup.status === "missing";
  const name = lookup.status === "ready" ? lookup.agent.name : agentName ?? (missing ? DELETED_AGENT_NAME : "");
  return (
    <span className="inline-flex min-w-0 items-center gap-1 text-text-muted">
      {lookup.status === "loading" || lookup.status === "unreadable" ? null : <AgentAvatar id={agentId} avatar={lookup.agent?.avatar ?? null} size={16} local={lookup.agent ? lookup.agent.scope !== "global" : false} deleted={missing} />}
      <span className="truncate">{name}</span>
    </span>
  );
}

/**
 * 一行小字「改的是谁 · 种类」：待审核列表、处理中的行、详情页顶部共用（V2-03 §3.3）。
 * 详情页多一段「Harness 工程师提出」，用 `trailing` 传进来；没有种类就不写那一段。
 */
export function EvolutionMeta({ edit, size = "xs", trailing }: { edit: Pick<EvolutionEditSummary, "agentId" | "agentName" | "createsAgent" | "kinds">; size?: "xs" | "sm"; trailing?: string }) {
  const kinds = kindsText(edit.kinds);
  const text = size === "sm" ? "text-act-sm" : "text-act-xs";
  return (
    <div className={cn("flex min-w-0 items-center gap-1.5 text-text-faint", text)}>
      <EvolutionTarget agentId={edit.agentId} agentName={edit.agentName} createsAgent={edit.createsAgent === true} size={size} />
      {kinds ? <><span aria-hidden="true" className="shrink-0">·</span><span className="shrink-0 whitespace-nowrap text-text-muted">{kinds}</span></> : null}
      {trailing ? <><span aria-hidden="true" className="shrink-0">·</span><span className="shrink-0 whitespace-nowrap">{trailing}</span></> : null}
    </div>
  );
}
