import { useEffect, useRef, useState } from "react";
import type { ContextResidentUsage, EvolutionEditDetail } from "@actspace/shared";
import type { PluginEditReview } from "@actspace/shared/runtime-v2";
import { Button } from "../ui/Button";
import { SegmentedControl } from "../settings/SettingsPrimitives";
import { UnifiedDiffLines } from "../messages/FileDiffBlock";
import { harnessEvolutionApi } from "../../api/harness-evolution";
import { ContextChangeEntries } from "../context-changes/ContextChangeEntries";
import { filesBesidesContext, residentAfterText, residentDeltaText } from "../context-changes/context-change-model";
import { barPercent, EFFECTIVE_TEXT, evaluationView, friendlyError, REPLAY_FOOTNOTE, replayOf, replayView, taskTone, type ReplaySessionView, type ReplayVerdictTone } from "./evolution-model";
import { DisclosureButton, LinkButton } from "./evolution-ui";
import { cn } from "../ui/cn";

type DetailTab = "basis" | "evaluation" | "replay" | "changes";
const TABS = [
  { value: "basis", label: "依据" },
  { value: "evaluation", label: "评估" },
  { value: "replay", label: "回放" },
  { value: "changes", label: "改了什么" },
] as const satisfies readonly { value: DetailTab; label: string }[];
/** 「回放」标签只在这条修改有回放结果（跑了、跳过或出错）时出现。 */
const tabsFor = (hasReplay: boolean) => TABS.filter((tab) => hasReplay || tab.value !== "replay");

type DetailState =
  | { readonly phase: "loading" }
  | { readonly phase: "error"; readonly message: string }
  | { readonly phase: "ready"; readonly detail: EvolutionEditDetail | null };

/** 展开一条修改后的三个标签页：依据、评估、改了什么（V2-03 §3.4）。展开时才向 Host 取详情。 */
export function EvolutionDetail({
  editId,
  refreshKey,
  resident,
  onOpenSession,
  onLoaded,
}: {
  editId: string;
  /** 变了就重新取一次（Host 推来这条修改变了的通知）。 */
  refreshKey: number;
  /** 现在的常驻用量，「改了什么」里算「批准后」。 */
  resident?: ContextResidentUsage;
  onOpenSession?: (sessionId: string) => void;
  onLoaded?: (detail: EvolutionEditDetail) => void;
}) {
  const [tab, setTab] = useState<DetailTab>("basis");
  const [state, setState] = useState<DetailState>({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);
  // onLoaded 只是把结果记到页面上，不该让详情重取，所以放进 ref。
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;

  useEffect(() => {
    let canceled = false;
    void harnessEvolutionApi.getEdit(editId).then(
      (detail) => {
        if (canceled) return;
        setState({ phase: "ready", detail });
        if (detail) onLoadedRef.current?.(detail);
      },
      (error: unknown) => { if (!canceled) setState({ phase: "error", message: friendlyError(error, "读取详情失败。") }); },
    );
    return () => { canceled = true; };
  }, [editId, refreshKey, attempt]);

  if (state.phase === "loading") return <p role="status" className="mt-3.5 text-act-sm text-text-faint">正在读取…</p>;
  if (state.phase === "error") {
    return (
      <div role="alert" className="mt-3.5 flex items-center gap-3 text-act-sm text-danger">
        <span>{state.message}</span>
        <Button variant="secondary" size="xs" onClick={() => { setState({ phase: "loading" }); setAttempt((value) => value + 1); }}>重试</Button>
      </div>
    );
  }
  const review = state.detail?.review;
  const idPrefix = `evolution-${editId}`;
  const tabs = tabsFor(review !== undefined && replayOf(review) !== undefined);
  const shownTab = tabs.some((item) => item.value === tab) ? tab : "basis";
  return (
    <div className="mt-3.5">
      <SegmentedControl<DetailTab> semantics="tabs" size="sm" value={shownTab} options={tabs} onChange={setTab} ariaLabel="修改详情" idPrefix={idPrefix} />
      <div role="tabpanel" aria-labelledby={`${idPrefix}-tab-${shownTab}`} className="pt-3.5 text-act-sm leading-normal">
        {!review ? (
          <p className="text-text-muted">还没有审阅内容。评估完成后，这里会有依据、评估结果和改动。</p>
        ) : shownTab === "basis" ? (
          <BasisPane review={review} onOpenSession={onOpenSession} />
        ) : shownTab === "evaluation" ? (
          <EvaluationPane review={review} />
        ) : shownTab === "replay" ? (
          <ReplayPane review={review} onOpenSession={onOpenSession} />
        ) : (
          <ChangesPane review={review} resident={resident} editId={editId} />
        )}
      </div>
    </div>
  );
}

function BasisPane({ review, onOpenSession }: { review: PluginEditReview; onOpenSession?: (sessionId: string) => void }) {
  const evidence = review.evidence ?? [];
  if (evidence.length === 0) return <p className="text-text-muted">这条修改没有记录依据。</p>;
  return (
    <ul className="m-0 flex list-disc flex-col gap-1 pl-4 text-text-muted marker:text-text-faint">
      {evidence.map((item, index) => (
        <li key={`${index}-${item.text}`}>
          {item.sessionId && onOpenSession ? (
            <LinkButton size="sm" onClick={() => onOpenSession(item.sessionId!)}>{item.text}</LinkButton>
          ) : item.text}
        </li>
      ))}
    </ul>
  );
}

function EvaluationPane({ review }: { review: PluginEditReview }) {
  const [tasksOpen, setTasksOpen] = useState(false);
  const view = evaluationView(review.evaluation);
  if (view.kind === "none") return <p className="text-text-muted">还没有评估结果。</p>;
  if (view.kind === "unsupported") return <p className="text-text-muted">{view.message}</p>;
  if (view.kind === "not-evaluated") {
    return (
      <div className="flex flex-col gap-1.5">
        <div className="text-on-warning">{view.headline}</div>
        <p className="m-0 text-text-muted">{view.message}</p>
        {view.logPath ? <p className="m-0 break-all font-mono text-act-xs text-text-faint">日志：{view.logPath}</p> : null}
      </div>
    );
  }
  const { report, tone, headline, scope } = view;
  return (
    <div>
      <div className={cn("mb-3", tone === "ok" ? "text-success" : tone === "danger" ? "text-danger" : "text-text-main")}>
        {headline}
        <span className="text-act-xs text-text-faint"> · {scope}</span>
      </div>
      <div className="grid max-w-[440px] grid-cols-[64px_1fr_56px] items-center gap-x-3 gap-y-2">
        <Bar label="现在" correct={report.current.correctTrials} total={report.current.totalTrials} />
        <Bar label="改了以后" correct={report.candidate.correctTrials} total={report.candidate.totalTrials} candidate />
      </div>
      {report.tasks.length > 0 ? (
        <div className="mt-2.5">
          <DisclosureButton expanded={tasksOpen} onClick={() => setTasksOpen((value) => !value)}>每道题</DisclosureButton>
          {tasksOpen ? (
            <div className="mt-2.5 grid max-w-[440px] grid-cols-[1fr_auto_auto] gap-x-5 gap-y-1 text-act-xs text-text-muted">
              <span className="text-text-faint">题</span>
              <span className="text-text-faint">现在</span>
              <span className="text-text-faint">改了以后</span>
              {report.tasks.map((task) => {
                const result = taskTone(task.current.correctTrials, task.candidate.correctTrials);
                return (
                  <TaskRow key={task.task} name={task.task} current={`${task.current.correctTrials} / ${task.trials}`} candidate={`${task.candidate.correctTrials} / ${task.trials}`} tone={result} />
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Bar({ label, correct, total, candidate }: { label: string; correct: number; total: number; candidate?: boolean }) {
  return (
    <>
      <span className="text-act-xs text-text-faint">{label}</span>
      <span className="h-1.5 overflow-hidden rounded-act-pill bg-selected" role="img" aria-label={`${label}做对 ${correct} / ${total} 次`}>
        <span className={cn("block h-full rounded-act-pill", candidate ? "bg-text-main" : "bg-line-strong")} style={{ width: `${barPercent(correct, total)}%` }} />
      </span>
      <span className="text-right text-act-xs tabular-nums text-text-muted">{correct} / {total}</span>
    </>
  );
}

function TaskRow({ name, current, candidate, tone }: { name: string; current: string; candidate: string; tone: "ok" | "danger" | "plain" }) {
  return (
    <>
      <span className="truncate font-mono text-act-xs">{name}</span>
      <span className="tabular-nums">{current}</span>
      <span className={cn("tabular-nums", tone === "ok" && "text-success", tone === "danger" && "text-danger")}>{candidate}</span>
    </>
  );
}

function diffCounts(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
  }
  return { added, removed };
}

const VERDICT_CLASS: Record<ReplayVerdictTone, string> = { ok: "text-success", plain: "text-text-muted", danger: "text-danger" };

/** 「回放」标签：用候选版本重放几个旧会话的第一条消息，匿名对比后的结论（V3-03）。只作参考，不影响批准。 */
function ReplayPane({ review, onOpenSession }: { review: PluginEditReview; onOpenSession?: (sessionId: string) => void }) {
  const view = replayView(replayOf(review));
  if (view.kind === "none") return <p className="text-text-muted">这条修改没有回放。</p>;
  if (view.kind === "not-replayed") return <p className={cn("m-0", view.tone === "danger" ? "text-danger" : "text-text-muted")}>{view.message}</p>;
  return (
    <div>
      <div className="text-text-main">会话回放<span className="text-act-xs text-text-faint"> · {view.summary}</span></div>
      <div className="mt-2 flex flex-col gap-3">
        {view.sessions.map((session) => <ReplaySession key={session.key} session={session} onOpenSession={onOpenSession} />)}
      </div>
      <p className="mb-0 mt-3 text-act-xs text-text-faint">{REPLAY_FOOTNOTE}</p>
    </div>
  );
}

function ReplaySession({ session, onOpenSession }: { session: ReplaySessionView; onOpenSession?: (sessionId: string) => void }) {
  return (
    <div className="flex flex-col gap-1" data-testid="replay-session">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className={cn("font-medium", VERDICT_CLASS[session.verdict.tone])}>{session.verdict.text}</span>
        {onOpenSession ? <LinkButton size="sm" onClick={() => onOpenSession(session.sessionId)}>{session.title}</LinkButton> : <span className="text-text-main">{session.title}</span>}
        {session.model ? <span className="text-act-xs text-text-faint">用 {session.model}</span> : null}
      </div>
      <p className="m-0 text-text-muted">{session.reason}</p>
      {session.workspaceNote ? <p className="m-0 text-act-xs text-text-faint">{session.workspaceNote}</p> : null}
      {session.tracePaths ? (
        <div className="flex flex-wrap gap-x-3 gap-y-0.5">
          <CopyPathButton label="复制现在的轨迹路径" path={session.tracePaths.current} />
          <CopyPathButton label="复制改了以后的轨迹路径" path={session.tracePaths.candidate} />
        </div>
      ) : null}
    </div>
  );
}

/** 轨迹文件在 Harbor 的目录里，不在任何工作区，应用里没有打开它的入口，先给路径。 */
function CopyPathButton({ label, path }: { label: string; path: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <LinkButton
      title={path}
      onClick={() => {
        void Promise.resolve(navigator.clipboard?.writeText(path)).then(() => setCopied(true), () => setCopied(false));
      }}
    >
      {copied ? "已复制" : label}
    </LinkButton>
  );
}

function ChangesPane({ review, resident, editId }: { review: PluginEditReview; resident?: ContextResidentUsage; editId: string }) {
  const [openFiles, setOpenFiles] = useState<ReadonlySet<string>>(new Set());
  const toggle = (path: string) => setOpenFiles((current) => {
    const next = new Set(current);
    if (!next.delete(path)) next.add(path);
    return next;
  });
  const contextChanges = review.changes?.context ?? [];
  const files = filesBesidesContext(review.files, contextChanges);
  return (
    <div>
      <div className="grid grid-cols-[56px_1fr] gap-x-3 gap-y-1 text-text-muted">
        <span className="text-text-faint">改动</span>
        <span className="flex flex-col gap-0.5">{review.summary.length > 0 ? review.summary.map((line) => <span key={line}>{line}</span>) : <span>{review.purpose}</span>}</span>
        <span className="text-text-faint">生效</span>
        <span>{EFFECTIVE_TEXT[review.effective]}</span>
      </div>
      {contextChanges.length > 0 ? (
        <div className="mt-3" data-testid="context-changes">
          <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-text-muted">
            <span>上下文改动<span className="text-text-faint"> · {contextChanges.length} 个文本条目</span></span>
            <span className="text-act-xs tabular-nums text-text-faint">{[residentDeltaText(contextChanges), residentAfterText(contextChanges, resident)].filter(Boolean).join(" · ")}</span>
          </div>
          <ContextChangeEntries changes={contextChanges} keyPrefix={`evolution-${editId}`} />
        </div>
      ) : null}
      <div className="mt-2.5 flex flex-col">
        {files.map((file) => {
          const open = openFiles.has(file.path);
          const { added, removed } = diffCounts(file.diff);
          return (
            <div key={file.path}>
              <DisclosureButton variant="file" expanded={open} onClick={() => toggle(file.path)}>
                <span className="min-w-0 flex-1 truncate text-left">{file.path}</span>
                <span className="shrink-0 text-text-faint">+{added} −{removed}</span>
              </DisclosureButton>
              {open ? (
                <div className="mb-2 ml-4 mt-1 max-h-[360px] overflow-auto rounded-act-md border border-line bg-surface">
                  <UnifiedDiffLines diff={file.diff} keyPrefix={`evolution-${file.path}`} />
                  {file.truncated ? <p className="m-0 px-2.5 pb-2 text-act-xs text-text-faint">改动太长，只显示了前面一部分。</p> : null}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
