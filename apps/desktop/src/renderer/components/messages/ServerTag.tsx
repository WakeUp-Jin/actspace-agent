import { useRef, type ReactNode } from "react";
import { Server } from "lucide-react";
import type { MessageBlock } from "@actspace/shared";
import type { HandOrigin } from "@actspace/shared/host-protocol";
import { resolveServerName, useHandViews } from "../../target/hand-directory";
import { cn } from "../ui/cn";

// 远端工具行的服务器标签（agent-core-seed-and-hand.md 第 12 节，front-中间消息区规范「远端工具的服务器标签」）：
// 执行中挂在行尾；执行完成后淡出，鼠标停在这一行上提示「在 X 上执行」；失败的行保留；重新打开历史会话时只有失败的行带它。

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

/** 标签的显示规则：`faded` 是看过它执行、现在已完成；从没见过执行中的（历史）成功行没有标签。 */
export function serverTagMode(phase: ToolPhase, sawRunning: boolean): "shown" | "faded" | "hidden" {
  if (phase === "running" || phase === "failed") return "shown";
  if (phase === "done" && sawRunning) return "faded";
  return "hidden";
}

export function ServerTagPill({ name, faded = false }: { name: string; faded?: boolean }) {
  return (
    <span
      data-server-tag={faded ? "faded" : "shown"}
      aria-hidden={faded || undefined}
      className={cn(
        "inline-flex h-[18px] shrink-0 items-center gap-1 overflow-hidden whitespace-nowrap rounded-act-pill bg-info-soft text-act-xxs leading-none text-on-info transition-[opacity,max-width,padding] duration-(--motion-slow) ease-out",
        faded ? "max-w-0 px-0 opacity-0" : "max-w-40 px-2 opacity-100",
      )}
    >
      <Server size={10} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0 truncate">{name}</span>
    </span>
  );
}

/** 给一行远端工具加服务器标签。`children` 是原来的工具行，不改它。 */
export function ServerTagged({ message, origin, children }: { message: MessageBlock; origin: HandOrigin; children: ReactNode }) {
  const views = useHandViews();
  const name = resolveServerName(origin, views);
  const phase = toolPhaseOf(message);
  const sawRunning = useRef(false);
  if (phase === "running") sawRunning.current = true;
  // 等审批时由审批卡自己带服务器名；认不出是哪台服务器的（本机工具名里恰好有 `__`）不加。
  if (!name || phase === "pending") return <>{children}</>;
  const mode = serverTagMode(phase, sawRunning.current);
  return (
    <div className="flex min-w-0 items-baseline gap-2" title={phase === "done" ? `在 ${name} 上执行` : undefined} data-remote-tool={phase}>
      <div className="min-w-0 shrink [&>*]:pr-0">{children}</div>
      {mode === "hidden" ? null : <ServerTagPill name={name} faded={mode === "faded"} />}
    </div>
  );
}
