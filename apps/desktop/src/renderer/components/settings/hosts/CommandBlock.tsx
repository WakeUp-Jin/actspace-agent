import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "../../ui/Button";

/**
 * 深色命令块：展示要在服务器或本机运行的命令，亮色主题下也是深色（§9「添加服务器」①②）。
 * `--act-color-terminal-*` 固定色、不随主题翻转；这里用 Tailwind 的任意属性语法在本块里
 * 把 `text` / `text-muted` / `hover-overlay` 三个通用语义 token 局部改写，让 `Button` 不用另开 variant 就能读到深色底上的颜色
 * （ghost 默认用 `text-muted`，悬停换 `text-main`，所以 `text` 也要改，否则悬停时深字压在深底上）。
 */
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
    <div className="flex items-start gap-2.5 rounded-act-md bg-terminal-bg py-2 pr-2 pl-3 [--act-color-hover-overlay:var(--act-color-terminal-border)] [--act-color-text-muted:var(--act-color-terminal-text)] [--act-color-text:var(--act-color-terminal-text)]">
      <code className="min-w-0 flex-1 whitespace-pre-wrap break-all pt-0.5 font-mono text-act-xs leading-relaxed text-terminal-text before:mr-1.5 before:text-terminal-dim before:content-['$']">
        {command}
      </code>
      <Button variant="ghost" size="xs" onClick={copy} aria-label={copyLabel}>
        {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        {copied ? "已复制" : "复制"}
      </Button>
    </div>
  );
}
