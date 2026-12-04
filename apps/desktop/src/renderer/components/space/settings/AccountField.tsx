import { useState } from "react";
import { Plus } from "lucide-react";
import type { SourceAccount, SourceDefinition } from "@actspace/shared";
import type { LoadState } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { Select } from "../../ui/Select";
import { SourceAccountDialog } from "../../settings/source-accounts/SourceAccountDialog";
import { FormField } from "../roster/FormField";
import { LoadFailure, LoadingNote } from "../roster/LoadNotice";

/**
 * 订阅表单里的「来源账号」（规范 11.1）：下拉加「新账号」。「新账号」在原地弹添加账号弹窗，建好后自动选上；
 * 没有账号时不放下拉，直接提示「先添加一个账号」并出「新账号」。
 */
export function AccountField({ source, accounts, value, onChange, onCreated, onRetry }: {
  source: SourceDefinition;
  accounts: LoadState<readonly SourceAccount[]>;
  value: string;
  onChange: (accountId: string) => void;
  /** 新账号建好：交给表单加进列表并选上。 */
  onCreated: (account: SourceAccount) => void;
  onRetry: () => void;
}) {
  const [creating, setCreating] = useState(false);
  const mine = accounts.status === "ready" ? accounts.value.filter((account) => account.kind === source.kind) : [];
  const newButton = <Button variant="secondary" size="sm" onClick={() => setCreating(true)}><Plus size={13} aria-hidden="true" />新账号</Button>;
  return (
    <FormField label="来源账号" required>
      {accounts.status === "loading" ? <LoadingNote /> : null}
      {accounts.status === "error" ? <LoadFailure message={accounts.message} onRetry={onRetry} /> : null}
      {accounts.status === "ready" && mine.length === 0 ? (
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-act-sm text-text-muted">先添加一个账号</span>
          {newButton}
        </div>
      ) : null}
      {accounts.status === "ready" && mine.length > 0 ? (
        <div className="flex items-center gap-2">
          <Select
            value={value}
            onValueChange={onChange}
            options={mine.map((account) => ({ value: account.id, label: account.name }))}
            ariaLabel="来源账号"
            placeholder="选一个账号"
            className="min-w-0 flex-1"
          />
          {newButton}
        </div>
      ) : null}
      {creating ? (
        <SourceAccountDialog
          source={source}
          onClose={() => setCreating(false)}
          onSaved={(saved) => {
            const { generatedSecret: _once, ...account } = saved;
            onCreated(account);
          }}
        />
      ) : null}
    </FormField>
  );
}
