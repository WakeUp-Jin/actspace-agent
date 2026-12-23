import { useContext, useState } from "react";
import { ChevronRight, RotateCcw } from "lucide-react";
import { agentMessageBody, subagentActivationStatusLabel, type MessageBlock } from "@actspace/shared";
import { Button } from "../ui/Button";
import { useRunTargetContext } from "../../target/run-target-context";
import { BackgroundTaskLinkContext } from "./BashRunBlock";
import { spaceNoticeBody, spaceNoticeLabel } from "../space/model/space-notices";
import { pluginEditNoticeLabel } from "./plugin-edit-model";
import { cn } from "../ui/cn";

type BackgroundNoticeMessage = Extract<MessageBlock, { kind: "background_notice" }>;

// 空闲会话被收件箱通知唤醒的那一轮的开头：一条细分隔线，点开看内容（Bash 是通知原文，子智能体是结论或来信正文）。
// 展开开关是分隔线中间的一段文字，与压缩分隔行一样用原生 button，不套 Button 的填充样式。
const BLOCK_CLASS = "message-row background-notice-row w-full px-[var(--conversation-text-inset)] animate-[rise-in_220ms_ease_both] [overflow-anchor:none]";
const DIVIDER_CLASS = "flex w-full items-center gap-3 py-2.5 text-act-xs leading-4 font-medium text-text-faint";
const DIVIDER_LINE_CLASS = "h-px min-w-6 flex-1 bg-line";
const TOGGLE_CLASS =
  "inline-flex min-w-0 items-center gap-1 rounded-act-xs px-1 py-0.5 transition-colors duration-(--motion-fast) hover:text-text-main focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring";
const TEXT_CLASS = "min-w-0 overflow-hidden text-ellipsis whitespace-nowrap";
const CHEVRON_CLASS = "shrink-0 transition-transform duration-(--motion-fast) motion-reduce:transition-none";
const BODY_CLASS =
  "mb-2 max-h-60 overflow-y-auto whitespace-pre-wrap break-words rounded-act-md bg-surface-subtle px-3.5 py-3 font-mono text-act-xs leading-5 text-text-muted animate-[rise-in_180ms_ease_both] [overflow-anchor:none]";

const STATUS_LABELS: Record<string, string> = { completed: "已完成", failed: "失败", stopped: "已停止", lost: "已失联", output_match: "输出匹配", subscription_stopped: "输出订阅已停止" };

/** 插件修改的结果：「插件修改 ‹修改名› 已生效」「… 未生效 · 加载失败」。子智能体一次激活结束：「子智能体 ‹描述› 已完成」；子智能体发来消息：「‹描述› 发来消息」；Space 里读到的消息：「‹发信人› 发来消息」「外面来的消息」；Bash 照旧（front-子Agent与后台任务规范.md §2.1）。 */
export function backgroundNoticeLabel(message: Pick<BackgroundNoticeMessage, "taskKind" | "title" | "status" | "content">): string {
  if (message.taskKind === "space") return spaceNoticeLabel(message);
  if (message.taskKind === "subagent") return `子智能体 ${message.title} ${subagentActivationStatusLabel(message.status)}`;
  if (message.taskKind === "agent_message") return `${message.title} 发来消息`;
  if (message.taskKind === "plugin-edit") return pluginEditNoticeLabel(message);
  if (message.taskKind === "evaluation") return message.status === "evaluation-worse" ? `${message.title} · 变差，已退回` : message.title;
  return `后台任务 · ${message.taskKind === "agent" ? "Agent" : message.taskKind === "pwsh" ? "PowerShell" : "Bash"}: ${message.title} · ${STATUS_LABELS[message.status] ?? message.status}`;
}

/** 展开后显示的内容：子智能体完成看结论（没有就看 summary），来信看正文，Bash 看通知原文。 */
export function backgroundNoticeBody(message: Pick<BackgroundNoticeMessage, "taskKind" | "content" | "status">): string {
  if (message.taskKind === "subagent") {
    // 新通知（登记表的 `<task_notification>`）里结论保持原文；老会话的 `<subagent_notification>` 里结论是转义过的。
    const closing = xmlText(message.content, "closing_message", !message.content.startsWith("<task_notification>"));
    const summary = xmlText(message.content, "summary");
    const note = xmlText(message.content, "note");
    return [closing && closing !== "(no closing message)" ? closing : summary, note].filter(Boolean).join("\n\n") || message.content;
  }
  if (message.taskKind === "agent_message") return agentMessageBody(message.content);
  if (message.taskKind === "space") return spaceNoticeBody(message);
  return message.content;
}

/** 通知里一个标签的文字（通知生成时转义了 `& < >`，这里还原；原文标签不还原）。 */
function xmlText(content: string, tag: string, escaped = true): string | undefined {
  const value = new RegExp(`<${tag}>\\n?([\\s\\S]*?)\\n?</${tag}>`).exec(content)?.[1]?.trim();
  if (!value) return undefined;
  return escaped ? value.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&") : value;
}

export function BackgroundNoticeRow({ message, onOpenSubagent }: { message: BackgroundNoticeMessage; onOpenSubagent?: (agentId: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const label = backgroundNoticeLabel(message);
  // 两种子智能体通知的 taskId 都是子智能体 id（agent_message 是发送方）。
  const openable = onOpenSubagent && (message.taskKind === "subagent" || message.taskKind === "agent_message");
  // Bash 通知的 taskId 是后台命令 id，在右侧「后台任务」里按它定位（本机和远端会话都一样）。
  const openBackgroundTask = useContext(BackgroundTaskLinkContext);
  // 本机会话的后台任务已有 Bash 卡片上的入口；通知行的按钮只给远端会话（它们没有那张卡片）。
  const { target } = useRunTargetContext();
  const openableTask = openBackgroundTask && target.kind === "remote" && (message.taskKind === "bash" || message.taskKind === "pwsh");
  return (
    <article className={BLOCK_CLASS}>
      <div className={DIVIDER_CLASS}>
        <span className={DIVIDER_LINE_CLASS} aria-hidden="true" />
        <button type="button" className={TOGGLE_CLASS} aria-expanded={expanded} title={label} onClick={() => setExpanded((value) => !value)}>
          <RotateCcw size={12} className="shrink-0" aria-hidden="true" />
          <span className={TEXT_CLASS}>{label}</span>
          <ChevronRight size={12} className={cn(CHEVRON_CLASS, expanded && "rotate-90")} aria-hidden="true" />
        </button>
        <span className={DIVIDER_LINE_CLASS} aria-hidden="true" />
      </div>
      {expanded ? <pre className={BODY_CLASS}>{backgroundNoticeBody(message)}</pre> : null}
      {expanded && openable ? <div className="mb-2 flex justify-end"><Button size="xs" variant="ghost" onClick={() => onOpenSubagent(message.taskId)}>打开子智能体</Button></div> : null}
      {expanded && openableTask ? <div className="mb-2 flex justify-end"><Button size="xs" variant="ghost" onClick={() => openBackgroundTask(message.taskId)}>打开后台任务</Button></div> : null}
    </article>
  );
}
