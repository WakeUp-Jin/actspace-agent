import { useState, type ReactNode } from "react";
import type { AgentRecord } from "@actspace/shared";
import { addSpaceMember } from "../../../api/spaces";
import { describeFailure } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "../../ui/Dialog";
import { AgentAvatar } from "../avatar/AgentAvatar";
import { useRoster } from "../model/use-roster";
import { LoadFailure, LoadingNote } from "../roster/LoadNotice";
import { ServerTag } from "../roster/ServerTag";
import { TemporaryTag } from "../roster/TemporaryTag";
import { engineOfAgent } from "../roster/engine-agent";
import { isServerAgent, serverPlaceText, toolCountText, useServerAgentView } from "../roster/server-agent";
import { notifySpace } from "../toast/space-toast";
import { DIALOG_TITLE_CLASS, guardedOpenChange } from "./dialog-parts";
import { cn } from "../../ui/cn";

const ROW_CLASS = "h-auto w-full min-w-0 justify-start gap-2.5 px-2.5 py-2 text-left font-normal";
const ROW_ON_CLASS = "border-text-main bg-selected enabled:hover:bg-selected";

type RowProps = { agent: AgentRecord; on: boolean; already: boolean; disabled: boolean; onToggle: (id: string) => void };

/** 加成员弹窗里的一行：头像、名字（带「临时」「服务器」标记）、一行说明、行尾标记；已经在 Space 里的灰着不能选。 */
function CandidateRow({ agent, on, already, disabled, onToggle, tag, description, tail }: RowProps & {
  tag: ReactNode;
  description: string | null;
  tail?: ReactNode;
}) {
  return (
    <li>
      <Button variant="secondary" size="sm" aria-pressed={on} disabled={disabled || already} onClick={() => onToggle(agent.id)}
        className={cn(ROW_CLASS, on && ROW_ON_CLASS)}>
        <AgentAvatar id={agent.id} avatar={agent.avatar} size={22} />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-act-sm font-medium text-text-main">{agent.name}</span>
            {tag}
          </span>
          {description ? <span className="block truncate text-act-xs text-text-faint">{description}</span> : null}
        </span>
        {tail}
        {already ? <span className="shrink-0 text-act-xs text-text-faint">已在这个 Space</span> : null}
      </Button>
    </li>
  );
}

/** 服务器的行：说明写「在 <服务器名> 上」（手写工具数）；手的行尾在「服务器」之外再加一个「手」。 */
function ServerCandidateRow(props: RowProps) {
  const view = useServerAgentView(props.agent);
  const hand = view.role === "hand";
  return (
    <CandidateRow
      {...props} tag={<ServerTag />} description={hand ? toolCountText(view.toolCount) : serverPlaceText(view)}
      tail={hand ? <span data-server-hand className="inline-flex h-5 shrink-0 items-center rounded-act-xs bg-surface-subtle px-1.75 text-act-xs text-text-muted">手</span> : null}
    />
  );
}

function CandidateList({ candidates, inSpace, selected, onToggle, disabled }: {
  candidates: readonly AgentRecord[];
  /** 已经在这个 Space 里的：灰着，标「已在这个 Space」，不能选。 */
  inSpace: ReadonlySet<string>;
  selected: readonly string[];
  onToggle: (id: string) => void;
  disabled: boolean;
}) {
  return (
    <ul className="flex flex-col gap-1.5" aria-label="名册里的 Agent">
      {candidates.map((agent) => {
        const row = { agent, on: selected.includes(agent.id), already: inSpace.has(agent.id), disabled, onToggle };
        if (isServerAgent(agent)) return <ServerCandidateRow key={agent.id} {...row} />;
        const engine = engineOfAgent(agent);
        return <CandidateRow key={agent.id} {...row} tag={engine ? <TemporaryTag /> : null} description={!engine && agent.description ? agent.description : null} />;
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

  const inSpace = new Set([...memberAgentIds, ...added]);
  // 名册里的 Agent 都列出来，已经在 Space 里的灰着；能选的是还没加的。
  const candidates = roster.agents.filter((agent) => !inSpace.has(agent.id));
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
  else content = <CandidateList candidates={roster.agents} inSpace={inSpace} selected={chosen} onToggle={toggle} disabled={pending} />;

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
      <DialogContent size="md" closeOnOutsideClick={false} className="p-5">
        <DialogTitle className={DIALOG_TITLE_CLASS}>加成员</DialogTitle>
        <AddMemberBody spaceId={spaceId} memberAgentIds={memberAgentIds} pending={pending} setPending={setPending} onOpenChange={guarded} />
      </DialogContent>
    </Dialog>
  );
}
