import { Button } from "../ui/Button";
import { EvolutionTarget } from "./EvolutionTarget";
import { GroupLabel, KindPills, LinkButton, RowGroup, TONE_TEXT_CLASS } from "./evolution-ui";
import { groupHistory, HISTORY_RESULT_TEXT, historySource, kindLabels } from "./evolution-model";
import type { EvolutionHistoryState } from "./use-harness-evolution";
import { cn } from "../ui/cn";

/** 历史：按天分组，主动和被动的修改都在这里；来源写在标题下面，会话可以点开（V2-03 §3.6）。 */
export function EvolutionHistory({
  state,
  now,
  filtered = false,
  onReload,
  onOpenSession,
  resolveSessionTitle,
}: {
  state: EvolutionHistoryState;
  now: Date;
  /** 正按某个 Agent 筛选：空了写「这个 Agent 还没有历史修改。」 */
  filtered?: boolean;
  onReload: () => void;
  onOpenSession?: (sessionId: string) => void;
  /** 主动修改的历史只带会话 id 时，用它查会话标题。 */
  resolveSessionTitle?: (sessionId: string) => string | undefined;
}) {
  if (state.phase === "loading") return <p role="status" className="mt-7 text-act-sm text-text-faint">正在读取历史…</p>;
  if (state.phase === "error") {
    return (
      <div role="alert" className="mt-7 flex items-center gap-3 text-act-sm text-danger">
        <span>{state.message}</span>
        <Button variant="secondary" size="xs" onClick={onReload}>重试</Button>
      </div>
    );
  }
  const days = groupHistory(state.entries, now);
  if (days.length === 0) {
    return (
      <div className="mt-20 text-center">
        <div className="text-act-base text-text-main">{filtered ? "这个 Agent 还没有历史修改。" : "还没有历史"}</div>
        {filtered ? null : <div className="mt-1 text-act-sm text-text-faint">修改被批准、拒绝或放弃后，会记在这里。</div>}
      </div>
    );
  }
  return (
    <div>
      {days.map((day) => (
        <section key={day.label} aria-label={day.label}>
          <GroupLabel>{day.label}</GroupLabel>
          <RowGroup>
            {day.entries.map((entry) => {
              const source = historySource(entry, resolveSessionTitle);
              return (
                <div key={`${entry.id}-${entry.at}`} className="flex min-h-12 items-center gap-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div title={entry.title} className="truncate text-act-sm text-text-main">{entry.title}</div>
                    <div className="mt-px flex flex-wrap items-center gap-x-2 gap-y-0.5 text-act-xs text-text-faint">
                      <span>
                        <span>{source.before}</span>
                        {source.link ? (
                          source.link.sessionId && onOpenSession ? (
                            <LinkButton onClick={() => onOpenSession(source.link!.sessionId!)}>{source.link.text}</LinkButton>
                          ) : <span>{source.link.text}</span>
                        ) : null}
                        {source.after ? <span>{source.after}</span> : null}
                      </span>
                      <EvolutionTarget agentId={entry.agentId} />
                      <KindPills labels={kindLabels(entry.kinds)} size="sm" />
                    </div>
                  </div>
                  <span className={cn("shrink-0 text-act-xs", entry.result === "applied" ? TONE_TEXT_CLASS.ok : "text-text-faint")}>{HISTORY_RESULT_TEXT[entry.result]}</span>
                </div>
              );
            })}
          </RowGroup>
        </section>
      ))}
    </div>
  );
}
