import type { ReactNode } from "react";
import { lazy, Suspense, useCallback, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { DocumentReadInfo, MessageBlock } from "@actspace/shared";
import { ToolLogShimmer } from "./ToolLogShimmer";
import { PluginEditApprovalCard, PluginEditResultLine, isPluginEditResult } from "./PluginEditApproval";
import { observeOverflow } from "./overflow-observer";
import {
  ApprovalActions,
  ApprovalPath,
  ApprovalTailText,
  ApprovalPattern,
  ApprovalCard,
  ApprovalReason,
  useApprovalDecision,
  useFileGrantSuggestions,
} from "./ApprovalParts";
import {
  getToolLogRunningTextAttrs,
  TOOL_LOG_LINE_CLASS,
  TOOL_LOG_LINE_ERROR_CLASS,
  TOOL_LOG_LINE_RUNNING_CLASS,
  TOOL_LOG_LINE_TEXT_CLASS,
  TOOL_LOG_LINE_TEXT_RUNNING_CLASS,
} from "./toolLogStyles";

const ComputerUseLine = lazy(() => import("./ComputerUseLine"));

type ToolLogMessage = Extract<MessageBlock, {
  kind: "read" | "search" | "grep" | "glob" | "web_search" | "media_analysis" | "image_generation" | "directory_list" | "delete" | "present" | "tool" | "error";
}>;
export type ToolLogStatus = "pending" | "running" | "completed" | "failed" | "denied" | "aborted" | "outcome-unknown" | undefined;

type FileReadApprovalMessage = Extract<MessageBlock, { kind: "read" | "grep" | "glob" }>;

function FileReadApprovalLine({ message, className }: { message: FileReadApprovalMessage; className?: string }) {
  const suggestions = useFileGrantSuggestions(message.approvalRequestId);
  const decision = useApprovalDecision(message.approvalRequestId);
  const isRead = message.kind === "read";
  return (
    <ApprovalCard
      serverName={decision.serverName} serverTool={decision.serverTool}
      className={className}
      verb={isRead ? "读取" : message.kind === "grep" ? "搜索" : "匹配"}
      target={isRead ? <ApprovalPath path={message.filePath} /> : <ApprovalPattern pattern={message.pattern} scope={message.scope} />}
      meta={<ApprovalReason reason={message.reason} />}
      actions={<ApprovalActions state={decision} primaryLabel="允许" fileSuggestions={suggestions} />}
    />
  );
}

function GenericToolApprovalLine({ message, className }: { message: Extract<MessageBlock, { kind: "tool" }>; className?: string }) {
  const decision = useApprovalDecision(message.approvalRequestId);
  return <ApprovalCard className={className} serverName={decision.serverName} serverTool={decision.serverTool}
    verb="允许执行" target={<ApprovalTailText text={message.title} className="text-text-muted" />}
    meta={<>{message.content ? <ApprovalTailText text={message.content} /> : null}<ApprovalReason reason={message.approvalReason} /></>}
    actions={<ApprovalActions state={decision} primaryLabel="允许" />} />;
}

const TOOL_LOG_LINE_TOOLTIP_CONTAINER_CLASS = "has-overflow-text max-w-full rounded-act-xs outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring";
const TOOL_LOG_LINE_TOOLTIP_OPEN_CLASS = "is-tooltip-open";
const TOOL_LOG_TOOLTIP_CLASS =
  "tool-log-tooltip pointer-events-none absolute left-[var(--conversation-text-inset)] top-[calc(100%_+_6px)] z-40 max-w-[min(720px,calc(100vw_-_96px))] rounded-act-sm border border-line bg-action px-[9px] py-[7px] text-act-xs font-normal leading-relaxed text-on-action shadow-act-popover [overflow-wrap:anywhere] whitespace-normal";

/** 浮层里最多显示几行、多少字，超出的截断。 */
const TOOL_LOG_TOOLTIP_MAX_LINES_CLASS = "line-clamp-6";
export const TOOL_LOG_TOOLTIP_MAX_CHARS = 400;
export function clipTooltipText(text: string): string {
  return text.length > TOOL_LOG_TOOLTIP_MAX_CHARS ? `${text.slice(0, TOOL_LOG_TOOLTIP_MAX_CHARS - 1)}…` : text;
}

function OverflowToolLine({
  className,
  status,
  text,
  title,
}: {
  className: string;
  status: ToolLogStatus;
  text: string;
  /** 行内文字只写了路径的末段时，完整路径放这里。 */
  title?: string;
}) {
  const textRef = useRef<HTMLSpanElement | null>(null);
  const [isOverflowing, setIsOverflowing] = useState(false);
  const [isTooltipOpen, setIsTooltipOpen] = useState(false);

  const updateOverflow = useCallback(() => {
    const element = textRef.current;

    if (!element) {
      setIsOverflowing(false);
      return;
    }

    setIsOverflowing(element.scrollWidth > element.clientWidth);
  }, []);

  useLayoutEffect(() => {
    updateOverflow();

    const element = textRef.current;
    if (!element) {
      return undefined;
    }

    return observeOverflow(element, updateOverflow);
  }, [text, updateOverflow]);

  useLayoutEffect(() => {
    if (!isOverflowing) {
      setIsTooltipOpen(false);
    }
  }, [isOverflowing]);

  return (
    <div
      className={`${className} ${TOOL_LOG_LINE_TOOLTIP_CONTAINER_CLASS}${isOverflowing ? " has-tooltip" : ""}${
        isTooltipOpen ? ` ${TOOL_LOG_LINE_TOOLTIP_OPEN_CLASS}` : ""
      }`}
      tabIndex={isOverflowing ? 0 : undefined}
      aria-label={isOverflowing ? clipTooltipText(text) : undefined}
      onBlur={() => setIsTooltipOpen(false)}
      onFocus={() => {
        if (isOverflowing) {
          setIsTooltipOpen(true);
        }
      }}
      onMouseEnter={() => {
        if (isOverflowing) {
          setIsTooltipOpen(true);
        }
      }}
      onMouseLeave={() => setIsTooltipOpen(false)}
    >
      <span ref={textRef} {...getToolLogLineTextProps(status, text)} title={title && title !== text ? title : undefined}>{text}{status === "running" ? <ToolLogShimmer text={text} /> : null}</span>
      {isOverflowing ? (
        <span className={`${TOOL_LOG_TOOLTIP_CLASS} ${isTooltipOpen ? "block" : "hidden"}`} role="tooltip">
          <span className={TOOL_LOG_TOOLTIP_MAX_LINES_CLASS}>{clipTooltipText(text)}</span>
        </span>
      ) : null}
    </div>
  );
}

export function getToolLogLineClass(status: ToolLogStatus, className?: string) {
  const stateClass = status === "running"
    ? ` ${TOOL_LOG_LINE_RUNNING_CLASS}`
    : status === "failed" || status === "denied" || status === "aborted" || status === "outcome-unknown"
      ? ` ${TOOL_LOG_LINE_ERROR_CLASS}`
      : "";
  return `${TOOL_LOG_LINE_CLASS}${stateClass}${
    className ? ` ${className}` : ""
  }`;
}

export function getToolFailureLabel(status: ToolLogStatus): string | undefined {
  return status === "failed" || status === "denied" || status === "aborted"
    ? status
    : status === "outcome-unknown" ? "结果未知" : undefined;
}

function getToolLogLineTextClass(status: ToolLogStatus) {
  return `${TOOL_LOG_LINE_TEXT_CLASS}${status === "running" ? ` ${TOOL_LOG_LINE_TEXT_RUNNING_CLASS}` : ""}`;
}

export function getToolLogLineTextProps(status: ToolLogStatus, text: string) {
  return status === "running"
    ? { className: getToolLogLineTextClass(status), ...getToolLogRunningTextAttrs(text) }
    : { className: getToolLogLineTextClass(status) };
}

function WebToolBlock({
  displayText,
  status,
  resultUrls,
  contentPreview,
  onExpand,
  className,
}: {
  displayText: string;
  status: ToolLogStatus;
  resultUrls?: string[];
  contentPreview?: string;
  onExpand?: () => void;
  className?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const hasContent = (resultUrls && resultUrls.length > 0) || !!contentPreview || !!onExpand;

  if (status === "running" || !hasContent) {
    return (
      <div className={getToolLogLineClass(status, className)}>
        <span {...getToolLogLineTextProps(status, displayText)}>{displayText}{status === "running" ? <ToolLogShimmer text={displayText} /> : null}</span>
      </div>
    );
  }

  return (
    <article className={`web-tool-block${className ? ` ${className}` : ""}`}>
      <button
        className="web-tool-toggle"
        type="button"
        aria-expanded={expanded}
        onClick={() => { if (!expanded) onExpand?.(); setExpanded((v) => !v); }}
      >
        <span className="web-tool-summary">{displayText}</span>
        {expanded
          ? <ChevronDown size={14} />
          : <ChevronRight size={14} />}
      </button>
      {expanded ? (
        contentPreview ? (
          <pre className="web-tool-content">{contentPreview}</pre>
        ) : (
          <ul className="web-tool-url-list">
            {resultUrls?.map((url, i) => (
              <li key={`${url}-${i}`} className="web-tool-url-item">
                <a href={url} target="_blank" rel="noopener noreferrer">{url}</a>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </article>
  );
}

export function ToolSummary({ action, target, meta }: { action: string; target: string; meta?: string }) {
  return <span className="tool-summary-parts"><span className="tool-summary-action">{action}</span>{" "}<span className="tool-summary-target" title={target}>{target}</span>{meta ? <> <span className="tool-summary-meta">{meta}</span></> : null}</span>;
}

function ResultPreviewBlock({ displayText, status, resultPreview, warning, className, onOpenFile, detail, summaryContent, onExpand }: {
  displayText: string;
  status: ToolLogStatus;
  resultPreview?: string[];
  /** Shown as the first expanded item, in the warning color; enough on its own to make the row expandable. */
  warning?: string;
  className?: string;
  onOpenFile?: () => void;
  detail?: string;
  summaryContent?: ReactNode;
  onExpand?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const canOpenFile = onOpenFile && (status === "completed" || status === undefined);
  const summary = canOpenFile ? (
    <button className="tool-file-link" type="button" onClick={onOpenFile}>{summaryContent ?? displayText}</button>
  ) : <span {...getToolLogLineTextProps(status, displayText)}>{status === "running" ? <>{displayText}<ToolLogShimmer text={displayText} /></> : summaryContent ?? displayText}</span>;
  const detailItems = status === "completed" || status === undefined
    ? resultPreview?.length ? resultPreview : detail ? [detail] : []
    : detail ? [detail] : [];
  const warningItem = warning && (status === "completed" || status === undefined) ? warning : undefined;
  if (status === "running" || (!detailItems.length && !warningItem && !onExpand)) {
    return <div className={`${getToolLogLineClass(status, className)} tool-result-line`}>{summary}</div>;
  }
  return <article className={`tool-result-disclosure${getToolFailureLabel(status) ? " is-error" : ""}${className ? ` ${className}` : ""}`}>
    <div className="tool-result-header">
      {canOpenFile ? summary : null}
      <button className="tool-result-toggle" type="button" aria-label={canOpenFile ? `Show result for ${displayText}` : undefined} aria-expanded={expanded} onClick={() => { if (!expanded) onExpand?.(); setExpanded((value) => !value); }}>
        {canOpenFile ? null : <span className="tool-result-summary">{summaryContent ?? displayText}</span>}
        {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
    </div>
    {expanded ? <ul className="tool-result-list">{warningItem ? <li className="tool-result-item is-warning">{warningItem}</li> : null}{detailItems.map((item, index) => <li key={`${item}-${index}`} className="tool-result-item">{item}</li>)}</ul> : null}
  </article>;
}

// 与后台通知行展开后的原文块同一样式：消息原文要整段看，不按行截断。
const SUBAGENT_TOOL_BODY_CLASS = "mt-1 mb-2 max-h-60 overflow-y-auto whitespace-pre-wrap break-words rounded-act-md bg-surface-subtle px-3.5 py-3 font-mono text-act-xs leading-5 text-text-muted";

/** `send_message` / 停止子智能体的 `task_stop`（老会话 `interrupt_agent`）：「发消息给 ‹描述›」，点描述打开该子智能体，展开看消息原文与结果（front-子Agent与后台任务规范.md §2.1）。 */
function SubagentToolLine({ message, className, onOpenSubagent }: { message: Extract<MessageBlock, { kind: "tool" }>; className?: string; onOpenSubagent?: (agentId: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const link = message.subagentLink!;
  const failed = message.isError || message.status === "failed";
  return <article className={`tool-result-disclosure${failed ? " is-error" : ""}${className ? ` ${className}` : ""}`}>
    <div className="tool-result-header">
      <span className="tool-summary-parts">
        <span className="tool-summary-action">{link.verb}</span>
        {onOpenSubagent
          ? <button className="tool-file-link" type="button" title={`打开子智能体 ${link.target}`} onClick={() => onOpenSubagent(link.agentId)}>{link.target}</button>
          : <span className="tool-summary-target" title={link.target}>{link.target}</span>}
      </span>
      {message.content ? <button className="tool-result-toggle" type="button" aria-label={expanded ? `收起 ${message.title}` : `展开 ${message.title}`} aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
        {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button> : null}
    </div>
    {expanded ? <pre className={SUBAGENT_TOOL_BODY_CLASS}>{message.content}</pre> : null}
  </article>;
}

/** A `read_document` row: the file name is plain text, not a link; the row tail is the page stats or the failure label. */
function DocumentReadLine({ message, document, className, onExpand }: { message: Extract<MessageBlock, { kind: "read" }>; document: DocumentReadInfo; className?: string; onExpand?: () => void }) {
  const failure = getToolFailureLabel(message.status);
  const text = message.status === "running" ? `Read ${document.name}` : message.displayText;
  return <ResultPreviewBlock
    onExpand={message.status === "aborted" ? undefined : onExpand}
    displayText={text}
    summaryContent={<ToolSummary action="Read" target={document.name} meta={failure ?? document.stats} />}
    detail={failure && message.status !== "aborted" ? document.errorText || undefined : undefined}
    status={message.status}
    resultPreview={message.resultPreview}
    warning={document.warning}
    className={className}
  />;
}

export function ToolLogLine({ message, className, onOpenFile, onExpand, onOpenSubagent }: { onExpand?: () => void; message: ToolLogMessage; className?: string; onOpenFile?: (message: Extract<MessageBlock, { kind: "read" }>) => void; onOpenSubagent?: (agentId: string) => void }) {
  if (message.kind === "tool" && (message.toolName === "computer_use" || (message.status !== "pending" && message.computerUse))) {
    return <Suspense fallback={<div className={getToolLogLineClass(undefined, className)}>操控电脑</div>}>
      <ComputerUseLine message={message} className={className} />
    </Suspense>;
  }
  if (message.kind === "tool" && message.status === "pending" && message.approvalRequestId) {
    return message.toolName === "plugin_edit_submit"
      ? <PluginEditApprovalCard message={message} className={className} />
      : <GenericToolApprovalLine message={message} className={className} />;
  }
  if (message.kind === "tool" && !message.isError && isPluginEditResult(message)) return <PluginEditResultLine message={message} className={className} />;
  if (message.kind === "tool" && message.subagentLink) return <SubagentToolLine message={message} className={className} onOpenSubagent={onOpenSubagent} />;
  if ((message.kind === "read" || message.kind === "grep" || message.kind === "glob") && message.status === "pending") return <FileReadApprovalLine message={message} className={className} />;
  if (message.kind === "read" && message.document) return <DocumentReadLine message={message} document={message.document} className={className} onExpand={onExpand} />;
  if (message.kind === "read") {
    const failure = getToolFailureLabel(message.status);
    const text = `Read ${message.filePath}${message.range ? ` ${message.range}` : ""}`;
    return <ResultPreviewBlock onExpand={onExpand} displayText={text} summaryContent={<ToolSummary action="Read" target={message.filePath} meta={failure ?? message.range} />} detail={failure ? message.displayText : undefined} status={message.status} resultPreview={message.resultPreview} className={className} onOpenFile={onOpenFile ? () => onOpenFile(message) : undefined} />;
  }

  if (message.kind === "search") {
    const failure = getToolFailureLabel(message.status);
    const text = `Searched files ${message.scope ? `${message.scope} ` : ""}for ${message.query}`;
    return <ResultPreviewBlock onExpand={onExpand} displayText={text} summaryContent={<ToolSummary action="Searched files" target={`${message.scope ? `${message.scope} ` : ""}for ${message.query}`} meta={failure} />} detail={failure ? message.displayText : undefined} status={message.status} resultPreview={message.resultPreview} className={className} />;
  }

  if (message.kind === "grep") {
    const failure = getToolFailureLabel(message.status);
    if (failure || message.resultPreview?.length || onExpand) return <ResultPreviewBlock onExpand={onExpand} displayText={`Grep ${message.pattern}${message.scope ? ` in ${message.scope}` : ""}`} summaryContent={<ToolSummary action="Grep" target={`${message.pattern}${message.scope ? ` in ${message.scope}` : ""}`} meta={failure} />} detail={failure ? message.displayText : undefined} status={message.status} resultPreview={message.resultPreview} className={className} />;
    return (
      <OverflowToolLine
        className={getToolLogLineClass(message.status, className)}
        status={message.status}
        text={message.status && message.status !== "running" && message.status !== "completed" ? message.displayText : `Grep ${message.pattern}${message.scope ? ` in ${message.scope}` : ""}`}
      />
    );
  }

  if (message.kind === "glob") {
    const failure = getToolFailureLabel(message.status);
    if (failure || message.resultPreview?.length || onExpand) return <ResultPreviewBlock onExpand={onExpand} displayText={`Glob ${message.pattern}${message.scope ? ` in ${message.scope}` : ""}`} summaryContent={<ToolSummary action="Glob" target={`${message.pattern}${message.scope ? ` in ${message.scope}` : ""}`} meta={failure} />} detail={failure ? message.displayText : undefined} status={message.status} resultPreview={message.resultPreview} className={className} />;
    return (
      <OverflowToolLine
        className={getToolLogLineClass(message.status, className)}
        status={message.status}
        text={message.status && message.status !== "running" && message.status !== "completed" ? message.displayText : `Glob ${message.pattern}${message.scope ? ` in ${message.scope}` : ""}`}
      />
    );
  }

  if (message.kind === "web_search") {
    return (
      <WebToolBlock
        onExpand={onExpand}
        displayText={message.displayText}
        status={message.status}
        resultUrls={message.resultUrls}
        contentPreview={message.contentPreview}
        className={className}
      />
    );
  }

  if (message.kind === "media_analysis") {
    const lineClassName = getToolLogLineClass(message.status, className);
    return (
      <div className={lineClassName}>
        <span {...getToolLogLineTextProps(message.status, message.displayText)}>
          {message.displayText}
          {message.status === "running" ? <ToolLogShimmer text={message.displayText} /> : null}
        </span>
      </div>
    );
  }

  if (message.kind === "image_generation") {
    const count = message.status === "running"
      ? message.requestedCount
      : message.generatedCount ?? message.requestedCount;
    const action = message.status === "running"
      ? "Generate image"
      : message.status === "failed"
        ? "Generate image failed"
        : "Generated image";
    const countLabel = message.status === "partial"
      ? `${count}/${message.requestedCount}`
      : String(count);
    const text = [action, message.size, countLabel, message.promptPreview, message.model]
      .filter(Boolean)
      .join(" · ");
    const status: ToolLogStatus = message.status === "running"
      ? "running"
      : message.status === "failed"
        ? "failed"
        : "completed";
    return <ResultPreviewBlock onExpand={onExpand} displayText={text} status={status} detail={message.errorMessage ?? message.warning} className={className} />;
  }

  if (message.kind === "directory_list") {
    const failure = getToolFailureLabel(message.status);
    const count = message.entryCount !== undefined ? `(${message.entryCount} entries)` : undefined;
    const text = `Listed ${message.path}${count ? ` ${count}` : ""}`;
    return <ResultPreviewBlock onExpand={onExpand} displayText={text} summaryContent={<ToolSummary action="Listed" target={message.path} meta={failure ?? count} />} detail={failure ? message.displayText : undefined} status={message.status} resultPreview={message.resultPreview} className={className} />;
  }

  if (message.kind === "delete") {
    const status = message.status === "pending" ? "running" : message.status;
    return (
      <OverflowToolLine
        className={getToolLogLineClass(status, className)}
        status={status}
        text={message.displayText}
        title={message.filePath}
      />
    );
  }

  if (message.kind === "present") {
    const names = message.files.map((file) => file.path.split(/[\\/]/).pop() || file.path).join(", ");
    const action = message.status === "running" ? "Presenting" : message.status === "completed" ? "Presented" : "Present failed";
    return (
      <OverflowToolLine
        className={getToolLogLineClass(message.status, className)}
        status={message.status}
        text={names ? `${action} ${names}` : message.displayText}
      />
    );
  }

  if (message.kind === "error") {
    return <div className={`${TOOL_LOG_LINE_CLASS} ${TOOL_LOG_LINE_ERROR_CLASS}${className ? ` ${className}` : ""}`}>{message.title}: {message.content}</div>;
  }

  const status = message.status === "pending" ? "running" : message.status;
  // 失败时不把原始报错（多是英文的参数校验信息）拼进标题行：写「标题 · 失败」，报错收进展开项。
  // 拒绝（denied）的说明是我们自己写的中文短句，仍留在一行里。
  if (message.content && status !== "denied" && (message.isError || status === "failed")) {
    return <ResultPreviewBlock displayText={`${message.title} · 失败`} status="failed" detail={message.content} className={className} />;
  }
  return (
    <OverflowToolLine
      className={getToolLogLineClass(status, className)}
      status={status}
      text={message.content ? `${message.title}: ${message.content}` : message.title}
    />
  );
}
