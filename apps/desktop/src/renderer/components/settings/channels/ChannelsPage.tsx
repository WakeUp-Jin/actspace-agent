import { useState } from "react";
import type { SourceAccount, SourceDefinition } from "@actspace/shared";
import { deleteSourceAccount, listSourceAccounts, listSubscriptionSources } from "../../../api/subscriptions";
import { describeFailure, useAsyncLoad } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "../../ui/Dialog";
import { LoadBoundary } from "../../space/roster/LoadNotice";
import { PageShell, SettingGroup, SettingRow, SettingTag, useSettingsSaveNotice } from "../SettingsPrimitives";
import { accountKindLabel, SourceAccountDialog } from "./SourceAccountDialog";

type Loaded = { readonly sources: readonly SourceDefinition[]; readonly accounts: readonly SourceAccount[] };

const loadAll = async (): Promise<Loaded> => {
  const [sources, accounts] = await Promise.all([listSubscriptionSources(), listSourceAccounts()]);
  return { sources, accounts };
};

type Editing = { readonly source: SourceDefinition; readonly account?: SourceAccount };

/** 设置 › 来源账号（界面规范第 16 节）。账号属于用户，不属于某个 Space；密钥只进不出。 */
export function SourceAccountsPage() {
  const { state, reload } = useAsyncLoad(loadAll, []);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [removing, setRemoving] = useState<{ readonly account: SourceAccount } | null>(null);
  const notify = useSettingsSaveNotice();

  return (
    <PageShell title="来源账号">
      <p className="-mt-5 text-act-sm leading-relaxed text-text-muted">几条订阅可以共用一个账号，它们属于你，不属于某个 Space。</p>
      <LoadBoundary state={state} onRetry={reload}>
        {({ sources, accounts }) => {
          // 只有账号字段表不空的来源才需要账号（定时、webhook 没有）。
          const kinds = sources.filter((source) => source.configSchema.account.length > 0);
          return (
            <>
              {kinds.map((source) => {
                const list = accounts.filter((account) => account.kind === source.kind);
                const hasSecretField = source.configSchema.account.some((field) => field.type === "secret");
                return (
                  <SettingGroup
                    key={source.kind}
                    title={source.displayName}
                    meta={`${list.length} 个`}
                    action={<Button variant="secondary" size="sm" onClick={() => setEditing({ source })}>添加</Button>}
                  >
                    {list.length === 0 ? (
                      <SettingRow title={<span className="font-normal text-text-muted">还没有。</span>} />
                    ) : list.map((account) => (
                      <SettingRow
                        key={account.id}
                        title={<>{account.name}{hasSecretField ? <SettingTag tone={account.hasSecret ? "ok" : "warn"}>{account.hasSecret ? "已设置" : "密钥没填"}</SettingTag> : null}</>}
                        description={hasSecretField ? "密钥只能填，不能看" : undefined}
                        control={(
                          <>
                            <Button variant="secondary" size="sm" onClick={() => setEditing({ source, account })}>编辑</Button>
                            <Button variant="danger" size="sm" onClick={() => setRemoving({ account })}>删除</Button>
                          </>
                        )}
                      />
                    ))}
                  </SettingGroup>
                );
              })}
              {editing ? (
                <SourceAccountDialog
                  source={editing.source}
                  {...(editing.account ? { account: editing.account } : {})}
                  onClose={() => setEditing(null)}
                  onSaved={() => { reload(); notify(); }}
                />
              ) : null}
              {removing ? (
                <DeleteAccountDialog
                  account={removing.account}
                  kindLabel={accountKindLabel(sources.find((source) => source.kind === removing.account.kind) ?? { displayName: "来源" })}
                  onClose={() => setRemoving(null)}
                  onDeleted={() => { setRemoving(null); reload(); notify("账号已删除"); }}
                />
              ) : null}
            </>
          );
        }}
      </LoadBoundary>
    </PageShell>
  );
}

/** 删除确认：有订阅在用时后端会拒绝，原因红字写在确认框里（不预先置灰）。 */
function DeleteAccountDialog({ account, kindLabel, onClose, onDeleted }: { account: SourceAccount; kindLabel: string; onClose: () => void; onDeleted: () => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    setPending(true);
    setError(null);
    try {
      await deleteSourceAccount(account.id);
      onDeleted();
    } catch (failure) {
      setError(describeFailure(failure, "删除失败，请稍后重试。"));
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending) onClose(); }}>
      <DialogContent role="alertdialog" size="md" withDescription closeOnOutsideClick={false} className="p-5">
        <DialogTitle className="text-act-lg font-semibold text-text-main">删除这个账号</DialogTitle>
        <DialogDescription className="mt-2 text-act-xs leading-relaxed text-text-muted">
          {`「${account.name}」和里面存的密钥都会删掉。`}
          <span className="sr-only">{kindLabel}</span>
        </DialogDescription>
        {error ? <p role="alert" className="mt-3 text-act-xs text-on-danger">{error}</p> : null}
        <DialogFooter className="mt-6">
          <Button variant="secondary" size="md" autoFocus onClick={onClose} disabled={pending}>取消</Button>
          <Button variant="danger-solid" size="md" onClick={() => void confirm()} busy={pending} disabled={pending}>删除</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
