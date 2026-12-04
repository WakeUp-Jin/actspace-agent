import { useState, type FormEvent } from "react";
import { createSpace } from "../../../api/spaces";
import { describeFailure } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "../../ui/Dialog";
import { AgentAvatar } from "../avatar/AgentAvatar";
import { useRoster } from "../model/use-roster";
import { useSpaceList } from "../model/use-space-list";
import { FieldInput, FieldTextarea, FormError, FormField } from "../roster/FormField";
import { LoadFailure, LoadingNote } from "../roster/LoadNotice";
import { notifySpace } from "../toast/space-toast";
import { DIALOG_TITLE_CLASS, guardedOpenChange } from "./dialog-parts";

/** 工作目录留空时回落的值（规范第 4 节）。 */
export const DEFAULT_WORK_DIR = "new-project";
const AVATAR_COUNT = 6;

/** 头像序号按已有 Space 数在 1..6 里循环。 */
export function nextSpaceAvatar(existingCount: number): number {
  return (Math.max(0, existingCount) % AVATAR_COUNT) + 1;
}

const HINT_CLASS = "font-normal text-text-faint";
const PICK_CLASS = "h-[30px] gap-1.5 pl-1 pr-2.5 text-act-xs font-normal";
const PICK_ON_CLASS = "border-text-main bg-selected enabled:hover:bg-selected";

function MembersPicker({ selected, onToggle, disabled }: { selected: readonly string[]; onToggle: (id: string) => void; disabled: boolean }) {
  const roster = useRoster();
  if (roster.status === "loading") return <LoadingNote />;
  if (roster.status === "error") return <LoadFailure message={roster.message ?? "请稍后重试。"} onRetry={roster.retry} />;
  if (roster.agents.length === 0) return <p className="text-act-sm text-text-faint">名册里还没有 Agent，可以先不选。</p>;
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="成员">
      {roster.agents.map((agent) => {
        const on = selected.includes(agent.id);
        return (
          <Button key={agent.id} variant="secondary" size="sm" aria-pressed={on} disabled={disabled} onClick={() => onToggle(agent.id)} className={`${PICK_CLASS} ${on ? PICK_ON_CLASS : ""}`}>
            <AgentAvatar id={agent.id} avatar={agent.avatar} size={22} />
            {agent.name}
          </Button>
        );
      })}
    </div>
  );
}

function NewSpaceForm({ pending, setPending, onOpenChange, onCreated }: {
  pending: boolean;
  setPending: (pending: boolean) => void;
  onOpenChange: (open: boolean) => void;
  onCreated: (spaceId: string) => void;
}) {
  const spaces = useSpaceList();
  const [name, setName] = useState("");
  const [instructions, setInstructions] = useState("");
  const [workDir, setWorkDir] = useState(DEFAULT_WORK_DIR);
  const [crew, setCrew] = useState<readonly string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const trimmedName = name.trim();
  const toggle = (id: string) => setCrew((previous) => (previous.includes(id) ? previous.filter((value) => value !== id) : [...previous, id]));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!trimmedName || pending) return;
    setPending(true);
    setError(null);
    try {
      const detail = await createSpace({
        name: trimmedName,
        instructions: instructions.trim(),
        workDir: workDir.trim() || DEFAULT_WORK_DIR,
        avatar: nextSpaceAvatar(spaces.spaces.length),
        memberAgentIds: crew,
      });
      notifySpace(`建好了「${detail.space.name}」`);
      setPending(false);
      onOpenChange(false);
      onCreated(detail.space.id);
    } catch (failure) {
      setError(describeFailure(failure, "没建成，请稍后重试。"));
      setPending(false);
    }
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
      <FormField label="名字" required htmlFor="new-space-name">
        <FieldInput id="new-space-name" autoFocus value={name} placeholder="例如：官网改版" disabled={pending} onChange={(event) => setName(event.target.value)} />
      </FormField>
      <FormField label={<>说明 <span className={HINT_CLASS}>可以空着</span></>} htmlFor="new-space-instructions">
        <FieldTextarea id="new-space-instructions" rows={2} value={instructions} placeholder="给所有成员看的一段话" disabled={pending} onChange={(event) => setInstructions(event.target.value)} />
      </FormField>
      <FormField label={<>工作目录 <span className={HINT_CLASS}>一个</span></>} htmlFor="new-space-workdir">
        <FieldInput id="new-space-workdir" value={workDir} placeholder={DEFAULT_WORK_DIR} disabled={pending} onChange={(event) => setWorkDir(event.target.value)} />
      </FormField>
      <FormField label={<>成员 <span className={HINT_CLASS}>从名册选，可以不选</span></>}>
        <MembersPicker selected={crew} onToggle={toggle} disabled={pending} />
      </FormField>
      <FormError message={error} />
      <DialogFooter className="mt-1">
        <Button variant="secondary" size="md" onClick={() => onOpenChange(false)} disabled={pending}>取消</Button>
        <Button type="submit" variant="primary" size="md" busy={pending} disabled={!trimmedName || pending}>建好并进入</Button>
      </DialogFooter>
    </form>
  );
}

/** 新建 Space（规范第 4 节）：名字必填、说明、工作目录、成员多选。建好后 toast 并通知 `onCreated`。 */
export function NewSpaceDialog({ open, onOpenChange, onCreated }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (spaceId: string) => void;
}) {
  const [pending, setPending] = useState(false);
  const guarded = guardedOpenChange(pending, onOpenChange);
  return (
    <Dialog open={open} onOpenChange={guarded}>
      <DialogContent size="lg" closeOnOutsideClick={false} className="flex max-h-[calc(100vh_-_64px)] flex-col gap-4 overflow-y-auto p-5">
        <DialogTitle className={DIALOG_TITLE_CLASS}>新建 Space</DialogTitle>
        <NewSpaceForm pending={pending} setPending={setPending} onOpenChange={guarded} onCreated={onCreated} />
      </DialogContent>
    </Dialog>
  );
}
