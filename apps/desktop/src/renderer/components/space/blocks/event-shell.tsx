import type { ReactNode } from "react";
import { cn } from "../../ui/cn";

/** 对话块的外壳：`data-event-key` 给主控滚动定位，`lit` 时亮 1.6 秒。 */
export function EventShell({ eventKey, lit, label, className, children }: {
  eventKey: string;
  lit: boolean;
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section data-event-key={eventKey} aria-label={label} className={cn("rounded-act-lg", lit && "space-lit", className)}>
      {children}
    </section>
  );
}

export const CARD_CLASS = "rounded-act-lg border border-line bg-surface shadow-act-soft";
export const LINK_CLASS = "rounded-act-xs text-act-xs text-info underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring";
