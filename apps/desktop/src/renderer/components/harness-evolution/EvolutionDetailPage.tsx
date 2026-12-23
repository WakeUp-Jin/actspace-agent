import { useEffect, useRef, useState } from "react";
import type { ContextResidentUsage, EvolutionEditDetail, EvolutionEditSummary } from "@actspace/shared";
import { Button } from "../ui/Button";
import { EvolutionDetail } from "./EvolutionDetail";
import { EvolutionDetailBack } from "./EvolutionDetailBack";
import { EvolutionMeta } from "./EvolutionTarget";
import { NameBox, ReasonBox } from "./evolution-ui";
import type { DetailInputMode } from "./EvolutionPending";
import { cn } from "../ui/cn";

const COLUMN_CLASS = "mx-auto w-full max-w-[856px] px-12 max-[600px]:px-4";

/**
 * 一条待审核修改的详情整页（V2-03 §3.3）：顶栏（左边「‹ Harness 自进化」返回，右边「拒绝」「批准」，不随内容滚动）、
 * 顶栏下的输入行（拒绝理由、新 Agent 的名字，页内一行，不是弹窗）、下面是标题、一行小字和几节内容。
 * Esc 先取消输入行，没有输入行才回列表。
 */
export function EvolutionDetailPage({
  edit,
  initialMode,
  resident,
  refreshKey,
  onBack,
  onApprove,
  onReject,
  onOpenSession,
  onDetailLoaded,
}: {
  edit: EvolutionEditSummary;
  initialMode?: DetailInputMode;
  resident?: ContextResidentUsage;
  refreshKey: number;
  onBack: () => void;
  onApprove: (agentName?: string) => void;
  onReject: (reason?: string) => void;
  onOpenSession?: (sessionId: string) => void;
  onDetailLoaded: (detail: EvolutionEditDetail) => void;
}) {
  const creates = edit.createsAgent === true;
  const [mode, setMode] = useState<DetailInputMode | null>(initialMode ?? null);
  const rejectButton = useRef<HTMLButtonElement>(null);
  const approveButton = useRef<HTMLButtonElement>(null);
  const cancelledFrom = useRef<DetailInputMode | null>(null);

  // 输入行取消后，按钮重新出现，焦点回到触发它的那个按钮。
  useEffect(() => {
    if (mode !== null || cancelledFrom.current === null) return;
    (cancelledFrom.current === "reject" ? rejectButton : approveButton).current?.focus();
    cancelledFrom.current = null;
  }, [mode]);
  const cancelInput = () => { cancelledFrom.current = mode; setMode(null); };

  // 没有输入行时，Esc 回列表；输入框自己处理 Esc 并拦下，不会走到这里。
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      onBackRef.current();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <>
      <header className="shrink-0">
        <div className={cn(COLUMN_CLASS, "flex items-center gap-3 pb-2 pt-6")}>
          <EvolutionDetailBack onBack={onBack} />
          <div className="min-w-0 flex-1" />
          {mode === null ? (
            <div className="flex shrink-0 items-center gap-1">
              <Button ref={rejectButton} variant="ghost" shape="pill" aria-label={`拒绝 ${edit.title}`} onClick={() => setMode("reject")}>拒绝</Button>
              {creates
                ? <Button ref={approveButton} variant="primary" shape="pill" aria-label={`批准并起名 ${edit.title}`} onClick={() => setMode("name")}>批准并起名</Button>
                : <Button ref={approveButton} variant="primary" shape="pill" aria-label={`批准 ${edit.title}`} onClick={() => onApprove()}>批准</Button>}
            </div>
          ) : null}
        </div>
        {mode === "reject" ? <div className={COLUMN_CLASS}><ReasonBox title={edit.title} className="mt-0 pb-3" onCancel={cancelInput} onSubmit={onReject} /></div> : null}
        {mode === "name" ? <div className={COLUMN_CLASS}><NameBox defaultName={edit.agentName ?? ""} className="mt-0 pb-3" onCancel={cancelInput} onSubmit={onApprove} /></div> : null}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={cn(COLUMN_CLASS, "pb-24 pt-4 max-[600px]:pb-16")}>
          <h1 className="m-0 text-act-xl font-semibold leading-snug tracking-tight text-text-main">{edit.title}</h1>
          <div className="mt-2.5">
            <EvolutionMeta edit={edit} size="sm" trailing="Harness 工程师提出" />
          </div>
          <EvolutionDetail editId={edit.id} reason={edit.reason} refreshKey={refreshKey} resident={resident} onOpenSession={onOpenSession} onLoaded={onDetailLoaded} />
        </div>
      </div>
    </>
  );
}
