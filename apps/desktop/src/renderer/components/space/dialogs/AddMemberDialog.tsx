import { useState } from "react";
import type { AgentRecord } from "@actspace/shared";
import { addSpaceMember } from "../../../api/spaces";
import { describeFailure } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "../../ui/Dialog";
import { AgentAvatar } from "../avatar/AgentAvatar";
import { useRoster } from "../model/use-roster";
import { LoadFailure, LoadingNote } from "../roster/LoadNotice";
import { notifySpace } from "../toast/space-toast";
import { DIALOG_TEXT_CLASS, DIALOG_TITLE_CLASS, guardedOpenChange } from "./dialog-parts";

const ROW_CLASS = "h-auto w-full min-w-0 justify-start gap-2.5 px-2.5 py-2 text-left font-normal";
const ROW_ON_CLASS = "border-text-main bg-selected enabled:hover:bg-selected";

function CandidateList({ candidates, selected, onToggle, disabled }: {
  candidates: readonly AgentRecord[];
  selected: readonly string[];
  onToggle: (id: string) => void;
  disabled: boolean;
}) {
  return (
    <ul className="flex flex-col gap-1.5" aria-label="名册里的 Agent">
      {candidates.map((agent) => {
        const on = selected.includes(agent.id);
        return (
          <li key={agent.id}>
            <Button variant="secondary" size="sm" aria-pressed={on} disabled={disabled} onClick={() => onToggle(agent.id)}
              className={`${ROW_CLASS} ${on ? ROW_ON_CLASS : ""}`}>
              <AgentAvatar id={agent.id} avatar={agent.avatar} size={22} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-act-sm font-medium text-text-main">{agent.name}</span>
                {agent.description ? <span className="block truncate text-act-xs text-text-faint">{agent.description}</span> : null}
              </span>
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

function AddMemberBody({ spaceId, memberAgentIds, pending, setPending, onOpenChange }: {
  spaceId: string;
  memberAgentIds: readonly string[];
  pending: boolean;
  setPending: (pending: boolean) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const roster = useRoster();
  const [selected, setSelected] = useState<readonly string[]>([]);
  // 本次已经加成功的：成员列表的推送可能还没到，先在这里排除，免得重复加。
  const [added, setAdded] = useState<readonly string[]>([]);
  const [failures, setFailures] = useState<readonly string[]>([]);

  const candidates = roster.agents.filter((agent) => !memberAgentIds.includes(agent.id) && !added.includes(agent.id));
  const chosen = selected.filter((id) => candidates.some((agent) => agent.id === id));
  const toggle = (id: string) => setSelected((previous) => (previous.includes(id) ? previous.filter((value) => value !== id) : [...previous, id]));

  const submit = async () => {
    if (pending || chosen.length === 0) return;
    setPending(true);
    setFailures([]);
    const done: string[] = [];
    const failed: string[] = [];
    for (const id of chosen) {
      const agent = candidates.find((candidate) => candidate.id === id);
      try {
        await addSpaceMember(spaceId, id);
        done.push(id);
      } catch (failure) {
        failed.push(`「${agent?.name ?? id}」没加进来：${describeFailure(failure, "请稍后重试。")}`);
      }
    }
    if (done.length > 0) {
      notifySpace(`加了 ${done.length} 个成员`);
      setAdded((previous) => [...previous, ...done]);
      setSelected((previous) => previous.filter((id) => !done.includes(id)));
    }
    setPending(false);
    if (failed.length === 0) onOpenChange(false);
    else setFailures(failed);
  };

  let content;
  if (roster.status === "loading") content = <LoadingNote />;
  else if (roster.status === "error") content = <LoadFailure message={roster.message ?? "请稍后重试。"} onRetry={roster.retry} />;
  else if (candidates.length === 0) content = <p className="text-act-sm text-text-faint">名册里的人都在这个 Space 里了。</p>;
  else content = <CandidateList candidates={candidates} selected={chosen} onToggle={toggle} disabled={pending} />;

  return (
    <>
      <div className="mt-3 max-h-[320px] overflow-y-auto">{content}</div>
      {failures.length > 0 ? (
        <div role="alert" className="mt-3 flex flex-col gap-0.5 text-act-xs leading-relaxed text-on-danger">
          {failures.map((line) => <p key={line}>{line}</p>)}
        </div>
      ) : null}
      <DialogFooter className="mt-6">
        <Button variant="secondary" size="md" onClick={() => onOpenChange(false)} disabled={pending}>取消</Button>
        <Button variant="primary" size="md" busy={pending} disabled={pending || chosen.length === 0} onClick={() => void submit()}>加进来</Button>
      </DialogFooter>
    </>
  );
}

/** 加成员弹窗（规范 10.3）：从名册里选还不在这个 Space 的 Agent，可多选，逐个加。 */
export function AddMemberDialog({ open, onOpenChange, spaceId, memberAgentIds }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  spaceId: string;
  memberAgentIds: readonly string[];
}) {
  const [pending, setPending] = useState(false);
  const guarded = guardedOpenChange(pending, onOpenChange);
  return (
    <Dialog open={open} onOpenChange={guarded}>
      <DialogContent size="md" withDescription closeOnOutsideClick={false} className="p-5">
        <DialogTitle className={DIALOG_TITLE_CLASS}>加成员</DialogTitle>
        <DialogDescription className={`mt-1 ${DIALOG_TEXT_CLASS}`}>从名册里选，可以多选。</DialogDescription>
        <AddMemberBody spaceId={spaceId} memberAgentIds={memberAgentIds} pending={pending} setPending={setPending} onOpenChange={guarded} />
      </DialogContent>
    </Dialog>
  );
}
