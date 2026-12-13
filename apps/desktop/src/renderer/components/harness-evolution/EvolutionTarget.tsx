import { Box } from "lucide-react";
import { AgentAvatar } from "../space/avatar/AgentAvatar";
import { useAgent } from "../space/model/use-roster";
import { DELETED_AGENT_NAME } from "../sidebar/AgentRowMarker";

const TAG_CLASS = "inline-flex h-4.5 items-center whitespace-nowrap rounded-act-pill bg-info-soft px-1.75 text-act-xxs text-info";

/** 「改的是 {头像}{名}」：这条修改改的是哪个 Agent 的 harness。底座写「底座」；批准会长出新 Agent 的写「新的 Agent」。 */
export function EvolutionTarget({ agentId, agentName, createsAgent = false }: { agentId?: string; agentName?: string; createsAgent?: boolean }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-act-xs text-text-faint">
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
