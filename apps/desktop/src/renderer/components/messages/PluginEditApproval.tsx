/**
 * 插件修改审批（`plugin_edit_submit`）：对话里的一张一行卡，只有「批准」和「拒绝」。
 *
 * 这一行是「修改插件 修改名 · 做什么 · +N -M」，行尾可选一条关键事实（Host 插件、Host 能力、内核插件、替换或停用内置、生效时机）；
 * 「查看改动」展开目的、事实行、改动摘要、文件清单（点一行看 diff）和"没有隔离"的固定提示（有插件代码文件才显示）。拒绝理由点「拒绝」才展开。
 * 审批结束后卡片收成一行：目的、结果和生效时机；还在等（空闲后生效、等待重启）时带「立即重启」。
 * 最终结果（已生效、未生效 · 加载失败）来自会话里 `kind: "plugin-edit"` 的结果通知，未生效时可以展开看错误。
 * 规则见 docs/design-docs/frontend/front-中间消息区规范.md「插件修改审批卡」。
 */
import { useEffect, useState, type ReactNode } from "react";
import { ChevronRight, Puzzle, TriangleExclamationPoint } from "lucide-react";
import type { MessageBlock } from "@actspace/shared";
import type { PluginEditReview, PluginEditReviewFile } from "@actspace/shared/runtime-v2";
import { approvalsApi } from "../../api/approvals";
import { Button } from "../ui/Button";
import { PlainButton } from "../ui/PlainButton";
import { RestartAppButton } from "../extensions/RestartAppButton";
import { usePluginEditOutcome } from "./plugin-edit-outcome-context";
import { ApprovalCard, ApprovalError, getApprovalReasonNotes, useApprovalDecision, type ApprovalDecisionState } from "./ApprovalParts";
import { UnifiedDiffLines } from "./FileDiffBlock";
import { ContextChangeEntries } from "../context-changes/ContextChangeEntries";
import { filesBesidesContext, signedChars, totalResidentDelta } from "../context-changes/context-change-model";
import { TOOL_LOG_LINE_CLASS, TOOL_LOG_LINE_ERROR_CLASS } from "./toolLogStyles";
import { FILE_STATUS_TEXT, PLUGIN_EDIT_FIXED_WARNING, baselineText, countDiff, describeResult, hasPluginCode, headlineText, keyFactText, parsePluginEditResult, sharedBundlePrefix, timingText, totalDiff, type PluginEditResultView } from "./plugin-edit-model";
import { cn } from "../ui/cn";

type ToolBlock = Extract<MessageBlock, { kind: "tool" }>;

const CHIP = "whitespace-nowrap rounded-full px-2 py-px text-act-xxs";

/** 待审批请求里带的审阅内容；读到之前、或这个 Host 没带时是 undefined。 */
function usePluginEditReview(requestId: string | undefined): PluginEditReview | undefined {
  const [result, setResult] = useState<{ requestId: string; review?: PluginEditReview }>();
  useEffect(() => {
    let active = true;
    if (requestId) {
      void approvalsApi.listPending().then((pending) => {
        if (active) setResult({ requestId, review: pending.find((item) => item.requestId === requestId)?.review });
      }).catch(() => undefined);
    }
    return () => { active = false; };
  }, [requestId]);
  return result !== undefined && result.requestId === requestId ? result.review : undefined;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline gap-3">
      <span className="w-14 flex-none text-act-xs text-text-faint">{label}</span>
      <div className="min-w-0 flex-1 text-act-sm text-text-main">{children}</div>
    </div>
  );
}

function FileRow({ file, id, prefix }: { file: PluginEditReviewFile; id: string; prefix: string | null }) {
  const [open, setOpen] = useState(false);
  const count = countDiff(file.diff);
  const shown = prefix && file.path.startsWith(prefix) ? file.path.slice(prefix.length) : file.path;
  const slash = shown.lastIndexOf("/");
  const dir = slash < 0 ? "" : shown.slice(0, slash + 1);
  const base = slash < 0 ? shown : shown.slice(slash + 1);
  return (
    <div>
      <PlainButton
        aria-expanded={open}
        title={file.path}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full min-w-0 items-center gap-1.5 rounded-act-sm px-1 py-1 text-act-sm hover:bg-hover-overlay"
      >
        <ChevronRight size={12} aria-hidden="true" className={cn("flex-none text-text-faint transition-transform", open && "rotate-90")} />
        <span className="flex-none text-act-xs text-text-faint">{FILE_STATUS_TEXT[file.status]}</span>
        <span className="flex min-w-0 flex-1 font-mono text-act-xs">
          {dir ? <span className="min-w-0 truncate text-text-faint">{dir}</span> : null}
          <span className="max-w-full shrink-0 truncate text-text-main">{base}</span>
        </span>
        {file.baseline === "builtin" ? <span className={cn(CHIP, "flex-none bg-surface-subtle text-text-muted")}>和内置的比较</span> : null}
        {file.truncated ? <span className={cn(CHIP, "flex-none bg-warning-soft text-on-warning")}>内容过长，已截断</span> : null}
        <span className="flex-none font-mono text-act-xs"><span className="diff-additions">+{count.added}</span><span className="diff-deletions">-{count.removed}</span></span>
      </PlainButton>
      {open ? (
        <div className="mx-1 mb-1">
          <p className="text-act-xs text-text-faint">{baselineText(file)}</p>
          {file.diff.trim() === "" ? <p className="py-1 text-act-xs text-text-faint">没有可显示的内容</p> : <UnifiedDiffLines diff={file.diff} keyPrefix={id} />}
          {file.truncated ? <p className="text-act-xs text-on-warning">内容过长，已截断，只显示前 {file.diff.split("\n").length} 行。</p> : null}
        </div>
      ) : null}
    </div>
  );
}

/** 「查看改动」展开的内容：目的、事实行、改动摘要、文件清单、固定提示。 */
function ReviewDetails({ review, requestId }: { review: PluginEditReview; requestId: string }) {
  const contextChanges = review.changes?.context ?? [];
  // 条目行已经写出了上下文文件的改动，文件清单里不再重复。
  const files = filesBesidesContext(review.files, contextChanges);
  const total = totalDiff(files);
  const prefix = sharedBundlePrefix(files);
  return (
    <div className="flex flex-col gap-2.5 border-t border-line px-3 py-2.5">
      <p className="text-act-sm text-text-muted">{review.purpose}</p>
      <div className="flex flex-col gap-0.5">
        <Row label="生效"><span className={review.effective === "next-step" ? undefined : "text-on-warning"}>{timingText(review.effective)}</span></Row>
        {review.kernelPlugins.length > 0 ? <Row label="内核插件"><span className="font-mono text-act-xs">{review.kernelPlugins.join("、")}</span></Row> : null}
        {review.hostPlugins.length > 0 ? <Row label="Host 插件"><span className="font-mono text-act-xs">{review.hostPlugins.join("、")}</span></Row> : null}
        {review.hostCapabilities.length > 0 ? <Row label="Host 能力"><span className="font-mono text-act-xs">{review.hostCapabilities.join("、")}</span></Row> : null}
        {contextChanges.length > 0 ? <Row label="常驻"><span className="tabular-nums">{totalResidentDelta(contextChanges) === 0 ? "不变" : `${signedChars(totalResidentDelta(contextChanges))} 字符`}</span></Row> : null}
        {review.summary.length > 0 ? <Row label="改动"><ul className="flex flex-col gap-0.5">{review.summary.map((line, index) => <li key={index}>{line}</li>)}</ul></Row> : null}
      </div>
      {contextChanges.length > 0 ? (
        <div data-testid="context-changes">
          <div className="mb-0.5 px-1 text-act-xs text-text-faint">{contextChanges.length} 个文本条目</div>
          <ContextChangeEntries changes={contextChanges} keyPrefix={requestId} />
        </div>
      ) : null}
      {files.length > 0 ? <div>
        <div className="mb-0.5 flex items-center justify-between gap-2 px-1 text-act-xs text-text-faint">
          <span className="min-w-0 truncate">{prefix ? <><span className="font-mono">{prefix}</span> · </> : null}{files.length} 个文件</span>
          <span className="flex-none font-mono"><span className="diff-additions">+{total.added}</span><span className="diff-deletions">-{total.removed}</span></span>
        </div>
        {files.map((file) => <FileRow key={file.path} file={file} prefix={prefix} id={`${requestId}-${file.path}`} />)}
      </div> : null}
      {hasPluginCode(review.files) ? (
        <p className="flex items-start gap-1.5 px-1 text-act-xs text-text-faint">
          <TriangleExclamationPoint size={13} aria-hidden="true" className="mt-px flex-none text-on-warning" />
          <span>{PLUGIN_EDIT_FIXED_WARNING}</span>
        </p>
      ) : null}
    </div>
  );
}

/** 这一行的目标部分：修改名、做什么（先截断，最窄留 3rem，宽度不计入最窄宽度）、行数。 */
function ReviewLine({ review }: { review: PluginEditReview }) {
  const total = totalDiff(review.files);
  const headline = headlineText(review);
  return <>
    <span className="flex-none whitespace-nowrap font-semibold text-text-main">{review.edit}</span>
    <span className="flex-none text-text-subtle">·</span>
    <span className="w-0 min-w-12 grow truncate text-text-muted" title={headline}>{headline}</span>
    <span className="flex-none text-text-subtle">·</span>
    <span className="flex-none font-mono text-act-xs"><span className="diff-additions">+{total.added}</span><span className="diff-deletions">-{total.removed}</span></span>
  </>;
}

/** 行尾的关键事实，窄时整段换到下一行；独占一行还放不下时才截断（`title` 是完整文字）。 */
function KeyFact({ text }: { text: string }) {
  return <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap"><span className="flex-none text-text-subtle">·</span><span className="min-w-0 truncate text-on-warning" title={text}>{text}</span></span>;
}

function Actions({ state, rejecting, reason, onRejecting, details }: {
  state: ApprovalDecisionState;
  rejecting: boolean;
  reason: string;
  onRejecting: (value: boolean) => void;
  /** 有审阅内容时才有「查看改动」。 */
  details?: { open: boolean; toggle: () => void };
}) {
  const toggle = details
    ? <Button variant="ghost" size="xs" shape="pill" aria-expanded={details.open} onClick={details.toggle}>{details.open ? "收起" : "查看改动"}</Button>
    : null;
  if (rejecting) {
    return <>
      <ApprovalError state={state} />
      {toggle}
      <Button variant="ghost" size="xs" shape="pill" disabled={state.disabled} onClick={() => onRejecting(false)}>取消</Button>
      <Button variant="danger-solid" size="xs" shape="pill" busy={state.submitting === "deny"} disabled={state.disabled} onClick={() => void state.decide("deny", undefined, reason.trim() || undefined)}>拒绝修改</Button>
    </>;
  }
  return <>
    <ApprovalError state={state} />
    {toggle}
    <Button variant="ghost" size="xs" shape="pill" disabled={state.disabled} onClick={() => onRejecting(true)}>拒绝</Button>
    <Button variant="accent" size="xs" shape="pill" busy={state.submitting === "once"} disabled={state.disabled} onClick={() => void state.decide("once")}>批准</Button>
  </>;
}

/** 审批中的一行卡；review 还没读到（或这个 Host 没带）时这一行写「修改插件 目的」，没有「查看改动」，不让审批卡住。 */
export function PluginEditApprovalCard({ message, className }: { message: ToolBlock; className?: string }) {
  const decision = useApprovalDecision(message.approvalRequestId);
  const review = usePluginEditReview(message.approvalRequestId);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [open, setOpen] = useState(false);
  const purpose = review?.purpose ?? (getApprovalReasonNotes(message.approvalReason).join("\n") || message.title);
  const fact = review ? keyFactText(review) : null;

  if (decision.resolved === "deny") {
    return <PluginEditDoneLine className={className} view={describeResult({ application: "rejected" })} purpose={purpose} />;
  }
  if (decision.resolved) {
    // 批准后 Host 还要构建和加载，结果出来之前只说「已批准」；生效时机等工具结果到了再显示。
    return <PluginEditDoneLine className={className} view={{ verb: "修改插件", result: "已批准", tone: "ok", restart: false }} purpose={purpose} />;
  }
  return (
    <ApprovalCard
      inline
      className={className}
      icon={<Puzzle size={14} />}
      verb="修改插件"
      target={review ? <ReviewLine review={review} /> : <span className="w-0 min-w-12 grow truncate text-text-muted" title={purpose}>{purpose}</span>}
      meta={review && fact ? <KeyFact text={fact} /> : undefined}
      actions={<Actions state={decision} rejecting={rejecting} reason={reason} onRejecting={setRejecting} details={review ? { open, toggle: () => setOpen((value) => !value) } : undefined} />}
    >
      {rejecting ? (
        <div className="px-3 pb-2">
          <input
            type="text"
            aria-label="拒绝理由"
            placeholder="拒绝理由（选填，会告诉 Agent）"
            value={reason}
            autoFocus
            onChange={(event) => setReason(event.target.value)}
            className="h-8 w-full rounded-act-sm border border-line bg-surface px-2.5 text-act-sm text-text-main outline-none placeholder:text-text-faint focus:border-line-strong focus:ring-2 focus:ring-focus-ring/20"
          />
        </div>
      ) : null}
      {review && open ? <ReviewDetails review={review} requestId={message.approvalRequestId ?? message.id} /> : null}
    </ApprovalCard>
  );
}

const TONE_CLASS: Record<PluginEditResultView["tone"], string> = { ok: "text-success", wait: "text-on-warning", denied: "text-text-faint", failed: "text-danger" };
const DETAIL_CLASS = "mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-act-sm bg-surface-subtle px-2.5 py-2 font-mono text-act-xxs text-text-muted";

/** 审批结束后的一行：「修改插件 目的 · 结果 · 生效时机」，还在等时带「立即重启」，未生效时可以展开看错误。 */
export function PluginEditDoneLine({ view, purpose, restartable = false, className }: { view: PluginEditResultView; purpose: string; restartable?: boolean; className?: string }) {
  const [open, setOpen] = useState(false);
  const timingTone = view.timingTone ?? (view.restart || restartable ? "wait" : "ok");
  const line = (
    <div className={cn(TOOL_LOG_LINE_CLASS, view.tone === "failed" && TOOL_LOG_LINE_ERROR_CLASS, "flex-wrap", className)}>
      <span className="flex-none">{view.verb}</span>
      <span className="min-w-0 truncate text-text-faint" title={purpose}>{purpose}</span>
      <span className="flex-none text-text-subtle">·</span>
      <span className={cn("flex-none", TONE_CLASS[view.tone])}>{view.result}</span>
      {view.timing ? <><span className="flex-none text-text-subtle">·</span><span className={cn("flex-none", TONE_CLASS[timingTone])}>{view.timing}</span></> : null}
      {view.detail ? (
        <PlainButton aria-expanded={open} onClick={() => setOpen((value) => !value)} className="flex flex-none items-center gap-0.5 rounded-act-sm text-text-faint hover:text-text-main">
          <ChevronRight size={12} aria-hidden="true" className={cn("flex-none transition-transform", open && "rotate-90")} />
          {open ? "收起错误" : "展开看错误"}
        </PlainButton>
      ) : null}
      {view.restart || restartable ? <RestartAppButton /> : null}
    </div>
  );
  if (!view.detail || !open) return line;
  return <div>{line}<pre className={DETAIL_CLASS}>{view.detail}</pre></div>;
}

/** 已完成的 plugin_edit_submit 结果块：不是这个工具的结果返回 null，让调用方走普通的工具行。 */
export function PluginEditResultLine({ message, className }: { message: ToolBlock; className?: string }) {
  const outcome = usePluginEditOutcome(message.id);
  const result = parsePluginEditResult(message);
  if (result === null) return null;
  return <PluginEditDoneLine className={className} view={describeResult(result, outcome)} purpose={result.purpose ?? "插件修改"} />;
}

export function isPluginEditResult(message: ToolBlock): boolean {
  return parsePluginEditResult(message) !== null;
}
