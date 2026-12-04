import { useState } from "react";
import type { AgentRecord } from "@actspace/shared";
import { promoteAgent } from "../../../api/agents";
import { describeFailure } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "../../ui/Dialog";
import { FieldInput, FormError, FormField } from "./FormField";
import { GrowOverlay } from "./GrowOverlay";

/** 「留下它」弹窗的三种来源，描述不同（界面规范第 8 节）。 */
export type KeepAgentSource = "space" | "session" | "evolved";

const DESCRIPTION: Record<KeepAgentSource, string> = {
  space: "留下后进名册，别的 Space 和一对一对话里都能找它。",
  session: "它现在只属于这条会话。留下后进名册，变成全局的，别的会话和 Space 里都能找它。",
  evolved: "这条会话长成了一个 Agent。给它起个名字，留在名册里。",
};

/**
 * 「留下它」：给局部 Agent 起个名字（默认当前名），确认后 `agents.promote` 变成全局，再播「长出」动画。
 * 重名不拦；名字空时「留下」置灰。`onKept` 在后端确认后立刻调用（卡片、横幅马上变成「已留下」），动画结束后才关弹窗。
 */
export function KeepAgentDialog({ agent, source, onClose, onKept }: {
  agent: Pick<AgentRecord, "id" | "name" | "avatar">;
  source: KeepAgentSource;
  onClose: () => void;
  onKept?: (saved: AgentRecord) => void;
}) {
  const [name, setName] = useState(agent.name);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [grown, setGrown] = useState<AgentRecord | null>(null);
  const trimmed = name.trim();

  const keep = async () => {
    if (!trimmed || pending) return;
    setPending(true);
    setError(null);
    try {
      const saved = await promoteAgent(agent.id, trimmed);
      setGrown(saved);
      onKept?.(saved);
    } catch (failure) {
      setError(describeFailure(failure, "留下失败，请稍后重试。"));
      setPending(false);
    }
  };

  if (grown) return <GrowOverlay agentId={grown.id} name={grown.name} avatar={grown.avatar} onDone={onClose} />;
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending) onClose(); }}>
      <DialogContent size="md" withDescription closeOnOutsideClick={false} className="p-5">
        <DialogTitle className="text-act-lg font-semibold text-text-main">留下它</DialogTitle>
        <DialogDescription className="mt-2 text-act-xs leading-relaxed text-text-muted">{DESCRIPTION[source]}</DialogDescription>
        <DialogBody className="mt-4 flex flex-col gap-3">
          <FormField label="名字" required htmlFor="keep-agent-name">
            <FieldInput
              id="keep-agent-name"
              value={name}
              maxLength={40}
              autoFocus
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void keep(); } }}
            />
          </FormField>
          <FormError message={error} />
        </DialogBody>
        <DialogFooter className="mt-6">
          <Button variant="secondary" size="md" onClick={onClose} disabled={pending}>再想想</Button>
          <Button variant="primary" size="md" onClick={() => void keep()} busy={pending} disabled={pending || !trimmed}>留下</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
