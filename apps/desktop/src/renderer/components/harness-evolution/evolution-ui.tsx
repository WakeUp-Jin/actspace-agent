import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { EVOLUTION_DECISION_REASON_MAX_CHARS } from "@actspace/shared";
import { Button } from "../ui/Button";
import { PlainButton } from "../ui/PlainButton";
import { SettingsInput } from "../settings/SettingsPrimitives";
import { cn } from "../ui/cn";
import { ToolLogShimmer } from "../messages/ToolLogShimmer";
import { getToolLogRunningTextAttrs, TOOL_LOG_LINE_TEXT_RUNNING_CLASS } from "../messages/toolLogStyles";

/** 运行中的文字：扫光，和对话里的运行中一行同一个实现。 */
export function RunningText({ text, className }: { text: string; className?: string }) {
  return (
    <span className={cn(TOOL_LOG_LINE_TEXT_RUNNING_CLASS, className)} {...getToolLogRunningTextAttrs(text)}>
      {text}
      <ToolLogShimmer text={text} />
    </span>
  );
}

/** 带下划线的文字按钮：依据里的会话链接、「撤销」「重试」这类行内动作。 */
export function LinkButton({ children, className, size = "xs", ...rest }: React.ComponentProps<typeof PlainButton> & { size?: "xs" | "sm" }) {
  return (
    <PlainButton
      className={cn("rounded-act-xs text-text-muted underline decoration-line-strong underline-offset-4 transition-colors duration-(--motion-fast) hover:text-text-main", size === "sm" ? "text-act-sm" : "shrink-0 text-act-xs", className)}
      {...rest}
    >
      {children}
    </PlainButton>
  );
}

/** 展开 / 收起的小标题行：左边一个转 90° 的箭头。 */
export function DisclosureButton({ expanded, onClick, children, variant = "quiet" }: { expanded: boolean; onClick: () => void; children: ReactNode; variant?: "quiet" | "file" }) {
  return (
    <PlainButton
      aria-expanded={expanded}
      onClick={onClick}
      className={cn(
        "inline-flex items-center rounded-act-xs text-act-xs transition-colors duration-(--motion-fast)",
        variant === "file" ? "w-full gap-1.5 py-1 font-mono text-text-main hover:bg-hover-overlay" : "gap-1 text-text-faint hover:text-text-main",
      )}
    >
      <ChevronRight size={12} aria-hidden="true" className={cn("shrink-0 transition-transform duration-(--motion-fast)", expanded && "rotate-90")} />
      {children}
    </PlainButton>
  );
}

/** 一组带细线分隔的行，和设置页的分组同一个外观。 */
export function RowGroup({ children, className, ...rest }: { children: ReactNode; className?: string } & React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("divide-y divide-line/60 overflow-hidden rounded-act-group border border-line bg-surface", className)} {...rest}>{children}</div>;
}

export function GroupLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("mb-2 mt-7 px-1 text-act-xs font-medium text-text-faint", className)}>{children}</div>;
}

export const TONE_TEXT_CLASS = {
  ok: "text-success",
  plain: "text-text-muted",
  warn: "text-on-warning",
  danger: "text-danger",
  running: "text-text-muted",
} as const;

/** 改动种类小标签（上下文、工具插件、辅助插件）。待审核里是 22px 高，历史里更小。 */
export function KindPills({ labels, size = "md", className }: { labels: readonly string[]; size?: "md" | "sm"; className?: string }) {
  if (labels.length === 0) return null;
  return (
    <span className={cn("flex flex-wrap gap-1.5", className)} data-testid="kind-pills">
      {labels.map((label) => (
        <span key={label} className={cn("inline-flex items-center whitespace-nowrap rounded-full bg-surface-subtle text-text-muted", size === "md" ? "h-5.5 px-2.25 text-act-xs" : "h-4.5 px-1.75 text-act-xxs")}>{label}</span>
      ))}
    </span>
  );
}

/** 拒绝的理由框：待审核、需要更新、失败三种行共用；理由选填，Enter 提交，Esc 取消。 */
export function ReasonBox({ title, onCancel, onSubmit }: { title: string; onCancel: () => void; onSubmit: (reason?: string) => void }) {
  const [reason, setReason] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  const submit = () => onSubmit(reason.trim() || undefined);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // 输入法选字时的 Enter 不是提交。
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") { event.preventDefault(); submit(); }
    else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onCancel(); }
  };
  return (
    <div className="mt-3 flex items-center gap-2">
      <SettingsInput
        ref={input}
        width="full"
        aria-label={`拒绝 ${title} 的理由`}
        placeholder="为什么不要？（选填，Harness 工程师以后会参考）"
        maxLength={EVOLUTION_DECISION_REASON_MAX_CHARS}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <Button variant="ghost" shape="pill" onClick={onCancel}>取消</Button>
      <Button variant="danger-solid" shape="pill" onClick={submit}>拒绝</Button>
    </div>
  );
}
