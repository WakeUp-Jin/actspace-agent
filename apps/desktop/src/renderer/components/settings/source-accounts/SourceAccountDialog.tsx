import { useMemo, useState } from "react";
import type { SourceAccount, SourceAccountSaved, SourceDefinition, SpaceJsonValue } from "@actspace/shared";
import { saveSourceAccount } from "../../../api/subscriptions";
import { describeFailure } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "../../ui/Dialog";
import { FieldInput, FormError, FormField } from "../../space/roster/FormField";
import { fieldInitialValue, fieldSubmitValue, SourceFieldInput } from "./SourceFieldInput";
import { GeneratedSecretDialog } from "./GeneratedSecretDialog";

/** 账号的显示名：来源名加「账号」。 */
export function accountKindLabel(source: Pick<SourceDefinition, "displayName">): string {
  return `${source.displayName}账号`;
}

/**
 * 添加 / 编辑来源账号（界面规范第 16 节）。表单按这个来源的账号字段表生成；密钥只进不出：
 * 改已有账号时密钥留空 = 不改。订阅表单里点「新账号」也用这个弹窗，建好后用 `onSaved` 自动选上。
 */
export function SourceAccountDialog({ source, account, onClose, onSaved }: {
  source: SourceDefinition;
  /** 给了就是编辑。 */
  account?: SourceAccount;
  onClose: () => void;
  onSaved?: (saved: SourceAccountSaved) => void;
}) {
  const fields = source.configSchema.account;
  const secretField = fields.find((field) => field.type === "secret");
  const [name, setName] = useState(account?.name ?? "");
  const [values, setValues] = useState<Record<string, SpaceJsonValue>>(() => Object.fromEntries(
    fields.filter((field) => field.type !== "secret").map((field) => [field.key, fieldInitialValue(field, account?.config[field.key])]),
  ));
  const [secret, setSecret] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generated, setGenerated] = useState<{ readonly secret: string } | null>(null);
  const title = `${account ? "编辑" : "添加"}${accountKindLabel(source)}`;
  const idPrefix = useMemo(() => `account-${source.kind}`, [source.kind]);

  const submit = async () => {
    if (!name.trim()) { setError("先给这个账号起个名字。"); return; }
    for (const field of fields) {
      if (field.type === "secret" || !field.required) continue;
      const value = fieldSubmitValue(field, values[field.key]);
      if (value === undefined || (Array.isArray(value) && value.length === 0)) { setError(`先填「${field.label}」。`); return; }
    }
    // 新建时必填的密钥没填：密钥只能填一次，写不进去就没法用。
    if (secretField?.required && !account?.hasSecret && !secret.trim() && !secretField.generate) { setError("密钥要填一次。"); return; }
    const config: Record<string, SpaceJsonValue> = {};
    for (const field of fields) {
      if (field.type === "secret") continue;
      const value = fieldSubmitValue(field, values[field.key]);
      if (value !== undefined) config[field.key] = value;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = await saveSourceAccount({
        ...(account ? { id: account.id } : {}),
        kind: source.kind,
        name: name.trim(),
        config,
        // 不填 = 不改（编辑）；新建没有密钥字段也不给。
        ...(secretField && secret !== "" ? { secret } : {}),
      });
      onSaved?.(saved);
      if (saved.generatedSecret) setGenerated({ secret: saved.generatedSecret });
      else onClose();
    } catch (failure) {
      setError(describeFailure(failure, "保存失败，请稍后重试。"));
    } finally {
      setSaving(false);
    }
  };

  if (generated) return <GeneratedSecretDialog label={`${title}：生成的密钥`} secret={generated.secret} onClose={onClose} />;
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent size="md" closeOnOutsideClick={false} className="flex max-h-[min(640px,calc(100vh-48px))] flex-col p-5">
        <DialogTitle className="text-act-lg font-semibold text-text-main">{title}</DialogTitle>
        <form
          className="mt-4 flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto pr-1"
          onSubmit={(event) => { event.preventDefault(); void submit(); }}
        >
          <FormField label="名字" required htmlFor={`${idPrefix}-name`}>
            <FieldInput id={`${idPrefix}-name`} autoFocus value={name} placeholder="给它起个好认的名字" onChange={(event) => setName(event.target.value)} />
          </FormField>
          {fields.map((field) => field.type === "secret" ? (
            <SourceFieldInput key={field.key} field={field} idPrefix={idPrefix} value={secret} secretSet={account?.hasSecret ?? false} onChange={(next) => setSecret(typeof next === "string" ? next : "")} />
          ) : (
            <SourceFieldInput key={field.key} field={field} idPrefix={idPrefix} value={values[field.key]} onChange={(next) => setValues((current) => ({ ...current, [field.key]: next }))} />
          ))}
          <FormError message={error} />
          <DialogFooter className="mt-1.5">
            <Button variant="secondary" size="md" onClick={onClose} disabled={saving}>取消</Button>
            <Button variant="primary" size="md" type="submit" busy={saving} disabled={saving}>保存</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
