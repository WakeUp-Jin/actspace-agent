import { useState } from "react";
import { TriangleExclamationPoint } from "lucide-react";
import type { EvolutionOverview } from "@actspace/shared";
import { Button } from "../ui/Button";
import { cn } from "../ui/cn";
import { harnessEvolutionApi } from "../../api/harness-evolution";
import { friendlyError, reminderViews, residentView, runCardView } from "./evolution-model";
import { RunningText } from "./evolution-ui";

/**
 * 运行卡片：Harness 工程师现在的状态，右边是「立即运行」或「停止」（V2-03 §3.2）。
 * 四种状态：从没运行过、空闲（上次运行时间）、运行中（扫光）、上次失败。
 */
export function EvolutionRunCard({ overview, now, onChanged }: { overview: EvolutionOverview; now: Date; onChanged: () => void }) {
  const view = runCardView(overview, now);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const resident = residentView(overview.resident);
  const reminders = reminderViews(overview.contextWarnings);

  const act = async () => {
    setBusy(true);
    setMessage(null);
    try {
      if (view.action === "stop") await harnessEvolutionApi.stop();
      else {
        const result = await harnessEvolutionApi.runNow();
        if (!result.started) setMessage({ text: result.message, error: false });
      }
      onChanged();
    } catch (error) {
      setMessage({ text: friendlyError(error, view.action === "stop" ? "停止失败，请重试。" : "没能开始运行，请重试。"), error: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Harness 工程师" className="mt-6">
      <div className="overflow-hidden rounded-act-group border border-line bg-surface">
        <div className="flex items-center gap-3 px-4 py-3.5">
          <div className="flex min-w-0 flex-1 items-center gap-2.5 text-act-md">
            <span className="font-medium text-text-main">Harness 工程师</span>
            {view.kind === "running" ? (
              <>
                <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
                <RunningText text={view.text} />
              </>
            ) : (
              <span className={view.kind === "failed" ? "truncate text-danger" : "truncate text-text-muted"}>{view.text}</span>
            )}
          </div>
          <Button variant="secondary" shape="pill" busy={busy} disabled={busy} onClick={() => void act()}>
            {view.action === "stop" ? "停止" : "立即运行"}
          </Button>
        </div>
        {resident ? (
          <div className="flex items-center gap-3 border-t border-line/60 px-4 py-2.5 text-act-xs text-text-muted">
            <span className="shrink-0 text-text-faint">常驻文本</span>
            {resident.net ? <span className="flex-1" /> : (
              <span role="img" aria-label={`常驻文本已用 ${Math.round(resident.percent)}%`} className="h-1.5 min-w-10 flex-1 overflow-hidden rounded-act-pill bg-selected">
                <span className={cn("block h-full rounded-act-pill", resident.hot ? "bg-warning" : "bg-text-main")} style={{ width: `${resident.percent}%` }} />
              </span>
            )}
            <span className="shrink-0 tabular-nums">{resident.text}</span>
          </div>
        ) : null}
        {reminders.length > 0 ? (
          <div className="flex flex-col gap-1.5 border-t border-line/60 px-4 py-2.5 text-act-xs">
            {reminders.map((reminder) => (
              <div key={reminder.key} className="flex items-start gap-1.5 text-on-warning">
                <TriangleExclamationPoint size={13} aria-hidden="true" className="mt-0.5 shrink-0" />
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {reminder.entryId ? <span className="font-mono">{reminder.entryId}</span> : null}
                  {reminder.entryId ? " " : null}{reminder.message}
                  {reminder.bundle ? <span className="text-text-faint"> · {reminder.bundle}</span> : null}
                </span>
              </div>
            ))}
            <span className="text-text-faint">下次运行时，Harness 工程师会处理这些提醒。</span>
          </div>
        ) : null}
      </div>
      {message ? <p role={message.error ? "alert" : "status"} className={message.error ? "mt-2 px-1 text-act-xs text-danger" : "mt-2 px-1 text-act-xs text-text-muted"}>{message.text}</p> : null}
      {!message && view.kind === "failed" && overview.lastRunError ? (
        <p title={overview.lastRunError} className="mt-2 truncate px-1 text-act-xs text-text-muted">原因：{overview.lastRunError}</p>
      ) : null}
    </section>
  );
}
