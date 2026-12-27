import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "../../ui/Button";

/** 命令块：展示要在服务器或本机运行的命令。浅灰底、跟随主题，行首的 `$` 不进复制内容（§9「添加服务器」①②）。 */
export function CommandBlock({ command, copyLabel = "复制命令" }: { command: string; copyLabel?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = () => {
    void navigator.clipboard.writeText(command).then(() => {
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    });
  };
  return (
    <div className="flex items-start gap-2.5 rounded-act-md bg-surface-subtle py-1.5 pr-1.5 pl-3">
      <code className="min-w-0 flex-1 whitespace-pre-wrap break-all py-1 font-mono text-act-xs leading-relaxed text-text-main before:mr-2 before:text-text-faint before:content-['$']">
        {command}
      </code>
      <Button variant="ghost" size="xs" onClick={copy} aria-label={copyLabel}>
        {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        {copied ? "已复制" : "复制"}
      </Button>
    </div>
  );
}
