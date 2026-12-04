import { useMemo, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { SourceAccount, SourceDefinition, SpaceJsonValue, SubscriptionProposal, SubscriptionSaved, SubscriptionView } from "@actspace/shared";
import { createSubscription, decideSubscriptionProposal, listSourceAccounts, testSubscriptionSource, updateSubscription } from "../../../api/subscriptions";
import { describeFailure, useAsyncLoad } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { Toggle } from "../../settings/SettingsPrimitives";
import { FieldInput, FormError, FormField } from "../roster/FormField";
import { AccountField } from "./AccountField";
import { FilterFields } from "./FilterFields";
import { TestResultLine, type TestResult } from "./form-parts";
import { SourceFieldInput } from "../../settings/source-accounts/SourceFieldInput";
import {
  buildCreateInput, buildTestInput, buildUpdatePatch, initialFormState, needsAccount, secretFieldOf, testFailText, testOkText, testPrecheck, validateForm, type FormState,
} from "./subscription-form-model";
import { WebhookSecret } from "./WebhookSecret";
import { PlainButton } from "../../ui/PlainButton";

export type SubscriptionFormProps = {
  readonly spaceId: string;
  readonly source: SourceDefinition;
  /** 给了就是编辑。 */
  readonly record?: SubscriptionView;
  /** 从订阅提议来：预填，保存时一并把提议记为同意。 */
  readonly proposal?: SubscriptionProposal;
  /** 面包屑里的「订阅」和「取消」。 */
  readonly onCancel: () => void;
  /** 保存成功；系统这次生成了密钥（webhook）时带明文，由外面显示一次。 */
  readonly onSaved: (result: { readonly name: string; readonly generatedSecret?: string }) => void;
};

/**
 * 订阅表单（规范 11.1）：按来源字段表生成，加新来源不用改界面代码。
 * 底栏：「检查连接」、红字校验、「取消」「保存」（有错置灰）；保存失败红字写在底栏，不关表单。
 */
export function SubscriptionForm({ spaceId, source, record, proposal, onCancel, onSaved }: SubscriptionFormProps) {
  const [state, setState] = useState<FormState>(() => initialFormState(source, { ...(record ? { record } : {}), ...(proposal ? { proposal } : {}) }));
  const accountLoad = useAsyncLoad<readonly SourceAccount[]>(() => (needsAccount(source) ? listSourceAccounts() : Promise.resolve([])), [source.kind]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);

  const patch = (partial: Partial<FormState>) => { setState((current) => ({ ...current, ...partial })); setTestResult(null); setSaveError(null); };
  const setValue = (key: string, value: SpaceJsonValue) => patch({ values: { ...state.values, [key]: value } });
  const problem = useMemo(() => validateForm(source, state, record ? { record } : {}), [source, state, record]);
  const secretField = secretFieldOf(source);
  const accounts = accountLoad.state.status === "ready" ? accountLoad.state.value : [];
  const idPrefix = `sub-${source.kind}`;

  const runTest = async () => {
    const early = testPrecheck(source, state);
    if (early) { setTestResult({ ok: false, text: early }); return; }
    setTesting(true);
    setTestResult(null);
    try {
      const result = await testSubscriptionSource(source.kind, buildTestInput(source, state, accounts));
      setTestResult(result.ok ? { ok: true, text: testOkText(source, result.message) } : { ok: false, text: testFailText(result.message) });
    } catch (failure) {
      setTestResult({ ok: false, text: testFailText(describeFailure(failure, "")) });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    if (problem || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      let saved: SubscriptionSaved | null;
      if (record) saved = await updateSubscription(spaceId, record.id, buildUpdatePatch(source, state));
      else if (proposal) saved = await decideSubscriptionProposal(spaceId, proposal.id, { decision: "approve", subscription: buildCreateInput(source, state, "proposal") });
      else saved = await createSubscription(spaceId, buildCreateInput(source, state, "user"));
      onSaved({ name: state.name.trim(), ...(saved?.generatedSecret ? { generatedSecret: saved.generatedSecret } : {}) });
    } catch (failure) {
      setSaveError(describeFailure(failure, "保存失败，请稍后重试。"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      aria-label={record ? "编辑订阅" : "新建订阅"}
      className="flex max-w-[560px] flex-col gap-5"
      onSubmit={(event) => { event.preventDefault(); void save(); }}
    >
      <nav aria-label="位置" className="flex items-center gap-1 text-act-xs text-text-muted">
        <PlainButton type="button" className="rounded-act-xs outline-none hover:text-text-main focus-visible:ring-2 focus-visible:ring-focus-ring/30" onClick={onCancel}>订阅</PlainButton>
        <ChevronRight size={12} aria-hidden="true" />
        <span className="text-text-main">{record ? "编辑" : "新建"} · {source.displayName}</span>
      </nav>

      <FormField label="名字" required htmlFor={`${idPrefix}-name`}>
        <FieldInput id={`${idPrefix}-name`} value={state.name} placeholder="给它起个好认的名字" maxLength={60} onChange={(event) => patch({ name: event.target.value })} />
      </FormField>

      {needsAccount(source) ? (
        <AccountField
          source={source}
          accounts={accountLoad.state}
          value={state.account}
          onChange={(account) => patch({ account })}
          onCreated={(account) => { accountLoad.replace((list) => [...list, account]); patch({ account: account.id }); }}
          onRetry={accountLoad.reload}
        />
      ) : null}

      <FilterFields source={source} values={state.values} onChange={setValue} idPrefix={idPrefix} />

      {source.supportsReply ? (
        <FormField label="允许回复" hint="打开后，协调 Agent 可以回复这条订阅收到的消息。">
          <div><Toggle checked={state.replyAllowed} onChange={(replyAllowed) => patch({ replyAllowed })} ariaLabel="允许回复" /></div>
        </FormField>
      ) : null}

      {secretField?.generate ? (
        <WebhookSecret field={secretField} {...(record ? { record } : {})} regenerate={state.regenerate} onRegenerate={(regenerate) => patch({ regenerate })} />
      ) : secretField ? (
        <SourceFieldInput field={secretField} value={state.secret} onChange={(next) => patch({ secret: typeof next === "string" ? next : "" })} secretSet={record?.hasSecret ?? false} idPrefix={idPrefix} />
      ) : null}

      <footer className="flex flex-col gap-2.5 border-t border-line/60 pt-4">
        <TestResultLine testing={testing} result={testResult} />
        {problem ? <p role="alert" data-testid="form-problem" className="text-act-xs text-on-danger">{problem}</p> : null}
        <FormError message={saveError} />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="secondary" size="md" busy={testing} disabled={testing || saving} onClick={() => void runTest()}>检查连接</Button>
          <span className="grow" />
          <Button type="button" variant="secondary" size="md" disabled={saving} onClick={onCancel}>取消</Button>
          <Button type="submit" variant="primary" size="md" busy={saving} disabled={saving || problem !== null}>保存</Button>
        </div>
      </footer>
    </form>
  );
}
