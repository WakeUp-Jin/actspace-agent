import { subagentActivationStatusLabel, type MessageBlock } from "@actspace/shared";
import { formatElapsed } from "../../../sessions/composer-state";
import { cx } from "../../../ui/cx";

// 共享选择器里的英文状态文案（desktop 原样显示），这里换成中文。
const STATUS_TEXT: Readonly<Record<string, string>> = { Stopped: "已停止", "Operating Space · Expanding": "思考中…" };

const NOTICE_STATUS: Readonly<Record<string, string>> = { completed: "已完成", failed: "失败", stopped: "已停止", lost: "已失联", output_match: "输出匹配", subscription_stopped: "输出订阅已停止" };

function noticeText(block: { readonly taskKind: string; readonly title: string; readonly status: string }): string {
  if (block.taskKind === "subagent") return `子智能体 ${block.title} ${subagentActivationStatusLabel(block.status)}`;
  if (block.taskKind === "agent_message") return `${block.title} 发来消息`;
  if (block.taskKind === "plugin-edit") return block.status === "applied" ? `${block.title} 已生效` : `${block.title} 未生效 · ${block.status === "merge-failed" ? "合并失败" : "加载失败"}`;
  if (block.taskKind === "evaluation") return block.status === "evaluation-worse" ? `${block.title} · 变差，已退回` : block.title;
  return `后台任务 · ${block.taskKind === "agent" ? "Agent" : "Bash"}: ${block.title} · ${NOTICE_STATUS[block.status] ?? block.status}`;
}

/** 状态提示、上下文压缩与后台任务唤醒分隔线。 */
export function EventRow({ block }: { readonly block: Extract<MessageBlock, { kind: "status" | "context_compaction" | "background_notice" }> }) {
  if (block.kind === "status") {
    return <p className={cx("m-0 text-act-sm", block.tone === "error" ? "text-danger" : "text-text-faint")}>{STATUS_TEXT[block.content] ?? block.content}</p>;
  }
  const text = block.kind === "background_notice"
    ? noticeText(block)
    : block.status === "running" ? "正在压缩上下文…" : block.status === "failed" ? `压缩失败${block.errorMessage ? `：${block.errorMessage}` : ""}` : `上下文已压缩${block.durationMs ? ` · ${formatElapsed(block.durationMs)}` : ""}`;
  return (
    <div className="flex items-center gap-3 text-act-xs text-text-faint" role="separator">
      <span className="h-px flex-1 bg-line" />
      <span className={cx("min-w-0 truncate", block.kind === "context_compaction" && block.status === "running" && "shimmer-text")}>{text}</span>
      <span className="h-px flex-1 bg-line" />
    </div>
  );
}

/** 等模型首个输出时的占位。 */
export function ThinkingWait() {
  return <div className="tl"><span className="shimmer-text">思考中</span></div>;
}
