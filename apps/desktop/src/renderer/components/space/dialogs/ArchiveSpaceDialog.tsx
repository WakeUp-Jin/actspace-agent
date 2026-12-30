import { useState } from "react";
import type { MemberStatus } from "@actspace/shared";
import { archiveSpace, previewArchiveSpace } from "../../../api/spaces";
import { describeFailure, useAsyncLoad } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "../../ui/Dialog";
import { useSpaceModel } from "../model/space-store-registry";
import { afterSpaceArchived } from "../model/space-flow";
import { useSpaceNav } from "../nav/space-nav-context";
import { STATUS_LABEL } from "../model/space-selectors";
import { FormError } from "../roster/FormField";
import { LoadFailure, LoadingNote } from "../roster/LoadNotice";
import { notifySpace } from "../toast/space-toast";
import { AgentLine, DIALOG_TEXT_CLASS, DIALOG_TITLE_CLASS, guardedOpenChange } from "./dialog-parts";
import { cn } from "../../ui/cn";

const RUNNING: readonly MemberStatus[] = ["working", "awaiting-decision"];

export const ARCHIVE_IDLE_TEXT = "归档后变成只读，放进「设置 › 归档」，之后能在那里取回。";
export const archiveRunningText = (count: number): string =>
  `现在有 ${count} 个 Agent 正在运行或等你决定，归档会让它们停下。归档后变成只读，之后能取回。`;

function ArchiveBody({ spaceId, running }: { spaceId: string; running: number }) {
  const model = useSpaceModel(spaceId);
  const members = (model.detail?.members ?? []).filter((member) => RUNNING.includes(member.status));
  if (running <= 0) return <p>{ARCHIVE_IDLE_TEXT}</p>;
  return (
    <>
      <p>{archiveRunningText(running)}</p>
      {members.length > 0 ? (
        <ul className="mt-2" aria-label="会停下的 Agent">
          {members.map((member) => (
            <AgentLine key={member.agentId} id={member.agentId} avatar={member.avatar} name={member.name} local={member.local} trailing={STATUS_LABEL[member.status]} />
          ))}
        </ul>
      ) : null}
    </>
  );
}

/** 归档确认（规范第 12 节）：先取预览；加载中按钮置灰；预览读不到写原因，仍可取消。 */
export function ArchiveSpaceDialog({ open, onOpenChange, spaceId, spaceName, leaveOnArchive = true }: {
  leaveOnArchive?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  spaceId: string;
  spaceName: string;
}) {
  const nav = useSpaceNav();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const guarded = guardedOpenChange(pending, onOpenChange);
  const { state, reload } = useAsyncLoad(() => (open ? previewArchiveSpace(spaceId) : Promise.resolve(null)), [open, spaceId]);

  const confirm = async () => {
    setPending(true);
    setError(null);
    try {
      await archiveSpace(spaceId);
      if (leaveOnArchive) afterSpaceArchived(nav, spaceId);
      notifySpace(`已归档「${spaceName}」，在「设置 › 归档」里`);
      setPending(false);
      onOpenChange(false);
    } catch (failure) {
      setError(describeFailure(failure, "没能归档，请稍后重试。"));
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) setError(null); guarded(next); }}>
      <DialogContent role="alertdialog" size="md" withDescription closeOnOutsideClick={false} className="p-5">
        <DialogTitle className={DIALOG_TITLE_CLASS}>{`归档「${spaceName}」`}</DialogTitle>
        <DialogDescription asChild>
          <div className={cn("mt-2", DIALOG_TEXT_CLASS)}>
            {state.status === "loading" ? <LoadingNote /> : null}
            {state.status === "error" ? <LoadFailure message={state.message} onRetry={reload} /> : null}
            {state.status === "ready" && state.value ? <ArchiveBody spaceId={spaceId} running={state.value.runningMembers} /> : null}
          </div>
        </DialogDescription>
        <div className="mt-3"><FormError message={error} /></div>
        <DialogFooter className="mt-6">
          <Button variant="secondary" size="md" autoFocus onClick={() => guarded(false)} disabled={pending}>取消</Button>
          <Button variant="primary" size="md" onClick={() => void confirm()} busy={pending} disabled={pending || state.status !== "ready"}>归档</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
