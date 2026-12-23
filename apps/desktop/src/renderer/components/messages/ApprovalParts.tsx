import { getApprovalReasonNotes } from "@actspace/shared";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { Info } from "lucide-react";
import type { HandOrigin } from "@actspace/shared/host-protocol";
import type { GrantSuggestion, RuntimeApprovalDecisionInput } from "@actspace/shared/runtime-v2";
import { Button } from "../ui/Button";
import { useAnnounce } from "../ui/LiveAnnouncer";
import { approvalsApi } from "../../api/approvals";
import { resolveServerName, useHandViews } from "../../target/hand-directory";
import { useHostDirectory } from "../../target/host-directory";
import { FileGrantScope, grantScopeLabel } from "./FileGrantScope";
import { ServerTagPill } from "./ServerTag";
import { cn } from "../ui/cn";

// 工具审批的共享外壳：只有一张卡片（标题一句话 + 可选内容 + 底部按钮），可选的说明底托垫在卡片下方；卡片上下不加文字行，「等待确认」只作为容器的 aria-label。
// 规则见 docs/design-docs/frontend/front-中间消息区规范.md「工具审批」。

export type ApprovalChoice = "once" | "session" | "deny";

const APPROVAL_FRAME_CLASS = "approval message-row w-full max-w-[var(--conversation-block-max-width)]";
const APPROVAL_TRAY_CLASS = "approval-tray rounded-act-lg bg-surface-subtle";
const APPROVAL_CARD_CLASS = "approval-card rounded-act-lg border border-line bg-surface shadow-act-xs";
const APPROVAL_CARD_HEAD_CLASS = "approval-card-head flex min-h-[30px] min-w-0 items-center gap-1.5 px-3 pt-2.5 text-act-md leading-5";
const APPROVAL_CARD_HEAD_DIVIDED_CLASS = "border-b border-line pb-2";
// 一行卡（插件修改审批）：按钮放在头行右侧，没有底栏。target 的基础宽度是它最窄时的宽度（w-min），放不下时先截断 target 里
// 可收缩的部分，再依次把按钮、meta 换到下一行。
const APPROVAL_CARD_INLINE_HEAD_CLASS = "approval-card-head flex min-h-10 min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 py-1.5 pr-2 pl-3 text-act-md leading-5";
const APPROVAL_INLINE_TARGET_CLASS = "approval-target flex w-min min-w-0 grow items-center gap-1.5 text-text-faint";
// meta 不收缩换行；自己独占一行还放不下时（极窄）才收缩，由 meta 内部截断。
const APPROVAL_INLINE_META_CLASS = "flex min-w-0 max-w-full";
const APPROVAL_CARD_FOOTER_CLASS = "approval-card-footer flex min-h-10 flex-wrap items-center gap-1.5 py-2 pr-2 pl-3";
const APPROVAL_CARD_FOOTER_META_CLASS = "approval-card-meta mr-auto flex min-w-0 items-center gap-1.5 truncate text-act-sm leading-5 text-text-faint";
const APPROVAL_NOTE_CLASS = "approval-note px-3 pt-1.5 pb-2 text-act-sm leading-normal text-text-faint";
const APPROVAL_ICON_CLASS = "grid size-4 flex-none place-items-center text-text-faint";
const APPROVAL_VERB_CLASS = "flex-none text-text-muted";
const APPROVAL_TARGET_CLASS = "approval-target flex min-w-0 items-center gap-1.5 text-text-faint";
const APPROVAL_ACTIONS_CLASS = "approval-actions ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5 pl-2";

// 与 Web 和 Space 托盘共用同一份通用审批原因过滤规则。
export { getApprovalReasonNotes } from "@actspace/shared";

export function splitApprovalPath(path: string): { dir: string; base: string } {
  const trimmed = path.length > 1 ? path.replace(/[\\/]+$/, "") : path;
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return index < 0 ? { dir: "", base: trimmed } : { dir: trimmed.slice(0, index + 1), base: trimmed.slice(index + 1) };
}

/** 目录过长时保留前两段和最后一段，中间折叠为 “…”；完整路径由 title 提供。 */
export function compactApprovalDir(dir: string): string {
  if (dir.length <= 32) return dir;
  const separator = dir.includes("/") ? "/" : "\\";
  const leading = dir.startsWith(separator) ? separator : "";
  const segments = dir.split(separator).filter(Boolean);
  if (segments.length <= 3) return dir;
  return `${leading}${segments.slice(0, 2).join(separator)}${separator}…${separator}${segments[segments.length - 1]}${separator}`;
}

export async function submitApprovalDecision(input: RuntimeApprovalDecisionInput): Promise<boolean> {
  try {
    const result = await approvalsApi.submit(input);
    if (!result?.ok) {
      console.warn("Approval decision was not accepted", result?.reason);
      return false;
    }
    return true;
  } catch (error) {
    console.error("Failed to submit approval decision", error);
    return false;
  }
}

export type ApprovalDecisionState = {
  readonly submitting: ApprovalChoice | null;
  readonly resolved: ApprovalChoice | null;
  readonly disabled: boolean;
  /** 这个审批是哪台服务器上的调用（远端工具）；本机审批和还没读到时为 null。显示在审批卡标题行（front-中间消息区规范「远端工具的服务器标签」）。 */
  readonly serverName: string | null;
  /** 远端调用在服务器上实际执行的工具名（bash、read_file…）；和 `serverName` 同时读到，没有为 null。 */
  readonly serverTool: string | null;
  /** 最近一次提交失败的原因（写给用户看）；再次点击时清掉。 */
  readonly error: string | null;
  /** `reason`：拒绝时用户写的原因（插件修改审批卡），会回给 Agent。 */
  readonly decide: (choice: ApprovalChoice, suggestionId?: string, reason?: string) => Promise<void>;
};

/** 审批请求自己的归属：`origin`（借手时的服务器和工具）、`hostId`（远端审批所在的服务；本机没有）。 */
function useApprovalOwner(requestId: string | undefined): { origin: HandOrigin | null; hostId: string | null; found: boolean } {
  const [result, setResult] = useState<{ requestId: string; origin: HandOrigin | null; hostId: string | null }>();
  useEffect(() => {
    let active = true;
    if (requestId) void approvalsApi.listPending().then((pending) => {
      const item = pending?.find((entry) => entry.requestId === requestId);
      if (active && item) setResult({ requestId, origin: item.origin ?? null, hostId: item.hostId ?? null });
    }).catch(() => undefined);
    return () => { active = false; };
  }, [requestId]);
  return result && result.requestId === requestId ? { ...result, found: true } : { origin: null, hostId: null, found: false };
}

/** 审批请求的 `origin`（来自 `approvals.listPending`）换成服务器显示名和实际工具名。 */
export function useApprovalServer(requestId: string | undefined): { name: string | null; tool: string | null } {
  const views = useHandViews();
  const { origin } = useApprovalOwner(requestId);
  if (!origin) return { name: null, tool: null };
  const name = resolveServerName(origin, views);
  return { name, tool: name ? origin.tool || null : null };
}

export function useApprovalServerName(requestId: string | undefined): string | null {
  return useApprovalServer(requestId).name;
}

const OWNER_UNREADABLE = "没能读到这个审批的来源，请稍后重试。";
const DECIDE_FAILED = "没能提交你的决定，请重试。";

/**
 * 答复按审批自己的归属发：本机审批不带 hostId，远端审批带它所在的服务，借手审批属于本机。
 * 不看当前选中的运行目标；来源不符由主进程拒绝，失败写在 `error` 里让用户看到并可重试。
 */
export function useApprovalDecision(requestId: string | undefined): ApprovalDecisionState {
  const { hostId: ownerHostId, found: ownerFound } = useApprovalOwner(requestId);
  const ownerConnected = useHostDirectory((snapshot) => snapshot.hosts.some(host => host.hostId === ownerHostId && host.state === "connected"));
  const unavailable = Boolean(ownerHostId && !ownerConnected);
  const [submitting, setSubmitting] = useState<ApprovalChoice | null>(null);
  const [resolved, setResolved] = useState<ApprovalChoice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { name: serverName, tool: serverTool } = useApprovalServer(requestId);
  const busy = useRef(false);
  const current = useRef(requestId);
  current.current = requestId;
  const knownOwner = useRef<{ hostId: string | null } | null>(null);
  knownOwner.current = ownerFound ? { hostId: ownerHostId } : null;
  useEffect(() => { busy.current = false; setSubmitting(null); setResolved(null); setError(null); }, [requestId]);
  const decide = async (choice: ApprovalChoice, suggestionId?: string, reason?: string) => {
    if (!requestId || busy.current || unavailable) return;
    if (choice === "session" && !suggestionId) return;
    busy.current = true;
    setSubmitting(choice);
    setError(null);
    const fail = (message: string) => {
      if (current.current !== requestId) return;
      busy.current = false;
      setSubmitting(null);
      setError(message);
    };
    // 来源以这条待答自己的记录为准：已经读到就用，还没读到时点的时候读一次；读不到就明说，不替用户猜一个服务。
    const owner = knownOwner.current ?? await approvalsApi.listPending().then((pending) => ({ hostId: pending?.find((entry) => entry.requestId === requestId)?.hostId ?? null }), () => null);
    if (!owner) { fail(OWNER_UNREADABLE); return; }
    const host = owner.hostId ? { hostId: owner.hostId } : {};
    const input: RuntimeApprovalDecisionInput = choice === "session" && suggestionId
      ? { requestId, ...host, decision: "session", suggestionId }
      : choice === "deny"
        ? { requestId, ...host, decision: "deny", ...(reason ? { reason } : {}) }
        : { requestId, ...host, decision: "once" };
    const accepted = await submitApprovalDecision(input);
    if (current.current !== requestId) return;
    if (accepted) setResolved(choice);
    else fail(DECIDE_FAILED);
  };
  return { submitting, resolved, disabled: !requestId || submitting !== null || unavailable, error, serverName, serverTool, decide };
}

// pick 必须是模块级常量，否则每次渲染都会重新取。
function useGrantSuggestion(requestId: string | undefined, pick: (suggestion: GrantSuggestion) => boolean): GrantSuggestion | undefined {
  const [result, setResult] = useState<{ requestId: string; suggestion?: GrantSuggestion }>();
  useEffect(() => {
    let active = true;
    if (!requestId) return;
    void approvalsApi.listPending().then((pending) => {
      const request = pending.find((item) => item.requestId === requestId);
      if (active) setResult({ requestId, suggestion: request?.grantSuggestions?.find(pick) });
    }).catch(() => undefined);
    return () => { active = false; };
  }, [requestId, pick]);
  return result?.requestId === requestId ? result?.suggestion : undefined;
}

export function useFileGrantSuggestions(requestId: string | undefined): readonly GrantSuggestion[] {
  const [result, setResult] = useState<{ requestId: string; suggestions: readonly GrantSuggestion[] }>();
  useEffect(() => {
    let active = true;
    if (requestId) void approvalsApi.listPending().then(pending => {
      const suggestions = pending.find(item => item.requestId === requestId)?.grantSuggestions?.filter(item => item.selector.kind === "exact" || item.selector.kind === "subtree") ?? [];
      if (active) setResult({ requestId, suggestions });
    }).catch(() => undefined);
    return () => { active = false; };
  }, [requestId]);
  return result !== undefined && result.requestId === requestId ? result.suggestions : [];
}

/** Backend-owned command prefix; the renderer never derives authorization from command text. */
export function getCommandPrefixGrant(suggestion: GrantSuggestion): string | null {
  const selector = suggestion.selector;
  return selector.kind === "command_prefix" && selector.prefix.length > 0
    && selector.prefix.every(token => typeof token === "string" && token.length > 0)
    ? selector.prefix.join(" ") : null;
}

const isCommandPrefixSuggestion = (suggestion: GrantSuggestion) => getCommandPrefixGrant(suggestion) !== null;

export function useCommandPrefixGrantSuggestion(requestId: string | undefined): GrantSuggestion | undefined {
  return useGrantSuggestion(requestId, isCommandPrefixSuggestion);
}

/** 未知原因不丢：收在目标后的信息图标里，悬停看全文。 */
export function ApprovalReason({ reason }: { reason?: string }) {
  const notes = getApprovalReasonNotes(reason);
  if (notes.length === 0) return null;
  return (
    <span className="grid size-4 flex-none place-items-center text-text-faint" role="img" aria-label="审批原因" title={notes.join("\n")}>
      <Info size={13} aria-hidden="true" />
    </span>
  );
}

export function ApprovalPath({ path }: { path: string }) {
  const { dir, base } = splitApprovalPath(path);
  return (
    <span className="approval-path flex min-w-0" title={path}>
      {/* 目录先收缩；文件名不参与收缩，只在整行都放不下时按容器宽度截断。 */}
      {dir ? <span className="min-w-0 truncate">{compactApprovalDir(dir)}</span> : null}
      <span className="max-w-full shrink-0 truncate text-text-muted">{base}</span>
    </span>
  );
}

/**
 * 路径目标或带路径的文字（通用审批的摘要、Bash 的工作目录）：前面的目录先收缩，最后一段不参与收缩，`title` 是完整原文。
 * 文字原样显示，已脱敏的内容不还原；没有分隔符的文字就是普通截断，`title` 仍是全文。
 */
export function ApprovalTailText({ text, className = "" }: { text: string; className?: string }) {
  const { dir, base } = splitApprovalPath(text);
  return (
    <span className={cn("flex min-w-0", className)} title={text} data-approval-tail>
      {dir ? <span className="min-w-0 truncate">{dir}</span> : null}
      <span className={cn(dir ? "max-w-full shrink-0" : "min-w-0", "truncate")}>{base}</span>
    </span>
  );
}

export function ApprovalPattern({ pattern, scope }: { pattern: string; scope?: string }) {
  return (
    <span className="approval-pattern flex min-w-0 items-center gap-1">
      <span className="min-w-0 truncate text-text-muted" title={pattern}>{pattern}</span>
      {scope ? <><span className="flex-none">于</span><ApprovalPath path={scope} /></> : null}
    </span>
  );
}

/** 提交失败时卡片上的红字；没有失败不占位。 */
export function ApprovalError({ state }: { state: ApprovalDecisionState }) {
  return state.error ? <span className="min-w-0 text-act-xs text-danger" role="alert">{state.error}</span> : null;
}

/** 固定三层：拒绝（文字）→ 本会话允许（浅灰，仅有授权建议时）→ 工具动词（强调色；破坏性操作用红色）。 */
export function ApprovalActions({
  state,
  primaryLabel,
  primaryVariant = "accent",
  suggestion,
  fileSuggestions,
  sessionDetail,
}: {
  state: ApprovalDecisionState;
  primaryLabel: string;
  primaryVariant?: "accent" | "danger";
  suggestion?: GrantSuggestion;
  fileSuggestions?: readonly GrantSuggestion[];
  /** 「本会话允许」后面的补充，如 Bash 命令前缀；用等宽字显示。 */
  sessionDetail?: string;
}) {
  const [chosen, setChosen] = useState<GrantSuggestion>();
  const fileGrant = fileSuggestions?.find(item => item.suggestionId === chosen?.suggestionId) ?? fileSuggestions?.find(item => item.selector.kind === "exact");
  const selected = fileSuggestions ? fileGrant : suggestion;
  return <>
    <ApprovalError state={state} />
    {fileSuggestions ? <FileGrantScope suggestions={fileSuggestions} selectedId={fileGrant?.suggestionId} disabled={state.disabled} onChoose={setChosen} /> : null}
    <Button variant="ghost" size="xs" shape="pill" busy={state.submitting === "deny"} disabled={state.disabled} onClick={() => void state.decide("deny")}>拒绝</Button>
    {selected ? (
      <Button variant="tonal" size="xs" shape="pill" busy={state.submitting === "session"} disabled={state.disabled} title={fileSuggestions ? grantScopeLabel(selected) : selected.label} onClick={() => void state.decide("session", selected.suggestionId)}>
        本会话允许{sessionDetail ? <code className="font-mono font-normal">{sessionDetail}</code> : null}
      </Button>
    ) : null}
    <Button variant={primaryVariant === "danger" ? "danger-solid" : "accent"} size="xs" shape="pill" busy={state.submitting === "once"} disabled={state.disabled} onClick={() => void state.decide("once")}>{primaryLabel}</Button>
  </>;
}

/**
 * 审批卡：标题一句话（动作 muted + 目标 faint）、可选内容、底部按钮。
 * divided 给有内容块的卡片（Bash 命令）在标题下加分隔线；note 是垫在卡片下方的一句说明（目前只有浏览器用）。
 */
export function ApprovalCard({
  icon,
  verb,
  target,
  meta,
  divided = false,
  footerMeta,
  actions,
  note,
  inline = false,
  serverName,
  serverTool,
  className,
  children,
}: {
  icon?: ReactNode;
  verb?: string;
  target: ReactNode;
  meta?: ReactNode;
  divided?: boolean;
  footerMeta?: ReactNode;
  actions: ReactNode;
  note?: ReactNode;
  /** 一行卡：按钮在头行右侧，不要底栏（`footerMeta` 不显示）；`meta` 是 target 后面单独的一项，窄时整体换行。 */
  inline?: boolean;
  /** 远端工具的服务器名：显示在标题行末尾的小标签；本机审批不传。 */
  serverName?: string | null;
  /** 远端工具在服务器上实际执行的工具名：写在服务器标签里（「服务名 · 工具」）。 */
  serverTool?: string | null;
  className?: string;
  children?: ReactNode;
}) {
  // 卡片出现时给读屏软件念一句「等待确认：动作 目标」：Agent 停在这里等答复，不看屏幕的人不知道。
  // 念的是标题行上显示的文字（并排的几段之间加空格），脱敏、截短都和看到的一致；之后标题行再变（审阅内容读到了）不重复念。
  const announce = useAnnounce();
  const targetRef = useRef<HTMLSpanElement | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在卡片出现时念一次
  useEffect(() => {
    const parts = Array.from(targetRef.current?.childNodes ?? [], (node) => node.textContent?.trim() ?? "");
    announce(`等待确认：${[verb, ...parts].filter(Boolean).join(" ")}`);
  }, []);
  const card = (
    <div className={APPROVAL_CARD_CLASS}>
      <header className={inline ? APPROVAL_CARD_INLINE_HEAD_CLASS : `${APPROVAL_CARD_HEAD_CLASS}${divided ? ` ${APPROVAL_CARD_HEAD_DIVIDED_CLASS}` : ""}`}>
        {icon ? <span className={APPROVAL_ICON_CLASS} aria-hidden="true">{icon}</span> : null}
        {verb ? <span className={APPROVAL_VERB_CLASS}>{verb}</span> : null}
        {inline
          ? <><span ref={targetRef} className={APPROVAL_INLINE_TARGET_CLASS}>{target}</span>{meta ? <span className={APPROVAL_INLINE_META_CLASS}>{meta}</span> : null}<span className={APPROVAL_ACTIONS_CLASS}>{actions}</span></>
          : <><span ref={targetRef} className={APPROVAL_TARGET_CLASS}>{target}{meta}</span>{serverName ? <span className="ml-auto flex-none"><ServerTagPill name={serverName} tool={serverTool || undefined} /></span> : null}</>}
      </header>
      {children}
      {inline ? null : (
        <footer className={APPROVAL_CARD_FOOTER_CLASS}>
          <span className={APPROVAL_CARD_FOOTER_META_CLASS}>{footerMeta}</span>
          <span className={APPROVAL_ACTIONS_CLASS}>{actions}</span>
        </footer>
      )}
    </div>
  );
  return (
    <article aria-label="等待确认" className={cn(APPROVAL_FRAME_CLASS, className)}>
      {note ? <div className={APPROVAL_TRAY_CLASS}>{card}<p className={APPROVAL_NOTE_CLASS}>{note}</p></div> : card}
    </article>
  );
}
