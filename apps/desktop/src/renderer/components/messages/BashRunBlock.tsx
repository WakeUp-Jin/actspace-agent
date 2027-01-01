import type { MessageBlock } from "@actspace/shared";
import { fileMenuHandler } from "../files/file-context-menu";
import { MarkdownHostContext } from "./markdown/host";
import { detectScriptCommand, elideScriptSource, type ScriptCommand } from "@actspace/shared/runtime-v2";
import { ChevronDown, ChevronRight, Ellipsis, ShieldCheck, ShieldOff, SquareTerminal } from "lucide-react";
import { createContext, useContext, useMemo, useState } from "react";
import { cn } from "../ui/cn";
import { PlainButton } from "../ui/PlainButton";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/Tooltip";
import {
  ApprovalActions,
  ApprovalCard,
  getCommandPrefixGrant,
  ApprovalTailText,
  getApprovalReasonNotes,
  useApprovalDecision,
  useCommandPrefixGrantSuggestion,
} from "./ApprovalParts";
import { ScriptSourceBlock, scriptFileName, scriptSummary } from "./ScriptSourceBlock";
import { getShellCommandHeads, type ShellTokenKind, tokenizeShellCommand } from "./shell-highlight";
import { ToolLogShimmer, ToolShimmerMode } from "./ToolLogShimmer";
import { getToolLogRunningTextAttrs, TOOL_LOG_LINE_TEXT_RUNNING_CLASS } from "./toolLogStyles";

type BashMessage = Extract<MessageBlock, { kind: "bash" }>;

const BASH_RUN_CLASS =
  "message-row bash-run max-w-[var(--conversation-block-max-width)] px-[var(--conversation-text-inset)]";
const BASH_RUN_TOGGLE_CLASS =
  "bash-run-toggle flex w-full max-w-full items-center gap-[7px] overflow-hidden border-0 bg-transparent p-0 text-left text-act-sm font-normal leading-5 text-text-muted";
const BASH_RUN_SUMMARY_CLASS = "bash-run-summary flex-none whitespace-nowrap";
const BASH_COMMAND_PREVIEW_CLASS =
  "bash-command-preview min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap font-normal text-text-faint";
const BASH_RUN_TRAILING_CLASS = "bash-run-trailing inline-flex flex-none items-center gap-[7px]";
const BASH_OUTPUT_SHELL_CLASS =
  "bash-output-shell relative mt-[7px] overflow-auto rounded-act-md border border-line bg-surface-subtle";
const BASH_OUTPUT_MAX_HEIGHT_CLASS = "max-h-[236px]";
// 带脚本代码块的详情放高一些：折叠后的 8 行代码 + 命令头 + 几行输出刚好不用先在容器里滚。
const BASH_SCRIPT_OUTPUT_MAX_HEIGHT_CLASS = "max-h-[460px]";
const BASH_OUTPUT_MENU_CLASS =
  "bash-output-menu absolute right-2 top-2 grid h-6 w-6 place-items-center rounded-act-sm border-0 bg-transparent text-text-faint transition-colors hover:bg-hover-overlay hover:text-text-main focus-visible:bg-selected focus-visible:text-text-main";
const BASH_OUTPUT_TEXT_CLASS =
  "bash-output-text m-0 min-w-0 whitespace-pre-wrap pt-[10px] pr-[38px] pb-3 pl-[var(--conversation-card-padding)] font-mono text-[length:var(--act-font-mono-size,13px)] leading-relaxed text-text-muted [word-break:break-word]";
const BASH_PROMPT_CLASS = "bash-prompt text-text-faint";
const SCRIPT_FILE_LINK_CLASS =
  "script-file-link inline cursor-pointer border-0 bg-transparent p-0 font-mono text-text-muted underline underline-offset-2 hover:text-text-main";
const BASH_INTENT_COMMENT_CLASS =
  "bash-intent-comment font-mono text-[length:var(--act-font-mono-size,13px)] italic leading-relaxed text-text-faint";
const BASH_APPROVAL_INTENT_CLASS = "min-w-0 truncate text-text-muted";
const BASH_APPROVAL_HEADS_CLASS = "bash-approval-heads min-w-0 shrink-[2] truncate";
// act-code-hl 提供随主题翻转的语法色（markdown.css）；命令名用红橙、连接符用蓝，接近终端里的常见配色。
const BASH_APPROVAL_COMMAND_CLASS =
  "bash-approval-command act-code-hl m-0 max-h-[168px] overflow-auto whitespace-pre-wrap px-3 pt-2.5 pb-0.5 font-mono text-[length:var(--act-font-mono-size,13px)] leading-relaxed text-text-main [overflow-wrap:anywhere]";
// 申请出沙箱的理由：命令下面一行次要文字，和底部的「真实环境」一起说明为什么要离开沙盒。
const BASH_APPROVAL_JUSTIFICATION_CLASS =
  "bash-approval-justification m-0 px-3 pt-1 pb-0.5 text-act-sm leading-normal text-text-muted [overflow-wrap:anywhere]";
const SHELL_TOKEN_CLASS: Record<ShellTokenKind, string | undefined> = {
  command: "text-(--md-hl-variable)",
  operator: "text-(--md-hl-function)",
  string: "text-(--md-hl-string)",
  flag: "text-text-muted",
  text: undefined,
};

type OpenWorkspaceFile = (path: string, line?: number) => void;

export function BashRunBlock({
  message,
  replyCompleted = false,
  onExpand,
  onOpenWorkspaceFile,
}: {
  message: BashMessage;
  replyCompleted?: boolean;
  onExpand?: () => void;
  onOpenWorkspaceFile?: OpenWorkspaceFile;
}) {
  if (message.status === "pending") {
    return <BashApprovalBlock message={message} onOpenWorkspaceFile={onOpenWorkspaceFile} />;
  }

  return (
    <BashExecutionBlock
      message={message}
      replyCompleted={replyCompleted}
      onExpand={onExpand}
      onOpenWorkspaceFile={onOpenWorkspaceFile}
    />
  );
}

/** 命令是 `python -c` / heredoc / 脚本文件时的识别结果；命令定稿后不变，按命令文本 memo。 */
function useScriptCommand(command: string): ScriptCommand | undefined {
  return useMemo(() => detectScriptCommand(command), [command]);
}

/** 脚本文件名：工作区内的相对路径可点开到右侧面板；`$ACTSPACE_SCRATCH` 下的临时脚本只显示名字。 */
function ScriptFileName({ path, onOpenWorkspaceFile }: { path: string; onOpenWorkspaceFile?: OpenWorkspaceFile }) {
  const name = scriptFileName(path);
  const { workspaceRoot } = useContext(MarkdownHostContext);
  const openable =
    onOpenWorkspaceFile !== undefined &&
    !path.startsWith("$") &&
    !path.startsWith("/") &&
    !/^[A-Za-z]:[\\/]/.test(path) &&
    !path.split(/[\\/]+/).includes("..");
  if (!openable) {
    return (
      <code className="min-w-0 truncate font-mono" title={path}>
        {name}
      </code>
    );
  }
  return (
    <PlainButton
      className={SCRIPT_FILE_LINK_CLASS}
      title={`在右侧面板打开 ${path}`}
      onClick={() => onOpenWorkspaceFile(path)}
      onContextMenu={fileMenuHandler(workspaceRoot, path)}
    >
      {name}
    </PlainButton>
  );
}

/** 后台 Bash 与后台子 Agent 共用的「后台」标签；状态仍由卡片自身的状态表达。 */
export const BACKGROUND_TAG_CLASS =
  "background-tag inline-flex flex-none items-center rounded-act-sm border border-line bg-surface-subtle px-1.5 py-px text-act-xs leading-4 font-medium text-text-faint";

export function BackgroundTag() {
  return <span className={BACKGROUND_TAG_CLASS}>后台</span>;
}

/** Space 的消息流里工具行不带「后台」标签和沙箱盾牌。 */
export const PlainBashRowContext = createContext(false);

/** 点 bash 行的「后台」标签打开右侧「后台任务」并选中这条命令。只有主会话的消息流提供；没有时标签只是文字。 */
export const BackgroundTaskLinkContext = createContext<((taskId: string) => void) | undefined>(undefined);
const BACKGROUND_TAG_LINK_CLASS =
  "cursor-pointer transition-colors hover:border-line-strong hover:text-text-main focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring";

// 执行环境只用图标表示：沙盒是打勾的盾牌；真实环境是划掉的盾牌，警示色提示命令未受沙盒约束。
// 文字说明放在 aria-label / title 里，悬停可见。
const SANDBOX_TITLE = "沙盒：命令在沙盒内运行";
const REAL_ENV_TITLE = "真实环境：命令在沙盒外运行，可以访问整台电脑的文件和网络";
const BASH_SANDBOX_ICON_CLASS = "bash-sandbox-badge inline-flex flex-none items-center text-success";
const BASH_REAL_ENV_ICON_CLASS = "bash-real-env-badge inline-flex flex-none items-center text-on-warning";
const BASH_NOT_EXECUTED_BADGE_CLASS =
  "bash-not-executed-badge inline-flex flex-none items-center rounded-act-sm border border-line bg-surface-subtle px-1.5 py-px text-act-xs leading-4 font-medium text-text-faint";

export function EnvironmentIcon({ sandboxed, className = "" }: { sandboxed: boolean; className?: string }) {
  const Icon = sandboxed ? ShieldCheck : ShieldOff;
  const title = sandboxed ? SANDBOX_TITLE : REAL_ENV_TITLE;
  return (
    <span
      className={cn(sandboxed ? BASH_SANDBOX_ICON_CLASS : BASH_REAL_ENV_ICON_CLASS, className)}
      role="img"
      aria-label={sandboxed ? "沙盒" : "真实环境"}
      title={title}
    >
      <Icon size={14} aria-hidden="true" />
    </span>
  );
}

// 行尾的执行环境标记（沙盒盾牌 / 划掉的盾牌）只在命令运行中显示，结束后收掉，
// 避免一轮里十几条命令把整列盾牌铺满右侧；环境仍写在展开详情的 `# environment:` 里。
function EnvironmentBadge({
  sandboxed,
  notExecuted,
  status,
}: Pick<BashMessage, "sandboxed" | "notExecuted" | "status">) {
  // 恢复出来的「没派发」摘要已经写了「未执行」，不再重复标签。
  if (notExecuted && status !== "not-started") {
    return <span className={BASH_NOT_EXECUTED_BADGE_CLASS}>未执行</span>;
  }
  if (sandboxed === undefined || status !== "running") return null;
  return <EnvironmentIcon sandboxed={sandboxed} />;
}

function BashExecutionBlock({
  message,
  replyCompleted = false,
  onExpand,
  onOpenWorkspaceFile,
}: {
  message: BashMessage;
  replyCompleted?: boolean;
  onExpand?: () => void;
  onOpenWorkspaceFile?: OpenWorkspaceFile;
}) {
  const [expanded, setExpanded] = useState(!replyCompleted && message.status === "failed");
  const chevron = expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />;
  const summary = getExecutionSummary(message);
  const script = useScriptCommand(message.command);
  // 内联脚本的命令文本就是整段代码，主行改写成「Python 脚本（N 行）」；脚本文件的命令本身很短，照常显示。
  const target =
    script?.source !== undefined ? scriptSummary(script) : remoteBashTarget(message) ?? (message.commandPreview || message.command || "Bash 命令");
  const output = [
    !message.notExecuted && message.stdout ? message.stdout.trimEnd() : "",
    !message.notExecuted && message.stderr ? message.stderr.trimEnd() : "",
    getApprovalReasonNotes(message.reason).join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");
  // 前台执行中 / 后台仍在跑：标题走 shimmer 高光，让用户看出命令正在执行
  const isActive = message.status === "running";
  const openBackgroundTask = useContext(BackgroundTaskLinkContext);
  const plain = useContext(PlainBashRowContext);
  const continuous = useContext(ToolShimmerMode) === "continuous";
  const label = continuous ? `正在运行 ${target}` : summary;
  const commandTitle = script?.source !== undefined ? message.command : target;
  const backgroundTaskId = message.background ? message.backgroundTaskId : undefined;
  // 标签可点时不能嵌在展开按钮里，挪到按钮后面并排。
  const backgroundLink =
    backgroundTaskId && openBackgroundTask && !plain ? (
      <button
        type="button"
        className={cn(BACKGROUND_TAG_CLASS, BACKGROUND_TAG_LINK_CLASS)}
        title="在右侧查看后台任务详情"
        onClick={() => openBackgroundTask(backgroundTaskId)}
      >
        后台
      </button>
    ) : null;

  const toggle = (
    <button
      className={cn(BASH_RUN_TOGGLE_CLASS, backgroundLink && "min-w-0 flex-1", ["failed", "denied", "expired"].includes(message.status) && "text-on-danger")}
      type="button"
      aria-expanded={expanded}
      onClick={() => {
        if (!expanded) onExpand?.();
        setExpanded((value) => !value);
      }}
    >
      {isActive ? (
        <span
          className={cn(continuous ? "min-w-0 truncate" : BASH_RUN_SUMMARY_CLASS, TOOL_LOG_LINE_TEXT_RUNNING_CLASS)}
          title={continuous ? commandTitle : undefined}
          {...getToolLogRunningTextAttrs(label)}
        >
          {label}
          <ToolLogShimmer text={label} />
        </span>
      ) : (
        <span className={BASH_RUN_SUMMARY_CLASS}>{summary}</span>
      )}
      {continuous && isActive ? null : <span className={BASH_COMMAND_PREVIEW_CLASS} title={commandTitle}>{target}</span>}
      <span className={BASH_RUN_TRAILING_CLASS}>
        {plain ? null : <EnvironmentBadge sandboxed={message.sandboxed} notExecuted={message.notExecuted} status={message.status} />}
        {message.background && !backgroundLink && !plain ? <BackgroundTag /> : null}
        {chevron}
      </span>
    </button>
  );

  return (
    <article className={cn(BASH_RUN_CLASS, `is-${message.status}`)}>
      {backgroundLink ? (
        <div className="flex items-center gap-[7px]">
          {toggle}
          {backgroundLink}
        </div>
      ) : (
        toggle
      )}

      {expanded ? (
        <div
          className={cn(BASH_OUTPUT_SHELL_CLASS, script?.source !== undefined ? BASH_SCRIPT_OUTPUT_MAX_HEIGHT_CLASS : BASH_OUTPUT_MAX_HEIGHT_CLASS)}
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <button className={BASH_OUTPUT_MENU_CLASS} type="button" aria-label="打开命令输出操作">
                <Ellipsis size={16} aria-hidden="true" />
              </button>
            </TooltipTrigger>
            <TooltipContent>更多 Bash 输出操作</TooltipContent>
          </Tooltip>
          <pre className={BASH_OUTPUT_TEXT_CLASS}>
            {message.intent ? (
              <span className={BASH_INTENT_COMMENT_CLASS}>
                # {message.intent}
                {"\n"}
              </span>
            ) : null}
            <span className={BASH_PROMPT_CLASS}>$ </span>
            {script ? elideScriptSource(message.command, script) : message.command}
            {script?.path !== undefined ? (
              <>
                {"\n# script: "}
                <ScriptFileName path={script.path} onOpenWorkspaceFile={onOpenWorkspaceFile} />
              </>
            ) : null}
            {message.cwd ? `\n# cwd: ${message.cwd}` : ""}
            {message.backgroundTaskId ? `\n# task: ${message.backgroundTaskId}` : ""}
            {message.outputFilePath ? `\n# output: ${message.outputFilePath}` : ""}
            {!message.notExecuted && message.exitCode != null ? `\n# exit: ${message.exitCode}` : ""}
            {!message.notExecuted && message.durationMs !== undefined ? `\n# duration: ${message.durationMs}ms` : ""}
            {message.notExecuted
              ? "\n# 未执行"
              : message.sandboxed === undefined
                ? ""
                : `\n# environment: ${message.sandboxed ? "沙盒" : "真实环境"}`}
            {message.title && message.title !== "Bash command" && message.title !== message.intent
              ? `\n# summary: ${message.title}`
              : ""}
            {script?.source === undefined && output ? `\n\n${output}` : ""}
          </pre>
          {script?.source !== undefined ? (
            // 内联脚本：正文作为代码块夹在命令头和输出之间，避免在 `$` 行重复整段代码。
            <>
              <div className="px-[var(--conversation-card-padding)] pb-3">
                <ScriptSourceBlock script={script} source={script.source} className="bg-surface" />
              </div>
              {output ? <pre className={cn(BASH_OUTPUT_TEXT_CLASS, "pt-0")}>{output}</pre> : null}
            </>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function BashApprovalBlock({
  message,
  onOpenWorkspaceFile,
}: {
  message: BashMessage;
  onOpenWorkspaceFile?: OpenWorkspaceFile;
}) {
  const decision = useApprovalDecision(message.approvalRequestId);
  const suggestion = useCommandPrefixGrantSuggestion(message.approvalRequestId);
  const script = useScriptCommand(message.command);

  if (decision.resolved) {
    const denied = decision.resolved === "deny";
    return (
      <BashExecutionBlock
        message={{
          ...message,
          status: denied ? "denied" : "running",
          approvalRequestId: undefined,
          sandboxed: denied ? undefined : message.sandboxed,
          notExecuted: denied ? true : undefined,
        }}
        onOpenWorkspaceFile={onOpenWorkspaceFile}
      />
    );
  }

  // 脚本命令的摘要写「运行 Python 脚本（12 行）」而不是命令名列表；正文用代码块代替整段 shell。
  const heads = script ? scriptSummary(script, "运行 ") : getShellCommandHeads(message.command).join(", ");
  // 和成员托盘、执行结果同一个口径：通用确认句不显示，有具体执行目的才显示。
  const justification = getApprovalReasonNotes(message.justification).join("\n");
  return (
    <ApprovalCard
      serverName={decision.serverName} serverTool={decision.serverTool}
      icon={<SquareTerminal size={14} />}
      target={
        <>
          <span className={BASH_APPROVAL_INTENT_CLASS} title={message.intent}>
            {message.intent || "Bash 命令"}
          </span>
          {heads ? <span className={BASH_APPROVAL_HEADS_CLASS}>{heads}</span> : null}
        </>
      }
      divided
      footerMeta={<BashApprovalEnvironment sandboxed={message.sandboxed} cwd={message.cwd} />}
      actions={
        <ApprovalActions
          state={decision}
          primaryLabel="运行"
          suggestion={suggestion}
          sessionDetail={suggestion ? (getCommandPrefixGrant(suggestion) ?? undefined) : undefined}
        />
      }
    >
      <pre className={BASH_APPROVAL_COMMAND_CLASS}>
        <span className={cn(BASH_PROMPT_CLASS, "select-none")}>$ </span>
        {tokenizeShellCommand(script ? elideScriptSource(message.command, script) : message.command).map(
          (token, index) => {
            const className = SHELL_TOKEN_CLASS[token.kind];
            return className ? (
              <span key={index} className={className}>
                {token.text}
              </span>
            ) : (
              token.text
            );
          },
        )}
        {script?.path !== undefined ? (
          <>
            {"\n"}
            <span className={BASH_PROMPT_CLASS}># script: </span>
            <ScriptFileName path={script.path} onOpenWorkspaceFile={onOpenWorkspaceFile} />
          </>
        ) : null}
      </pre>
      {script?.source !== undefined ? (
        <div className="px-3 pt-1.5 pb-0.5">
          <ScriptSourceBlock script={script} source={script.source} />
        </div>
      ) : null}
      {justification ? <p className={BASH_APPROVAL_JUSTIFICATION_CLASS}>{justification}</p> : null}
    </ApprovalCard>
  );
}

/** 底部左侧：执行环境（沙盒 / 真实环境），模型显式指定了工作目录时再跟上 cwd。 */
function BashApprovalEnvironment({ sandboxed, cwd }: Pick<BashMessage, "sandboxed" | "cwd">) {
  const showCwd = Boolean(cwd && cwd !== "." && cwd !== "./");
  if (sandboxed === undefined && !showCwd) return null;
  return (
    <>
      {sandboxed === undefined ? null : <EnvironmentIcon sandboxed={sandboxed} className="bash-approval-environment" />}
      {sandboxed !== undefined && showCwd ? <span aria-hidden="true">·</span> : null}
      {showCwd ? (
        <ApprovalTailText text={cwd as string} className="font-mono" />
      ) : null}
    </>
  );
}

/**
 * 借手（别的服务上执行）的 Bash 行：主进程把标题写成「服务名 · 实际工具」，预览写成「服务名 · 命令」。
 * 折叠行和悬浮文字合起来写「服务名 · 实际工具 · 命令」，认得出执行的是哪个工具；完成后预览本身就是标题，原样返回。
 * 只消费 title / commandPreview 两个展示字段，不从调用参数拼。
 */
export function remoteBashTarget(message: Pick<BashMessage, "title" | "commandPreview">): string | undefined {
  const { title, commandPreview } = message;
  if (!title || !commandPreview || title === commandPreview) return undefined;
  const split = title.lastIndexOf(" · ");
  if (split <= 0) return undefined;
  const prefix = `${title.slice(0, split)} · `;
  if (!commandPreview.startsWith(prefix) || commandPreview.length === prefix.length) return undefined;
  return `${title} · ${commandPreview.slice(prefix.length)}`;
}

function getExecutionSummary(message: BashMessage): string {
  switch (message.status) {
    case "running":
      return "运行";
    // 服务重启后恢复出来的两种状态：没派发不是失败，派发了但没拿到结果要明说未知，都不说「已运行」。
    case "not-started":
      return "未执行";
    case "outcome-unknown":
      return "结果未知";
    case "failed":
      return "运行失败";
    case "denied":
      return "已拒绝";
    case "expired":
      return "已过期";
    case "cancelled":
      return "已停止";
    case "success":
    default:
      return "运行";
  }
}
