import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Ellipsis } from "lucide-react";
import type { EvolutionEditDetail, EvolutionEditSummary } from "@actspace/shared";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from "../ui/Menu";
import { eventsApi } from "../../api/events";
import { harnessEvolutionApi } from "../../api/harness-evolution";
import { EvolutionAgentFilter, FILTER_ALL } from "./EvolutionAgentFilter";
import { EvolutionHistory } from "./EvolutionHistory";
import { EvolutionPending } from "./EvolutionPending";
import { EvolutionProcessing } from "./EvolutionProcessing";
import { EvolutionRunCard } from "./EvolutionRunCard";
import { EvolutionSettingsDialog } from "./EvolutionSettingsDialog";
import { friendlyError, nextRunText, pendingRows, splitEdits, trajectoryMenuLabel } from "./evolution-model";
import { useDecisionQueue } from "./use-decision-queue";
import { useEvolutionAgentChoices, useEvolutionFeed, useEvolutionHistory } from "./use-harness-evolution";

type PageView = "todo" | "history";

/**
 * 左侧「Harness 自进化」页（V2-03 §3）：Harness 工程师的运行卡片、待审核的修改、处理中的修改、历史和运行设置。
 * 所有数据来自 Host 的 `harness.evolution`；Host 没起来时只显示一句话和「重试」。
 */
export function HarnessEvolutionPage({ onOpenSession, resolveSessionTitle, initialAgentId }: { onOpenSession?: (sessionId: string) => void; resolveSessionTitle?: (sessionId: string) => string | undefined; /** 从名册「看它的修改」进来时，筛选一开始就是这个 Agent。 */ initialAgentId?: string }) {
  const [agentFilter, setAgentFilter] = useState<string>(initialAgentId ?? FILTER_ALL);
  useEffect(() => { if (initialAgentId) setAgentFilter(initialAgentId); }, [initialAgentId]);
  const agentId = agentFilter === FILTER_ALL ? undefined : agentFilter;
  const { feed, refresh } = useEvolutionFeed(true, agentId);
  const choices = useEvolutionAgentChoices();
  const queue = useDecisionQueue();
  const [view, setView] = useState<PageView>("todo");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const { history, reload: reloadHistory } = useEvolutionHistory(view === "history", agentId);
  const now = new Date();

  // 展开着的详情在 Host 说「这条变了」时重新取；列表本身由 useEvolutionFeed 刷新。
  const [versions, setVersions] = useState<{ all: number; byEdit: Readonly<Record<string, number>> }>({ all: 0, byEdit: {} });
  useEffect(() => eventsApi.harnessEvolutionChanged((change) => {
    if (change.kind !== "edit") return;
    setVersions((current) => change.editId
      ? { ...current, byEdit: { ...current.byEdit, [change.editId]: (current.byEdit[change.editId] ?? 0) + 1 } }
      : { ...current, all: current.all + 1 });
  }), []);
  const detailVersion = useCallback((id: string) => versions.all + (versions.byEdit[id] ?? 0), [versions]);

  const effectiveById = useRef(new Map<string, EvolutionEditDetail["effective"]>());
  const onDetailLoaded = useCallback((detail: EvolutionEditDetail) => {
    effectiveById.current.set(detail.id, detail.review?.effective ?? detail.effective);
  }, []);

  const openLastRun = async () => {
    setNotice(null);
    try {
      const session = await harnessEvolutionApi.lastRunSession();
      if (!session) setNotice("还没有运行记录。");
      else onOpenSession?.(session.sessionId);
    } catch (error) {
      setNotice(friendlyError(error, "打开运行轨迹失败，请重试。"));
    }
  };

  const edits: readonly EvolutionEditSummary[] = feed.phase === "ready" ? feed.edits : [];
  const { pending, processing } = useMemo(() => splitEdits(edits), [edits]);
  const rows = useMemo(() => pendingRows(pending, queue.decisions), [pending, queue.decisions]);

  const available = feed.phase === "ready";
  const inHistory = view === "history";

  return (
    <main aria-label="Harness 自进化内容" className="h-full min-h-0 min-w-0 overflow-y-auto bg-app-bg text-text-main">
      <div className="mx-auto w-full max-w-[736px] px-12 pb-24 pt-9 max-[600px]:px-4 max-[600px]:pb-16 max-[600px]:pt-6">
        <header>
          <div className="flex items-center gap-3">
            <h1 className="min-w-0 flex-1 truncate text-act-xl font-semibold tracking-tight text-text-main">{inHistory ? "自进化历史" : "Harness 自进化"}</h1>
            <div className="flex shrink-0 items-center gap-1">
              {inHistory ? (
                <Button variant="ghost" shape="pill" onClick={() => setView("todo")}>返回</Button>
              ) : (
                <Button variant="ghost" shape="pill" disabled={!available} onClick={() => setView("history")}>历史</Button>
              )}
              <Menu>
                <MenuTrigger asChild>
                  <IconButton label="更多" tooltip="更多" tooltipSide="bottom" disabled={!available}>
                    <Ellipsis size={16} aria-hidden="true" />
                  </IconButton>
                </MenuTrigger>
                <MenuContent align="end" className="min-w-[200px]">
                  <MenuItem disabled={!onOpenSession} onSelect={() => void openLastRun()}>
                    {feed.phase === "ready" ? trajectoryMenuLabel(feed.overview) : "查看上次运行的轨迹"}
                  </MenuItem>
                  <MenuItem onSelect={() => setSettingsOpen(true)}>运行设置…</MenuItem>
                  {feed.phase === "ready" && nextRunText(feed.overview, now) ? (
                    <>
                      <MenuSeparator />
                      <MenuLabel>{nextRunText(feed.overview, now)}</MenuLabel>
                    </>
                  ) : null}
                </MenuContent>
              </Menu>
            </div>
          </div>
          <p className="mt-1.5 text-act-sm text-text-faint">
            {inHistory ? "主动和被动的修改都在这里。" : "从工作记录和会话历史里得出的改进提议，批准了才生效。每条修改只改一个 Agent。"}
          </p>
          {!inHistory && feed.phase === "ready" ? (
            <p className="mt-1 text-act-sm text-text-muted tabular-nums">{feed.overview.pendingReviewCount} 条等你决定</p>
          ) : null}
        </header>

        <EvolutionAgentFilter state={choices.state} value={agentFilter} onChange={setAgentFilter} onRetry={choices.reload} />

        {notice ? <p role="status" className="mt-3 text-act-xs text-text-muted">{notice}</p> : null}

        {feed.phase === "loading" ? <p role="status" className="mt-7 text-act-sm text-text-faint">正在读取…</p> : null}
        {feed.phase === "unavailable" ? (
          <div role="alert" className="mt-7 flex items-center gap-3 text-act-sm text-text-muted">
            <span>{feed.message}</span>
            <Button variant="secondary" size="xs" onClick={refresh}>重试</Button>
          </div>
        ) : null}

        {feed.phase === "ready" && inHistory ? (
          <EvolutionHistory state={history} now={now} filtered={agentId !== undefined} onReload={reloadHistory} onOpenSession={onOpenSession} resolveSessionTitle={resolveSessionTitle} />
        ) : null}

        {feed.phase === "ready" && !inHistory ? (
          <>
            <EvolutionRunCard overview={feed.overview} now={now} onChanged={refresh} />
            {rows.length > 0 ? (
              <EvolutionPending
                rows={rows}
                resident={feed.overview.resident}
                detailVersion={detailVersion}
                onDecide={(edit, index, decision, reason, agentName) => queue.decide({ id: edit.id, title: edit.title, decision, reason, agentName, index, effective: effectiveById.current.get(edit.id) })}
                onUndo={queue.undo}
                onRetry={queue.retry}
                onOpenSession={onOpenSession}
                onDetailLoaded={onDetailLoaded}
              />
            ) : (
              <div className="mt-20 text-center">
                <div className="text-act-base text-text-main">{agentId ? "这个 Agent 没有等你决定的修改。" : "没有要你决定的修改"}</div>
                {agentId ? null : <div className="mt-1 text-act-sm text-text-faint">Harness 工程师提出修改后，会先评估，再放到这里。</div>}
              </div>
            )}
            <EvolutionProcessing edits={processing} onChanged={refresh} />
          </>
        ) : null}
      </div>
      {settingsOpen ? <EvolutionSettingsDialog onClose={() => setSettingsOpen(false)} /> : null}
    </main>
  );
}
