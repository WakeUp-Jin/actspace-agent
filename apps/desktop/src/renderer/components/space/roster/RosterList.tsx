import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Search } from "lucide-react";
import type { AgentRecord, UsableModelView } from "@actspace/shared";
import { getAgentDetail } from "../../../api/agents";
import { Button } from "../../ui/Button";
import { PlainButton } from "../../ui/PlainButton";
import { AgentAvatar } from "../avatar/AgentAvatar";
import { useEngineStatus } from "../model/use-engine";
import type { RosterState } from "../model/roster-store";
import { LoadFailure, LoadingNote } from "./LoadNotice";
import { TemporaryTag } from "./TemporaryTag";
import { modelLabelOf } from "./agent-model-options";
import { engineModelText, engineOfAgent, unavailableText } from "./engine-agent";
import { matchesRosterQuery } from "./roster-format";

const CARD_CLASS =
  "flex min-w-0 flex-col gap-2.5 rounded-act-lg border border-line bg-surface p-3.5 text-left transition-[border-color,transform,box-shadow] duration-(--motion-base) hover:-translate-y-px hover:border-line-strong hover:shadow-soft motion-reduce:transition-none motion-reduce:hover:translate-y-0";
const TAG_CLASS = "inline-flex h-5 max-w-full items-center truncate whitespace-nowrap rounded-act-xs bg-surface-subtle px-1.75 text-act-xs text-text-muted";

/** 每个 Agent 用在几个 Space：名册没有这个字段，进页面后逐个读详情，读到哪张卡补哪张卡的脚注。 */
function useSpaceCounts(agents: readonly AgentRecord[]): ReadonlyMap<string, number> {
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(new Map());
  const asked = useRef(new Set<string>());
  useEffect(() => {
    let alive = true;
    for (const agent of agents) {
      if (asked.current.has(agent.id)) continue;
      asked.current.add(agent.id);
      getAgentDetail(agent.id).then(
        (detail) => {
          if (!alive || !detail) return;
          setCounts((current) => new Map(current).set(agent.id, new Set(detail.spaces.map((space) => space.spaceId)).size));
        },
        () => { asked.current.delete(agent.id); },
      );
    }
    return () => { alive = false; };
  }, [agents]);
  return counts;
}

function AgentCard({ agent, fresh, modelLabel, spaceCount, onOpen }: {
  agent: AgentRecord;
  fresh: boolean;
  modelLabel: string;
  spaceCount: number | undefined;
  onOpen: () => void;
}) {
  const engine = engineOfAgent(agent);
  const status = useEngineStatus(engine);
  const off = engine !== undefined && status.status === "ready" && !status.available;
  return (
    <PlainButton className={`${CARD_CLASS} ${fresh ? "space-card-fresh" : ""}`} onClick={onOpen} data-agent-card={agent.id} data-engine-unavailable={off ? "" : undefined}>
      <span className="flex min-w-0 items-center gap-3">
        <AgentAvatar id={agent.id} avatar={agent.avatar} size={40} off={off} />
        <span className="min-w-0">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className={`min-w-0 truncate text-act-md font-semibold ${off ? "text-text-muted" : "text-text-main"}`}>{agent.name}</span>
            {engine ? <TemporaryTag /> : null}
          </span>
          <span className={`mt-0.5 ${TAG_CLASS}`}>{engine ? engineModelText(agent.engineModel) : modelLabel}</span>
        </span>
      </span>
      {engine ? (
        <span className="min-h-[2.6em] text-act-xs leading-normal text-warning">
          {off ? <span title={unavailableText(engine, status.status === "ready" ? status.reason : undefined)}>不可用</span> : null}
        </span>
      ) : (
        <span className="line-clamp-2 min-h-[2.6em] text-act-xs leading-normal text-text-muted">{agent.description || "还没写擅长什么。"}</span>
      )}
      <span className="mt-auto text-act-xs text-text-faint">
        {spaceCount === undefined ? " " : spaceCount > 0 ? `用在 ${spaceCount} 个 Space` : "还没用在任何 Space"}
      </span>
    </PlainButton>
  );
}

/** 名册页（界面规范第 13 节）：标题、数量、搜索、新建、说明、卡片网格。 */
export function RosterList({ roster, freshId, models, query, onQueryChange, onOpen, onCreate, onRetry }: {
  roster: RosterState;
  freshId: string | null;
  models: readonly UsableModelView[] | null;
  query: string;
  onQueryChange: (query: string) => void;
  onOpen: (agentId: string) => void;
  onCreate: () => void;
  onRetry: () => void;
}) {
  const counts = useSpaceCounts(roster.agents);
  const filtered = useMemo(() => roster.agents.filter((agent) => matchesRosterQuery(agent, query)), [roster.agents, query]);
  const searching = query.trim().length > 0;

  return (
    <div className="mx-auto w-full max-w-[1040px] px-[var(--conversation-inline-padding)] pb-10 pt-8">
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <h1 className="m-0 text-act-xl font-semibold text-text-main">Agent 名册</h1>
        {roster.status === "ready" ? <span className="rounded-act-pill bg-surface-subtle px-2 text-act-xs leading-5 text-text-muted tabular-nums">{roster.agents.length}</span> : null}
        <label className="ml-auto flex h-8 w-60 max-w-full items-center gap-2 rounded-act-sm border border-line bg-surface px-2.5 text-text-faint focus-within:border-line-strong">
          <Search size={14} aria-hidden="true" />
          <input
            className="min-w-0 flex-1 bg-transparent text-act-sm text-text-main outline-none placeholder:text-text-faint"
            placeholder="搜名字或说明里的字"
            aria-label="搜索 Agent"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
          />
        </label>
        <Button variant="primary" size="md" onClick={onCreate}><Plus size={13} aria-hidden="true" />新建</Button>
      </div>

      {roster.status === "loading" ? <LoadingNote /> : null}
      {roster.status === "error" ? <LoadFailure message={roster.message} onRetry={onRetry} /> : null}
      {roster.status === "ready" ? (
        <>
          {roster.agents.length === 0 ? <p className="mb-3 text-act-sm text-text-muted">名册里还没有 Agent。</p> : null}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3">
            {filtered.map((agent) => (
              <AgentCard
                key={agent.id}
                agent={agent}
                fresh={freshId === agent.id}
                modelLabel={modelLabelOf(agent.model, models)}
                spaceCount={counts.get(agent.id)}
                onOpen={() => onOpen(agent.id)}
              />
            ))}
            {searching ? null : (
              <PlainButton
                className="flex min-h-[132px] flex-col items-center justify-center gap-1.5 rounded-act-lg border border-dashed border-line-strong bg-transparent text-act-sm text-text-muted transition-colors hover:border-text-faint hover:text-text-main"
                onClick={onCreate}
              >
                <Plus size={16} aria-hidden="true" />
                <span>新建 Agent</span>
              </PlainButton>
            )}
          </div>
          {searching && filtered.length === 0 ? <p className="mt-3 text-act-sm text-text-muted">没有匹配的。</p> : null}
        </>
      ) : null}
    </div>
  );
}
