import { useState } from "react";
import { Plus } from "lucide-react";
import type { AgentRecord } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { AgentAvatar } from "../avatar/AgentAvatar";
import { useAgent } from "../model/use-roster";
import { KeepAgentDialog } from "./KeepAgentDialog";
import { useGrownAgent } from "./use-grown-agent";

/** 这条会话的头部横幅要不要出：只给「自进化长出来的」Agent（局部只属于这条会话，或已经留下进了名册）。 */
export function showsGrownBanner(agent: Pick<AgentRecord, "origin" | "scope"> | null | undefined, sessionId: string): boolean {
  if (!agent || agent.origin !== "evolved") return false;
  if (agent.scope === "global") return true;
  return "session" in agent.scope && agent.scope.session === sessionId;
}

/**
 * 普通会话长出 Agent 之后，会话顶部常驻的一行（界面规范第 14 节）。
 * 局部：头像、「这条会话现在属于『X』，下一轮开始用它自己的 harness。」、标签「只属于这条会话」、「+ 留下」。
 * 已在名册里：「这条会话属于『X』，它已经在名册里了。」加「去名册」。
 * `agentId` 取会话的 `ownerAgentId`；刚长出来、列表还没刷新时，从名册事件里认出这条会话的新 Agent。
 */
export function AgentSessionBanner({ sessionId, agentId, onOpenRoster, className }: {
  sessionId: string;
  agentId?: string | null;
  /** 去名册并打开这个 Agent 的详情。 */
  onOpenRoster: (agentId: string) => void;
  className?: string;
}) {
  const grown = useGrownAgent(sessionId);
  const lookup = useAgent(agentId ?? grown?.id ?? null);
  const [keeping, setKeeping] = useState(false);
  const agent = lookup.agent ?? grown;
  if (!agent || !showsGrownBanner(agent, sessionId)) return null;
  const local = agent.scope !== "global";

  return (
    <div role="region" aria-label="这条会话的 Agent" className={`flex min-h-10 flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-line bg-surface-subtle px-4 py-1.5 text-act-sm text-text-muted ${className ?? ""}`}>
      <AgentAvatar id={agent.id} avatar={agent.avatar} size={22} local={local} />
      <span className="min-w-0 flex-1 basis-[260px]">
        {local ? (
          <>这条会话现在属于『<b className="font-semibold text-text-main">{agent.name}</b>』，下一轮开始用它自己的 harness。<span className="ml-1.5 inline-flex h-5 items-center rounded-act-xs bg-surface px-1.75 text-act-xs text-text-muted">只属于这条会话</span></>
        ) : (
          <>这条会话属于『<b className="font-semibold text-text-main">{agent.name}</b>』，它已经在名册里了。</>
        )}
      </span>
      {local ? (
        <Button variant="secondary" size="sm" title="留下后进名册，别的会话和 Space 里都能找它" onClick={() => setKeeping(true)}><Plus size={13} aria-hidden="true" />留下</Button>
      ) : (
        <Button variant="ghost" size="sm" onClick={() => onOpenRoster(agent.id)}>去名册</Button>
      )}
      {keeping ? <KeepAgentDialog agent={agent} source="session" onClose={() => setKeeping(false)} /> : null}
    </div>
  );
}
