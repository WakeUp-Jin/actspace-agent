import type { ReactNode } from "react";
import { Server } from "lucide-react";
import type { MessageBlock } from "@actspace/shared";
import type { HandOrigin } from "@actspace/shared/host-protocol";
import { resolveServerName, useHandViews } from "../../target/hand-directory";

// 远端工具行的服务器标签（agent-core-seed-and-hand.md 第 12 节，front-中间消息区规范「远端工具的服务器标签」）：
// 执行中、完成后、失败后、拒绝 / 中止 / 取消、重新打开历史会话都挂在行尾，写「服务名 · 实际工具」；等审批时由审批卡自己带。
// Bash 行的标题已经带「服务名 · 实际工具」（主进程的借用展示、packages/client 的 tool-card）：按实际可见的来源和工具去重，
// 看得见就不再叠一个标签（失败、拒绝同规则），看不见的行仍然标明来源。

export type ToolPhase = "pending" | "running" | "done" | "failed" | "none";

/** 一个工具块现在处在哪个阶段。拒绝、中止、取消不是服务器出的问题，不带标签。 */
export function toolPhaseOf(block: MessageBlock): ToolPhase {
  const record = block as { status?: string; isError?: boolean; approvalRequestId?: string };
  switch (record.status) {
    case "pending": return record.approvalRequestId ? "pending" : "running";
    case "running": return "running";
    case "failed": case "outcome-unknown": case "expired": return record.status === "expired" ? "none" : "failed";
    case "denied": case "aborted": case "cancelled": return "none";
    default: return record.isError ? "failed" : "done";
  }
}

/** 标签的显示规则：除等审批（审批卡自己带）外都显示，拒绝 / 中止 / 取消的行也要认得出是在哪台服务器上。 */
export function serverTagMode(phase: ToolPhase): "shown" | "hidden" {
  return phase === "pending" ? "hidden" : "shown";
}

export function ServerTagPill({ name, tool }: { name: string; tool?: string }) {
  const label = tool ? `${name} · ${tool}` : name;
  return (
    <span
      data-server-tag="shown"
      title={label}
      className="inline-flex h-[18px] max-w-56 shrink-0 items-center gap-1 overflow-hidden whitespace-nowrap rounded-act-pill bg-info-soft px-2 text-act-xxs leading-none text-on-info"
    >
      <Server size={10} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0 truncate">{label}</span>
    </span>
  );
}

/** Bash 行实际可见的文字（标题、预览）里已经写了「服务名 · 实际工具」（没有工具名时只认服务名）：不再叠一个标签。 */
function visiblySourced(message: MessageBlock, name: string, tool: string | undefined): boolean {
  if (message.kind !== "bash") return false;
  const record = message as { title?: string; commandPreview?: string };
  const needle = tool ? `${name} · ${tool}` : name;
  return [record.title, record.commandPreview].some((text) => typeof text === "string" && text.includes(needle));
}

/** 给一行远端工具加服务器标签。`children` 是原来的工具行，不改它。 */
export function ServerTagged({ message, origin, children }: { message: MessageBlock; origin: HandOrigin; children: ReactNode }) {
  const views = useHandViews();
  const name = resolveServerName(origin, views);
  const phase = toolPhaseOf(message);
  // 等审批时由审批卡自己带服务器名；认不出是哪台服务器的（本机工具名里恰好有 `__`）不加。
  if (!name || phase === "pending") return <>{children}</>;
  const tool = origin.tool || undefined;
  const mode = visiblySourced(message, name, tool) ? "hidden" : serverTagMode(phase);
  return (
    <div className="flex min-w-0 items-baseline gap-2" data-remote-tool={phase}>
      <div className="min-w-0 shrink [&>*]:pr-0">{children}</div>
      {mode === "hidden" ? null : <ServerTagPill name={name} tool={tool} />}
    </div>
  );
}
