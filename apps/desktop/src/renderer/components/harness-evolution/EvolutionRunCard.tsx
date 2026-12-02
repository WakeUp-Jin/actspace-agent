import { useState } from "react";
import type { EvolutionOverview } from "@actspace/shared";
import { Button } from "../ui/Button";
import { harnessEvolutionApi } from "../../api/harness-evolution";
import { friendlyError, runCardView } from "./evolution-model";
import { RunningText } from "./evolution-ui";

/**
 * 运行卡片：Harness 工程师现在的状态，右边是「立即运行」或「停止」（V2-03 §3.2）。
 * 四种状态：从没运行过、空闲（上次运行时间）、运行中（扫光）、上次失败。
 */
export function EvolutionRunCard({ overview, now, onChanged }: { overview: EvolutionOverview; now: Date; onChanged: () => void }) {
  const view = runCardView(overview, now);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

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
      <div className="flex items-center gap-3 rounded-act-group border border-line bg-surface px-4 py-3.5">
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
      {message ? <p role={message.error ? "alert" : "status"} className={message.error ? "mt-2 px-1 text-act-xs text-danger" : "mt-2 px-1 text-act-xs text-text-muted"}>{message.text}</p> : null}
      {!message && view.kind === "failed" && overview.lastRunError ? (
        <p title={overview.lastRunError} className="mt-2 truncate px-1 text-act-xs text-text-muted">原因：{overview.lastRunError}</p>
      ) : null}
    </section>
  );
}
