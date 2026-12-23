import { useState } from "react";
import { deleteSpace, previewDeleteSpace } from "../../../api/spaces";
import { describeFailure, useAsyncLoad } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { cn } from "../../ui/cn";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "../../ui/Dialog";
import { leaveRemovedSpace } from "../model/space-flow";
import { useSpaceModel } from "../model/space-store-registry";
import { useSpaceNav } from "../nav/space-nav-context";
import { FormError } from "../roster/FormField";
import { LoadFailure, LoadingNote } from "../roster/LoadNotice";
import { notifySpace } from "../toast/space-toast";
import { AgentLine, DIALOG_TEXT_CLASS, DIALOG_TITLE_CLASS, guardedOpenChange } from "./dialog-parts";

/** 删除确认（规范第 12 节）：列出会一起消失的局部 Agent。交付的文件在工作目录里，删 Space 不会删它们，所以不写文件数；没有局部 Agent 时只写一句。 */
export function DeleteSpaceDialog({ open, onOpenChange, spaceId, spaceName }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  spaceId: string;
  spaceName: string;
}) {
  const nav = useSpaceNav();
  const model = useSpaceModel(spaceId);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const guarded = guardedOpenChange(pending, onOpenChange);
  const { state, reload } = useAsyncLoad(() => (open ? previewDeleteSpace(spaceId) : Promise.resolve(null)), [open, spaceId]);

  const confirm = async () => {
    setPending(true);
    setError(null);
    try {
      await deleteSpace(spaceId);
      setPending(false);
      onOpenChange(false);
      leaveRemovedSpace(nav, spaceId);
      notifySpace(`已删除「${spaceName}」`);
    } catch (failure) {
      setError(describeFailure(failure, "没能删除，请稍后重试。"));
      setPending(false);
    }
  };

  const preview = state.status === "ready" ? state.value : null;
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) setError(null); guarded(next); }}>
      <DialogContent role="alertdialog" size="md" withDescription closeOnOutsideClick={false} className="p-5">
        <DialogTitle className={DIALOG_TITLE_CLASS}>{`删除「${spaceName}」`}</DialogTitle>
        <DialogDescription asChild>
          <div className={cn("mt-2", DIALOG_TEXT_CLASS)}>
            {state.status === "loading" ? <LoadingNote /> : null}
            {state.status === "error" ? <LoadFailure message={state.message} onRetry={reload} /> : null}
            {preview ? (
              preview.localAgents.length === 0 ? <p>删除后找不回来。</p> : (
                <>
                  <p>删除后找不回来。下面这些会一起消失：</p>
                  <ul className="mt-2" aria-label="会一起消失的东西">
                    {preview.localAgents.map((agent) => (
                      <AgentLine key={agent.id} id={agent.id} avatar={model.detail?.members.find((member) => member.agentId === agent.id)?.avatar} name={agent.name} local trailing="只在这个 Space" />
                    ))}
                  </ul>
                </>
              )
            ) : null}
          </div>
        </DialogDescription>
        <div className="mt-3"><FormError message={error} /></div>
        <DialogFooter className="mt-6">
          <Button variant="secondary" size="md" autoFocus onClick={() => guarded(false)} disabled={pending}>取消</Button>
          <Button variant="danger-solid" size="md" onClick={() => void confirm()} busy={pending} disabled={pending || state.status !== "ready"}>删除</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
