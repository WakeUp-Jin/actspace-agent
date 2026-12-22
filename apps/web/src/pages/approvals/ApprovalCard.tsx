import { getApprovalReasonNotes } from "@actspace/shared";
import type { ApprovalRequest } from "@actspace/shared/runtime-v2";
import { Check, Server, ShieldHalf, Unlock } from "lucide-react";
import { useLayoutEffect, useState } from "react";
import { commandPrefixGrant } from "../../sessions/grant";
import { useApprovalCommand } from "../../sessions/use-approval-command";
import { useApprovalDecision, type DecisionKind, type DecisionState } from "../../sessions/use-approval-decision";
import { PillButton } from "../../ui/PillButton";
import { Pressable } from "../../ui/Pressable";
import { describeApproval, foldCommand } from "./describe-approval";

export const DECIDED_TEXT: Readonly<Record<DecisionKind, string>> = { once: "已允许一次", session: "已允许本会话", deny: "已拒绝" };

/** 决定之后留在对话里的一行灰字。 */
export function DecidedLine({ kind }: { readonly kind: DecisionKind }) {
  return <p aria-label="审批结果" className="approval-done m-0 anim-rise"><Check size={14} aria-hidden />{DECIDED_TEXT[kind]}</p>;
}

export type ApprovalCardProps = {
  readonly hostId: string;
  readonly hostName: string;
  readonly request: ApprovalRequest;
  /** 对话里的卡片：有头行；底部面板里标题行和服务器标签在面板上，卡片只有第 2–5 项。 */
  readonly variant: "inline" | "sheet";
  readonly command?: string;
  /** 模型给这条命令写的执行目的；块上没有就从会话的工具调用里取回。 */
  readonly intent?: string;
  readonly sandboxed?: boolean;
  readonly onDecided?: (kind: DecisionKind) => void;
  readonly onDecisionStatus?: (status: DecisionState["status"]) => void;
  readonly onStale?: () => Promise<void>;
};

/**
 * 审批卡（甲-3 主次分开）：对话里和底部面板共用。
 * 左侧文字按钮「本会话都允许」（Host 给了授权建议才有），右侧「拒绝」描边、「允许一次」墨色实心，拒绝不用红色。
 * 提交中按钮不可用、被点的转圈；成功后整张卡换成一行灰字；失败恢复并在卡下显示原因。
 */
export function ApprovalCard({ hostId, hostName, request, variant, command, intent, sandboxed, onDecided, onDecisionStatus, onStale }: ApprovalCardProps) {
  const { state, decide } = useApprovalDecision(hostId, request.sessionId, request.requestId, onDecided, onStale);
  useLayoutEffect(() => { onDecisionStatus?.(state.status); }, [onDecisionStatus, state.status]);
  const detail = useApprovalCommand(hostId, request, command, intent);
  const view = describeApproval(request, detail.command, sandboxed);
  const purpose = view.kind === "command" ? getApprovalReasonNotes(detail.intent).filter(line => !view.notes.includes(line)).join("\n") : "";
  const grant = view.kind === "command" ? commandPrefixGrant(request.grantSuggestions) : null;
  const [expanded, setExpanded] = useState(false);
  const folded = view.kind === "command" ? foldCommand(view.detail) : null;
  const size = variant === "sheet" ? "lg" : "sm";
  const locked = state.status !== "idle";

  if (state.status === "done" && state.picked) {
    return <DecidedLine kind={state.picked} />;
  }
  const button = (kind: DecisionKind) => ({ disabled: locked || (kind !== "deny" && detail.missing), busy: state.status === "pending" && state.picked === kind });
  return (
    <section aria-label="等待审批" className="anim-rise">
      <div className="approval" data-flat={variant === "sheet" || undefined}>
        {variant === "inline" ? (
          <div className="approval-head">
            <ShieldHalf size={16} aria-hidden className="approval-shield" />
            <span>需要你的审批</span>
            <span className="approval-host"><Server size={13} aria-hidden /><span className="truncate">{hostName}</span></span>
          </div>
        ) : null}
        <p className="approval-what">{view.what}</p>
        {view.detail ? (
          <pre className="approval-cmd">
            {view.kind === "command" ? <span className="prompt">$ </span> : null}
            {folded && !expanded ? <>{folded.head}{"\n"}<span className="omit">… 省略 {folded.omitted} 行</span>{"\n"}{folded.tail}</> : view.detail}
          </pre>
        ) : detail.missing ? (
          <div role="status" className="approval-env">{detail.error ?? "正在恢复命令详情…"}<PillButton tone="text" size="xs" onClick={detail.retry}>重试详情</PillButton></div>
        ) : null}
        {folded ? <Pressable className="hit mt-1 w-auto text-act-xs text-text-muted" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? "收起命令" : "查看完整命令"}</Pressable> : null}
        {purpose ? <p className="approval-env whitespace-pre-wrap">{purpose}</p> : null}
        {view.notes.map((note, index) => <p key={`${index}:${note}`} className="approval-env whitespace-pre-wrap">{note}</p>)}
        {view.env ? <p className="approval-env"><Unlock size={13} aria-hidden />{view.env}</p> : null}
        <div className="approval-actions">
          {grant ? <PillButton tone="text" size={size} title={`本会话内自动允许以 ${grant.prefix} 开头的命令`} {...button("session")} onClick={() => void decide("session", grant.suggestion.suggestionId)}>本会话都允许</PillButton> : null}
          <span className="spacer" />
          <PillButton tone="outline" size={size} {...button("deny")} onClick={() => void decide("deny")}>拒绝</PillButton>
          <PillButton tone="ink" size={size} {...button("once")} onClick={() => void decide("once")}>允许一次</PillButton>
        </div>
      </div>
      {state.error ? <p role="alert" className="m-0 mt-2 text-act-sm text-danger">{state.error}</p> : null}
    </section>
  );
}
