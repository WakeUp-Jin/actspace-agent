import { subagentStatusByAgent } from "@actspace/client/sessions";
import { isRecord } from "@actspace/shared/host-protocol";
import type { ApprovalRequest } from "@actspace/shared/runtime-v2";
import { ChevronLeft } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { navigate } from "../../app/router";
import { useWide } from "../../app/use-wide";
import { useHost } from "../../connection/use-hosts";
import { queuedMessages } from "../../sessions/composer-state";
import { markSeen } from "../../sessions/unread-store";
import { itemBlocks, toolBlockForCall, blockCallId } from "../../sessions/transcript-model";
import { buildTurns } from "../../sessions/turn-model";
import { useComposer } from "../../sessions/use-composer";
import { useSessionObservation } from "../../sessions/use-session-observation";
import { Button } from "../../ui/Button";
import { HeaderButton, PageHeader } from "../../ui/PageHeader";
import { ApprovalCard, DecidedLine } from "../approvals/ApprovalCard";
import type { DecisionKind } from "../../sessions/use-approval-decision";
import { ThinkingWait } from "./blocks/EventRow";
import { SubagentStatusContext } from "./blocks/SubagentLetter";
import { Composer } from "./Composer";
import { TurnView } from "./TurnView";
import { useVisualViewportOffset } from "./use-visual-viewport-offset";
import { cn } from "../../ui/cn";

const STICK_THRESHOLD = 80;

type Status = { readonly tone: "approval" | "running" | "bad" | "ok"; readonly word: string };

/** 会话页顶栏第二行：状态点 + 状态词 + 服务器名。 */
export function sessionStatus(input: { readonly awaitingApproval: boolean; readonly running: boolean; readonly disconnected: boolean }): Status {
  if (input.disconnected) return { tone: "bad", word: "已断开" };
  if (input.awaitingApproval) return { tone: "approval", word: "等你审批" };
  if (input.running) return { tone: "running", word: "运行中" };
  return { tone: "ok", word: "空闲" };
}

const WORD_COLOR: Record<Status["tone"], string> = { approval: "text-on-warning", running: "text-operational", bad: "text-danger", ok: "text-text-muted" };

/** 会话页：平顶栏 + 按轮次的时间线（流式、审批卡就地插入）+ 底部输入坞。 */
export function SessionDetail({ hostId, sessionId }: { readonly hostId: string; readonly sessionId: string }) {
  const wide = useWide();
  const host = useHost(hostId);
  const observation = useSessionObservation(hostId, sessionId);
  const composer = useComposer(hostId, sessionId, observation);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [denied, setDenied] = useState(false);
  const [focusSignal, setFocusSignal] = useState(0);
  // 已决定的审批：从待审批里消失后，在对话里留一行灰字。
  const [decided, setDecided] = useState<ReadonlyMap<string, { readonly request: ApprovalRequest; readonly kind: DecisionKind }>>(new Map());
  const { offset, height } = useVisualViewportOffset();
  const { items, approvals } = observation;
  const queued = useMemo(() => queuedMessages(observation.tasks), [observation.tasks]);
  const turns = useMemo(() => buildTurns(items), [items]);
  const subagentStatuses = useMemo(() => subagentStatusByAgent(items.flatMap(itemBlocks)), [items]);

  useEffect(() => { setDecided(new Map()); stick.current = true; }, [hostId, sessionId]);
  const updatedAt = observation.session?.meta.updatedAt;
  useEffect(() => { if (updatedAt) markSeen(hostId, sessionId, updatedAt); }, [hostId, sessionId, updatedAt]);
  useEffect(() => {
    if (observation.status === "error" && isRecord(observation.error) && observation.error.kind === "NOT_FOUND") navigate({ name: "home" }, { replace: true });
  }, [observation.status, observation.error]);

  const pendingIds = useMemo(() => new Set(approvals.map(request => request.requestId)), [approvals]);
  const settled = useMemo(() => [...decided.values()].filter(entry => !pendingIds.has(entry.request.requestId)).map(entry => entry.request), [decided, pendingIds]);
  // 审批卡挂在对应工具那一行之后（按 callId）；找不到工具的放在最后一轮末尾
  const { byCall, settledCallIds, trailing } = useMemo(() => {
    const map = new Map<string, ApprovalRequest[]>();
    const settledIds = new Set<string>();
    const rest: ApprovalRequest[] = [];
    const known = new Set(items.flatMap(item => itemBlocks(item).map(blockCallId)).filter((id): id is string => id !== null));
    for (const request of [...approvals, ...settled]) {
      if (!known.has(request.callId)) { rest.push(request); continue; }
      map.set(request.callId, [...(map.get(request.callId) ?? []), request]);
    }
    for (const request of settled) if (known.has(request.callId)) settledIds.add(request.callId);
    return { byCall: map, settledCallIds: settledIds, trailing: rest };
  }, [items, approvals, settled]);

  const onDecided = useCallback((request: ApprovalRequest, kind: DecisionKind) => {
    setDecided(current => new Map(current).set(request.requestId, { request, kind }));
    if (kind === "deny") { setDenied(true); setFocusSignal(value => value + 1); }
  }, []);
  const hostName = host?.name ?? "";
  const renderApproval = useCallback((request: ApprovalRequest) => {
    const done = decided.get(request.requestId);
    if (done && !pendingIds.has(request.requestId)) return <DecidedLine kind={done.kind} />;
    const block = toolBlockForCall(items, request.callId);
    const bash = block && block.kind === "bash" ? block : null;
    return <ApprovalCard hostId={hostId} hostName={hostName} variant="inline" request={request} {...(bash ? { command: bash.command, ...(bash.intent ? { intent: bash.intent } : {}), ...(bash.sandboxed !== undefined ? { sandboxed: bash.sandboxed } : {}) } : {})} onDecided={kind => onDecided(request, kind)} onStale={observation.refresh} />;
  }, [decided, pendingIds, items, hostId, hostName, onDecided, observation.refresh]);

  const onScroll = () => {
    const el = scroller.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD;
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items, approvals, queued.length, observation.running, decided]);
  useEffect(() => { if (composer.sending) setDenied(false); }, [composer.sending]);

  const loadOlder = async () => {
    const el = scroller.current;
    const before = el?.scrollHeight ?? 0;
    stick.current = false;
    await observation.loadOlder();
    requestAnimationFrame(() => { if (el) el.scrollTop += el.scrollHeight - before; });
  };

  const awaitingApproval = approvals.length > 0;
  const last = items[items.length - 1];
  const waiting = observation.running && (!last || (last.type === "block" && last.block.kind === "user"));
  const lastTurn = turns[turns.length - 1];
  const tailExtras = waiting || trailing.length > 0 ? (
    <>
      {waiting ? <div className="tl-proc"><ThinkingWait /></div> : null}
      {trailing.map(request => <div key={request.requestId}>{renderApproval(request)}</div>)}
    </>
  ) : null;
  const status = sessionStatus({ awaitingApproval, running: observation.running, disconnected: observation.disconnected });

  return (
    <div className="page">
      <PageHeader
        title={observation.title ?? "新会话"}
        left={wide ? <span className="w-2" /> : <HeaderButton label="返回会话列表" onClick={() => navigate({ name: "home" })}><ChevronLeft size={22} aria-hidden /></HeaderButton>}
        sub={<>
          <span className="status-dot" data-tone={status.tone} aria-hidden />
          <span className={cn("shrink-0 whitespace-nowrap", WORD_COLOR[status.tone])}>{status.word}</span>
          {hostName ? <><span aria-hidden className="text-text-subtle">·</span><span className="truncate">{hostName}</span></> : null}
        </>}
      />
      <div ref={scroller} onScroll={onScroll} className="page-scroll no-scrollbar">
        <div className="timeline mx-auto max-w-[760px] px-4 pb-6 pt-4">
          {observation.status === "error" && items.length === 0 ? (
            <div className="grid justify-items-center gap-3 py-16 text-center text-act-md text-text-muted">
              <p className="m-0">无法加载会话</p>
              <Button onClick={() => void observation.refresh()}>重试</Button>
            </div>
          ) : observation.status === "loading" && items.length === 0 ? (
            <p className="m-0 py-16 text-center text-act-md text-text-faint">加载中…</p>
          ) : null}
          {observation.hasMore ? <Button variant="ghost" busy={observation.loadingOlder} onClick={() => void loadOlder()}>加载更早的消息</Button> : null}
          <SubagentStatusContext.Provider value={subagentStatuses}>
            {turns.map(turn => (
              <TurnView
                key={turn.key}
                turn={turn}
                active={turn === lastTurn && (observation.running || awaitingApproval)}
                approvalsByCall={byCall}
                settledCallIds={settledCallIds}
                renderApproval={renderApproval}
                trailing={turn === lastTurn ? tailExtras : undefined}
              />
            ))}
          </SubagentStatusContext.Provider>
          {turns.length === 0 ? tailExtras : null}
        </div>
      </div>
      <div className="dock dock-wrap" style={{ transform: `translateY(-${offset}px)`, "--dock-viewport": height ? `${height}px` : undefined } as CSSProperties}>
        <div className="mx-auto max-w-[760px]">
          <Composer hostId={hostId} observation={observation} composer={composer} awaitingApproval={awaitingApproval} queued={queued} denied={denied} focusSignal={focusSignal} />
        </div>
      </div>
    </div>
  );
}
