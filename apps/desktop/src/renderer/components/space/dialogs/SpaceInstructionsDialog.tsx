import { useState, type FormEvent } from "react";
import type { SpaceRecord } from "@actspace/shared";
import { updateSpace } from "../../../api/spaces";
import { describeFailure } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "../../ui/Dialog";
import { FieldTextarea, FormError } from "../roster/FormField";
import { notifySpace } from "../toast/space-toast";
import { DIALOG_TEXT_CLASS, DIALOG_TITLE_CLASS, guardedOpenChange } from "./dialog-parts";

function InstructionsBody({ space, readOnly, pending, setPending, onOpenChange }: {
  space: SpaceRecord;
  readOnly: boolean;
  pending: boolean;
  setPending: (pending: boolean) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(space.instructions);
  const [error, setError] = useState<string | null>(null);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await updateSpace(space.id, { instructions: draft.trim() });
      notifySpace("说明已保存");
      setPending(false);
      onOpenChange(false);
    } catch (failure) {
      setError(describeFailure(failure, "没保存成功，请稍后重试。"));
      setPending(false);
    }
  };

  if (!editing || readOnly) {
    const text = space.instructions.trim();
    return (
      <>
        <div className="mt-3 max-h-[320px] overflow-y-auto">
          {text
            ? <p className="whitespace-pre-wrap break-words text-act-sm leading-relaxed text-text-main">{text}</p>
            : <p className="text-act-sm text-text-faint">还没写说明。</p>}
        </div>
        <DialogFooter className="mt-6">
          <Button variant="secondary" size="md" onClick={() => onOpenChange(false)}>关闭</Button>
          {readOnly ? null : <Button variant="primary" size="md" autoFocus onClick={() => { setDraft(space.instructions); setEditing(true); }}>编辑</Button>}
        </DialogFooter>
      </>
    );
  }
  return (
    <form onSubmit={(event) => void save(event)}>
      <FieldTextarea
        autoFocus
        rows={6}
        aria-label="说明"
        className="mt-3"
        value={draft}
        placeholder="例如：改价格表结构前，先问我。"
        disabled={pending}
        onChange={(event) => setDraft(event.target.value)}
        // 多行输入：回车换行，Cmd/Ctrl+回车保存。
        onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) event.currentTarget.form?.requestSubmit(); }}
      />
      <div className="mt-2"><FormError message={error} /></div>
      <DialogFooter className="mt-6">
        <Button variant="secondary" size="md" disabled={pending} onClick={() => { setEditing(false); setError(null); }}>取消</Button>
        <Button type="submit" variant="primary" size="md" busy={pending} disabled={pending}>保存</Button>
      </DialogFooter>
    </form>
  );
}

/** Space 说明弹窗（规范第 5 节）：查看态、编辑态；已归档只读，没有「编辑」。 */
export function SpaceInstructionsDialog({ open, onOpenChange, space, readOnly }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  space: SpaceRecord;
  readOnly: boolean;
}) {
  const [pending, setPending] = useState(false);
  const guarded = guardedOpenChange(pending, onOpenChange);
  return (
    <Dialog open={open} onOpenChange={guarded}>
      <DialogContent size="md" withDescription closeOnOutsideClick={false} className="p-5">
        <DialogTitle className={DIALOG_TITLE_CLASS}>说明</DialogTitle>
        <DialogDescription className={`mt-1 ${DIALOG_TEXT_CLASS}`}>每个成员开工前都会读这一段。</DialogDescription>
        <InstructionsBody space={space} readOnly={readOnly} pending={pending} setPending={setPending} onOpenChange={guarded} />
      </DialogContent>
    </Dialog>
  );
}
