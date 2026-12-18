import { Square } from "lucide-react";
import { Button } from "../ui/Button";
import { cn } from "../ui/cn";

/** Windows 输入法浮条常驻屏幕右下角时，会盖住贴右的停止按钮。 */
export function TaskStopFooter({ stopping, error, hint, divider, onStop }: {
  stopping: boolean;
  error?: string;
  hint?: string;
  divider?: boolean;
  onStop: () => void;
}) {
  return <footer className={cn(
    "flex shrink-0 items-center gap-3 px-4 py-3 text-act-xs text-text-muted",
    divider && "border-t border-line",
    navigator.platform.startsWith("Win") && "flex-row-reverse",
  )}>
    <span className="min-w-0 flex-1 break-words">{error ? <span role="alert" className="text-on-danger">停止失败：{error}</span> : hint}</span>
    <Button variant="danger" busy={stopping} disabled={stopping} onClick={onStop}>
      {stopping ? null : <Square size={11} fill="currentColor" aria-hidden="true" />}停止
    </Button>
  </footer>;
}
