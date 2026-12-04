import { useMemo } from "react";
import { Box } from "lucide-react";
import type { AgentRecord } from "@actspace/shared";
import { Button } from "../ui/Button";
import { PlainButton } from "../ui/PlainButton";
import { cn } from "../ui/cn";
import { AgentAvatar } from "../space/avatar/AgentAvatar";
import { isMyAgent, orderRoster } from "../space/model/roster-store";
import type { EvolutionAgentChoicesState } from "./use-harness-evolution";

/** 筛选值：`all` 全部，`main` 底座，其余是 Agent id。 */
export const FILTER_ALL = "all";
export const FILTER_BASE = "main";

type Chip = {
  readonly value: string;
  readonly label: string;
  readonly agent?: AgentRecord;
  readonly note?: string;
  readonly count: number;
};

/** 局部 Agent 的小注：只属于一个 Space，或只属于一条会话。 */
function localNote(agent: AgentRecord): string | undefined {
  if (agent.scope === "global") return undefined;
  return "space" in agent.scope ? "只在这个 Space" : "只属于一条会话";
}

/** 筛选的顺序：全部、底座、「我的 Agent」、其余全局 Agent，最后是有待审核或历史修改的局部 Agent（建议）。 */
export function buildFilterChips(agents: readonly AgentRecord[], pendingTotal: number, pendingByAgent: ReadonlyMap<string, number>, involved: ReadonlySet<string>): Chip[] {
  const globals = orderRoster(agents.filter((agent) => agent.scope === "global"));
  const locals = agents.filter((agent) => agent.scope !== "global" && involved.has(agent.id));
  const chip = (agent: AgentRecord): Chip => ({ value: agent.id, label: agent.name, agent, ...(localNote(agent) ? { note: localNote(agent) } : {}), count: pendingByAgent.get(agent.id) ?? 0 });
  return [
    { value: FILTER_ALL, label: "全部", count: pendingTotal },
    { value: FILTER_BASE, label: "底座", count: pendingByAgent.get(FILTER_BASE) ?? 0 },
    ...globals.filter(isMyAgent).map(chip),
    ...globals.filter((agent) => !isMyAgent(agent)).map(chip),
    ...locals.map(chip),
  ];
}

/** Harness 自进化页的「哪个 Agent」筛选（界面规范第 15 节）：一排单选按钮，每个带待审核数角标。 */
export function EvolutionAgentFilter({ state, value, onChange, onRetry }: {
  state: EvolutionAgentChoicesState;
  value: string;
  onChange: (value: string) => void;
  onRetry: () => void;
}) {
  const chips = useMemo(
    () => (state.phase === "ready" ? buildFilterChips(state.value.agents, state.value.pendingTotal, state.value.pendingByAgent, state.value.involved) : []),
    [state],
  );
  if (state.phase === "loading") return <p role="status" className="mt-4 text-act-sm text-text-faint">加载中…</p>;
  if (state.phase === "error") {
    return (
      <div role="alert" className="mt-4 flex flex-wrap items-center gap-2 text-act-sm text-text-muted">
        <span>读取失败：{state.message}</span>
        <Button variant="secondary" size="xs" onClick={onRetry}>重试</Button>
      </div>
    );
  }
  return (
    <div role="radiogroup" aria-label="哪个 Agent" className="mt-4 flex flex-wrap gap-1.5">
      {chips.map((chip) => {
        const active = chip.value === value;
        return (
          <PlainButton
            key={chip.value}
            role="radio"
            aria-checked={active}
            title={chip.note}
            onClick={() => onChange(chip.value)}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-act-pill border px-2.5 text-act-sm transition-colors",
              active ? "border-text-main bg-surface text-text-main" : "border-line bg-surface text-text-muted hover:border-line-strong hover:text-text-main",
            )}
          >
            {chip.value === FILTER_BASE ? <Box size={13} aria-hidden="true" /> : null}
            {chip.agent ? <AgentAvatar id={chip.agent.id} avatar={chip.agent.avatar} size={16} local={chip.agent.scope !== "global"} /> : null}
            <span className="max-w-[160px] truncate">{chip.label}</span>
            {chip.note ? <span className="text-act-xxs text-text-faint">{chip.note}</span> : null}
            {chip.count > 0 ? <span className="min-w-4 rounded-act-pill bg-warning-soft px-1 text-center text-act-xxs leading-4 text-on-warning tabular-nums" aria-label={`${chip.count} 条等你决定`}>{chip.count}</span> : null}
          </PlainButton>
        );
      })}
    </div>
  );
}
