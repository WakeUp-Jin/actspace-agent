import { useState } from "react";
import type { SpaceMemberView } from "@actspace/shared";
import { removeSpaceMember } from "../../../api/spaces";
import { describeFailure } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { cn } from "../../ui/cn";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "../../ui/Dialog";
import { viewActions } from "../model/view-store";
import { FormError } from "../roster/FormField";
import { DIALOG_TEXT_CLASS, DIALOG_TITLE_CLASS, guardedOpenChange } from "./dialog-parts";

/** 局部 Agent 移出就是删除；全局 Agent 只是离开这个 Space（规范 10.3「移出确认」）。 */
export function removeMemberCopy(member: Pick<SpaceMemberView, "name" | "local">): { title: string; body: string; confirm: string } {
  return member.local
    ? { title: `删除「${member.name}」`, body: "它只在这个 Space 里，移出就等于删除，它的工作记录也没了。", confirm: "删除" }
    : { title: `把「${member.name}」移出`, body: "它还在名册里。它在这个 Space 的工作记录会留着，只能看，不能再对话。", confirm: "移出" };
}

export function RemoveMemberDialog({ open, onOpenChange, spaceId, member }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  spaceId: string;
  member: SpaceMemberView;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const guarded = guardedOpenChange(pending, onOpenChange);
  const copy = removeMemberCopy(member);

  const confirm = async () => {
    setPending(true);
    setError(null);
    try {
      await removeSpaceMember(spaceId, member.agentId);
      viewActions.closeTab(spaceId, member.agentId);
      setPending(false);
      onOpenChange(false);
    } catch (failure) {
      setError(describeFailure(failure, "没能移出，请稍后重试。"));
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) setError(null); guarded(next); }}>
      <DialogContent role="alertdialog" size="md" withDescription closeOnOutsideClick={false} className="p-5">
        <DialogTitle className={DIALOG_TITLE_CLASS}>{copy.title}</DialogTitle>
        <DialogDescription className={cn("mt-2", DIALOG_TEXT_CLASS)}>{copy.body}</DialogDescription>
        <div className="mt-3"><FormError message={error} /></div>
        <DialogFooter className="mt-6">
          <Button variant="secondary" size="md" autoFocus onClick={() => guarded(false)} disabled={pending}>取消</Button>
          <Button variant={member.local ? "danger-solid" : "primary"} size="md" onClick={() => void confirm()} busy={pending} disabled={pending}>{copy.confirm}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
