import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "../../ui/Button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "../../ui/Dialog";

/**
 * 系统生成的密钥只在保存那次的返回里带一次明文：这里显示一次（带复制），关掉就丢，
 * 不放进任何长期的状态、本地存储或日志。
 */
export function GeneratedSecretDialog({ label, secret, onClose }: { label: string; secret: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
    } catch {
      // 剪贴板不可用时，用户还能手动选中文字复制，所以不弹错。
      setCopied(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent size="md" withDescription closeOnOutsideClick={false} className="p-5">
        <DialogTitle className="text-act-lg font-semibold text-text-main">{label}</DialogTitle>
        <DialogDescription className="mt-1.5 text-act-xs leading-relaxed text-text-muted">只显示这一次，请现在复制。</DialogDescription>
        <div className="mt-4 flex items-center gap-2">
          <code className="min-w-0 flex-1 break-all rounded-act-sm border border-line bg-surface-subtle px-2.5 py-2 font-mono text-act-xs text-text-main select-all" data-testid="generated-secret">{secret}</code>
          <Button variant="secondary" size="sm" onClick={() => void copy()}>
            {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
            {copied ? "已复制" : "复制"}
          </Button>
        </div>
        <DialogFooter className="mt-5">
          <Button variant="primary" size="md" onClick={onClose}>我已复制</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
