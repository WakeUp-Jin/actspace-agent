import { useState } from "react";
import { Check, Copy } from "lucide-react";
import type { SourceField, SubscriptionView } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { SettingTag } from "../../settings/SettingsPrimitives";
import { FormField } from "../roster/FormField";

/**
 * webhook 本机地址：后端读回的 `endpoint`（`http://127.0.0.1:{端口}/webhook/{48 位随机路径}`，端口第一次分配后存下来）。
 * 还没分配（没保存、没启用或还在启动）时是 `null`，由 `webhookAddressHint` 写原因。
 */
export function webhookAddress(record?: Pick<SubscriptionView, "endpoint">): string | null {
  return record?.endpoint ?? null;
}

/** 没有地址时的一行说明：新建和刚保存的「保存后分配」，已停用的「启用后分配」。 */
export function webhookAddressHint(record?: Pick<SubscriptionView, "enabled" | "endpoint">): string {
  return record && !record.enabled ? "启用后分配。" : "保存后分配。";
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };
  return (
    <Button variant="secondary" size="sm" aria-label={label} onClick={() => void copy()}>
      {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
      {copied ? "已复制" : "复制"}
    </Button>
  );
}

/** webhook 来源的地址和签名密钥（规范 11.1）。明文只在保存返回时由表单弹窗显示一次，这里只有「已设置」和「重新生成」。 */
export function WebhookSecret({ field, record, regenerate, onRegenerate }: {
  field: SourceField;
  record?: SubscriptionView;
  regenerate: boolean;
  onRegenerate: (next: boolean) => void;
}) {
  const address = webhookAddress(record);
  return (
    <>
      <FormField label="地址" hint="只监听本机。外面要调用，需要自己配隧道。">
        {address ? (
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-act-sm border border-line bg-surface-subtle px-2.5 py-1.5 font-mono text-act-xs text-text-main select-all" data-testid="webhook-address">{address}</code>
            <CopyButton text={address} label="复制地址" />
          </div>
        ) : (
          <p className="text-act-sm text-text-muted" data-testid="webhook-address-hint">{webhookAddressHint(record)}</p>
        )}
      </FormField>
      <FormField label={field.label} hint={field.description}>
        {!record?.hasSecret ? (
          <p className="text-act-sm text-text-muted">保存时生成，只显示一次。</p>
        ) : regenerate ? (
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-act-sm text-text-muted">保存后换成新的，旧的作废。</span>
            <Button variant="ghost" size="sm" onClick={() => onRegenerate(false)}>撤销</Button>
          </div>
        ) : (
          <div className="flex items-center gap-2.5">
            <SettingTag tone="ok">已设置</SettingTag>
            <Button variant="secondary" size="sm" onClick={() => onRegenerate(true)}>重新生成</Button>
          </div>
        )}
      </FormField>
    </>
  );
}
