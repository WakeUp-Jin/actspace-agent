import { useState } from "react";
import { Button } from "../../ui/Button";
import { AddMemberDialog } from "../dialogs/AddMemberDialog";

/** 「从名册加成员」：空 Space 页用；弹窗在点开后才挂载。 */
export function AddMemberDialogButton({ spaceId, memberAgentIds }: { spaceId: string; memberAgentIds: readonly string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>从名册加成员</Button>
      {open ? <AddMemberDialog open={open} onOpenChange={setOpen} spaceId={spaceId} memberAgentIds={memberAgentIds} /> : null}
    </>
  );
}
