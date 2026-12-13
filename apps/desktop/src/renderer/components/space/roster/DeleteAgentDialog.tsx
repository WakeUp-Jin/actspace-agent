import { useState } from "react";
import type { AgentRecord } from "@actspace/shared";
import { deleteAgent, previewDeleteAgent } from "../../../api/agents";
import { describeFailure, useAsyncLoad } from "../../../hooks/use-async-load";
import { markAgentDeleted } from "../model/use-roster";
import { Button } from "../../ui/Button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "../../ui/Dialog";
import { LoadFailure, LoadingNote } from "./LoadNotice";
import { FormError } from "./FormField";

/**
 * 删除 Agent 的确认（界面规范第 13 节）：先取删除前的影响预览，列出受影响的 Space 和会话；
 * 预览加载中按钮置灰；预览读不到时写原因，不让删；有运行、排队或待续的会话时说明并禁用（服务确认时仍会复查）。
 */
export function DeleteAgentDialog({ agent, onClose, onDeleted }: {
  agent: Pick<AgentRecord, "id" | "name">;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const { state, reload } = useAsyncLoad(() => previewDeleteAgent(agent.id), [agent.id]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setPending(true);
    setError(null);
    try {
      await deleteAgent(agent.id);
      markAgentDeleted(agent.id);
      onDeleted();
    } catch (failure) {
      setError(describeFailure(failure, "删除失败，请稍后重试。"));
      setPending(false);
    }
  };

  const lines: string[] = [];
  const busy = state.status === "ready" ? state.value.busySessionIds?.length ?? 0 : 0;
  if (state.status === "ready") {
    const { spaces, sessionCount } = state.value;
    if (busy > 0) lines.push(`它有 ${busy} 条会话正在运行、排队或等待续跑，要等它们结束才能删除。`);
    if (spaces.length > 0) lines.push(`它在 ${new Set(spaces.map((space) => space.spaceId)).size} 个 Space 里，工作记录会留着，只读。`);
    if (sessionCount > 0) lines.push(`它名下有 ${sessionCount} 条会话，会留着，只读。`);
    if (lines.length === 0) lines.push("名册里不再有它。");
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending) onClose(); }}>
      <DialogContent role="alertdialog" size="md" withDescription closeOnOutsideClick={false} className="p-5">
        <DialogTitle className="text-act-lg font-semibold text-text-main">{`删除「${agent.name}」`}</DialogTitle>
        <DialogDescription asChild>
          <div className="mt-2 text-act-xs leading-relaxed text-text-muted">
            {state.status === "loading" ? <LoadingNote /> : null}
            {state.status === "error" ? <LoadFailure message={state.message} onRetry={reload} /> : null}
            {state.status === "ready" ? (
              <>
                {lines.map((line) => <p key={line}>{line}</p>)}
                {state.value.spaces.length > 0 ? (
                  <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="受影响的 Space">
                    {state.value.spaces.map((space) => (
                      <li key={`${space.spaceId}:${space.sessionId}`} className="inline-flex h-5 items-center rounded-act-xs bg-surface-subtle px-1.75 text-act-xs text-text-muted">{space.spaceName}</li>
                    ))}
                  </ul>
                ) : null}
              </>
            ) : null}
          </div>
        </DialogDescription>
        <FormError message={error} />
        <DialogFooter className="mt-6">
          <Button variant="secondary" size="md" autoFocus onClick={onClose} disabled={pending}>取消</Button>
          <Button variant="danger-solid" size="md" onClick={() => void confirm()} busy={pending} disabled={pending || state.status !== "ready" || busy > 0}>删除</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
