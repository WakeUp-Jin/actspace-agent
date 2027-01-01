import { memo, useCallback, useMemo, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import type { BoardTaskStatus, SpaceStats, SpaceStatsAgent, SpaceStatsBoardMember } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { AgentAvatar, SpaceAvatar } from "../avatar/AgentAvatar";
import { useSpaceModel, useSpaceStoreActions } from "../model/space-store-registry";
import type { TabKey } from "../model/space-selectors";
import { useSourceDefinitions } from "../settings/source-meta";
import { useSessionModels } from "../session/use-session-models";
import { LoadingNote } from "../roster/LoadNotice";
import { gatePanel } from "./panel-gate";
import {
  agentRows, boardHeadRight, boardMemberText, boardSegments, mergeBoardMembers, messageRows, modelRows, sinceLine,
  statsChangeKey, toolRows, toolsHeadRight, totalTiles, type BarRow, type SourceLabel,
} from "./stats-model";
import { useSpaceStats, type StatsState } from "./use-space-stats";
import { cn } from "../../ui/cn";

const SEGMENT_CLASS: Record<BoardTaskStatus, string> = {
  done: "bg-operational",
  "in-progress": "bg-info",
  assigned: "bg-text-faint/60",
  planned: "bg-text-faint/30",
  blocked: "bg-warning",
  cancelled: "bg-line-strong",
};

function Section({ title, right, children }: { title: string; right?: string; children?: ReactNode }) {
  return (
    <section className="mt-5">
      <div className="mb-2 flex items-baseline justify-between gap-2 text-act-xs font-semibold text-text-main">
        <h3 className="m-0 shrink-0 text-act-xs font-semibold">{title}</h3>
        {right ? <span className="min-w-0 truncate text-right font-normal tabular-nums text-text-faint">{right}</span> : null}
      </div>
      {children}
    </section>
  );
}

function Who({ agent, spaceAvatar }: { agent: Pick<SpaceStatsAgent | SpaceStatsBoardMember, "name" | "removed"> & { role?: "coordinator" | "member"; agentId?: string; avatar?: number }; spaceAvatar: number }) {
  const coordinator = agent.role === "coordinator";
  return (
    <span className="flex min-w-0 items-center gap-2" title={agent.removed ? `${agent.name}（已移出）` : agent.name}>
      {coordinator ? <SpaceAvatar avatar={spaceAvatar} size={18} /> : <AgentAvatar id={agent.agentId ?? agent.name} avatar={agent.avatar ?? null} size={18} className={agent.removed ? "opacity-60" : ""} />}
      <span className={cn("min-w-0 truncate text-act-sm", agent.removed ? "text-text-faint" : "text-text-main")}>{agent.name}</span>
      {agent.removed ? <span className="shrink-0 text-act-xxs text-text-faint">已移出</span> : null}
    </span>
  );
}

const CELL = "whitespace-nowrap py-1.5 pl-3 text-right";
const HEAD_CELL = "whitespace-nowrap pb-1 pl-3 text-right font-normal";

function AgentTable({ agents, spaceAvatar }: { agents: SpaceStats["agents"]; spaceAvatar: number }) {
  const rows = useMemo(() => agentRows(agents), [agents]);
  return (
    <table className="w-full border-collapse text-act-xs tabular-nums text-text-main">
      <thead>
        <tr className="text-act-xxs text-text-faint">
          <th scope="col" className="w-full pb-1 text-left font-normal"><span className="sr-only">Agent</span></th>
          <th scope="col" className={HEAD_CELL}>花费</th>
          <th scope="col" className={HEAD_CELL}>干活</th>
          <th scope="col" className={HEAD_CELL}>轮</th>
          <th scope="col" className={HEAD_CELL}>子智能体</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key} data-stats-agent={row.agent.role === "coordinator" ? "coordinator" : row.agent.agentId ?? row.agent.name} className="border-t border-line">
            <td className="w-full max-w-0 py-1.5 text-left"><Who agent={row.agent} spaceAvatar={spaceAvatar} /></td>
            <td className={CELL}>{row.cost}</td>
            <td className={CELL}>{row.busy}</td>
            <td className={CELL}>{row.runs}</td>
            <td className={CELL}>{row.subagents}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function MessageList({ messages, sourceLabel }: { messages: SpaceStats["messages"]; sourceLabel: SourceLabel }) {
  const rows = messageRows(messages, sourceLabel);
  return (
    <div>
      {rows.map((row) => (
        <div key={row.key} data-stats-message={row.key} className="flex flex-wrap items-center gap-1.5 py-1.5 text-act-sm text-text-muted">
          <span className="text-text-main">{row.from}</span>
          <ArrowRight size={12} aria-hidden="true" className="text-text-faint" />
          <span className="text-text-main">{row.to}</span>
          <span className="ml-auto font-medium tabular-nums text-text-main">{row.count} 条</span>
          {row.sub ? <span className="w-full text-act-xxs text-text-faint">{row.sub}</span> : null}
        </div>
      ))}
    </div>
  );
}

function BoardBlock({ board, spaceAvatar }: { board: SpaceStats["board"]; spaceAvatar: number }) {
  const segments = boardSegments(board);
  const members = useMemo(() => mergeBoardMembers(board.members), [board.members]);
  const right = boardHeadRight(board);
  return (
    <Section title="看板任务" right={right}>
      {board.total === 0 ? <p className="m-0 py-2 text-act-xs text-text-faint">还没有任务。</p> : (
        <>
          <div className="flex h-2 gap-0.5 overflow-hidden rounded-act-pill" role="img" aria-label={segments.map((item) => `${item.label} ${item.count}`).join("，")}>
            {segments.map((item) => <span key={item.status} className={cn("h-full", SEGMENT_CLASS[item.status])} style={{ flex: item.count }} />)}
          </div>
          <div className="mb-1 mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-act-xxs text-text-muted">
            {segments.map((item) => (
              <span key={item.status} className="inline-flex items-center gap-1 tabular-nums">
                <i className={cn("inline-block size-2 rounded-act-xs", SEGMENT_CLASS[item.status])} aria-hidden="true" />
                {item.label} {item.count}
              </span>
            ))}
          </div>
          {members.map((member, index) => (
            <div key={`${member.agentId}:${index}`} data-stats-board-member={member.agentId} className="flex items-center gap-2 py-1">
              <span className="min-w-0 flex-1"><Who agent={{ ...member, role: "member" }} spaceAvatar={spaceAvatar} /></span>
              <span className="shrink-0 text-act-xs tabular-nums text-text-muted">{boardMemberText(member)}</span>
            </div>
          ))}
        </>
      )}
    </Section>
  );
}

function BarList({ rows, name }: { rows: readonly BarRow[]; name: string }) {
  return (
    <div>
      {rows.map((row) => (
        <div key={row.key} data-stats-bar={name} className="grid grid-cols-[7rem_minmax(0,1fr)_auto] items-center gap-2 py-1 text-act-xs">
          <span className="min-w-0 truncate text-text-main" title={row.name}>{row.name}</span>
          <span className="h-1.5 overflow-hidden rounded-act-pill bg-surface-subtle"><i className="block h-full bg-text-faint" style={{ width: `${row.percent}%` }} /></span>
          <span className="min-w-8 text-right tabular-nums text-text-main">{row.value}</span>
        </div>
      ))}
    </div>
  );
}

const StatsBody = /* @__PURE__ */ memo(function StatsBody({ stats, spaceAvatar, sourceLabel }: { stats: SpaceStats; spaceAvatar: number; sourceLabel: SourceLabel }) {
  const tiles = totalTiles(stats.totals);
  const tools = toolRows(stats.tools);
  const usableModels = useSessionModels();
  const models = modelRows(stats.models, usableModels);
  return (
    <div data-panel="stats">
      <div className="mb-2 text-act-xs text-text-faint">{sinceLine(stats.createdAt, stats.archivedAt)}</div>
      <div className="grid grid-cols-2 gap-2">
        {tiles.map((tile) => (
          <div key={tile.key} data-stats-tile={tile.key} className="rounded-act-lg bg-surface-subtle px-3 py-2">
            <div className="text-act-xxs text-text-faint">{tile.label}</div>
            <div className="mt-0.5 text-act-head font-semibold tabular-nums text-text-main">{tile.value}</div>
            {tile.sub ? <div className="text-act-xxs text-text-muted">{tile.sub}</div> : null}
          </div>
        ))}
      </div>
      <Section title="按 Agent"><AgentTable agents={stats.agents} spaceAvatar={spaceAvatar} /></Section>
      <Section title="消息往来"><MessageList messages={stats.messages} sourceLabel={sourceLabel} /></Section>
      <BoardBlock board={stats.board} spaceAvatar={spaceAvatar} />
      <Section title="工具" right={toolsHeadRight(stats.tools)}>{tools.length > 0 ? <BarList rows={tools} name="tool" /> : null}</Section>
      {models.length > 0 ? <Section title="模型"><BarList rows={models} name="model" /></Section> : null}
    </div>
  );
});

function StatsFailure({ state, onRetry }: { state: Extract<StatsState, { status: "error" }>; onRetry: () => void }) {
  return (
    <div role="alert" className="px-2 py-3 text-act-sm text-text-muted">
      <div className="flex flex-wrap items-center gap-2">
        <span>{state.message}</span>
        <Button variant="secondary" size="xs" onClick={onRetry}>重试</Button>
      </div>
      <details className="mt-2 text-act-xs text-text-faint">
        <summary className="w-fit [cursor:pointer] focus-visible:outline-2 focus-visible:outline-focus-ring">详情</summary>
        <p className="m-0 mt-1 whitespace-pre-wrap break-all">{state.details}</p>
      </details>
    </div>
  );
}

export type StatsPanelProps = { spaceId: string; tabKey: TabKey };

/** 右栏「统计」：整个 Space 的花费、干活时长、消息往来、看板任务、工具和模型（统计设计文档）。打开时读一次，开着时 Space 有变化按 5 秒节流重读，重读保留旧数。 */
export function StatsPanel({ spaceId }: StatsPanelProps) {
  const model = useSpaceModel(spaceId);
  const actions = useSpaceStoreActions(spaceId);
  const definitions = useSourceDefinitions();
  const changeKey = statsChangeKey(model);
  const { state, retry } = useSpaceStats(spaceId, changeKey);

  const sourceLabel = useCallback<SourceLabel>(
    (source) => (definitions.status === "ready" ? definitions.sources.find((item) => item.kind === source)?.displayName : undefined),
    [definitions],
  );

  const retryModel = useCallback(() => actions?.retry(), [actions]);
  const gate = gatePanel(model, [], retryModel);
  if (gate) return <div>{gate}</div>;
  if (!model.detail) return null;

  if (state.status === "loading") return <LoadingNote className="px-2 py-3" />;
  if (state.status === "error") return <StatsFailure state={state} onRetry={retry} />;
  return <StatsBody stats={state.value} spaceAvatar={model.detail.space.avatar} sourceLabel={sourceLabel} />;
}
