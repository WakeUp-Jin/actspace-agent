import { useCallback, useEffect, useState } from "react";
import type { SourceDefinition, SubscriptionProposal, SubscriptionView } from "@actspace/shared";
import { updateSubscription } from "../../../api/subscriptions";
import { describeFailure } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { SettingGroup } from "../../settings/SettingsPrimitives";
import { GeneratedSecretDialog } from "../../settings/source-accounts/GeneratedSecretDialog";
import { LoadFailure, LoadingNote } from "../roster/LoadNotice";
import { useSpaceModel, useSpaceStoreActions } from "../model/space-store-registry";
import { useSpaceView, viewActions } from "../model/view-store";
import { notifySpace } from "../toast/space-toast";
import { SectionHead } from "./SectionHead";
import { SourcePicker } from "./SourcePicker";
import { SubscriptionForm } from "./SubscriptionForm";
import { SubscriptionRow } from "./SubscriptionRow";
import { useSourceDefinitions } from "./source-meta";

type View =
  | { readonly kind: "list" }
  | { readonly kind: "pick" }
  | { readonly kind: "form"; readonly source: SourceDefinition; readonly record?: SubscriptionView; readonly proposal?: SubscriptionProposal };

/** 设置 › 订阅（规范 11、11.1）：列表、选来源、表单三步都在这一页里换。 */
export function SubscriptionsSection({ spaceId }: { spaceId: string }) {
  const model = useSpaceModel(spaceId);
  const actions = useSpaceStoreActions(spaceId);
  const definitions = useSourceDefinitions();
  const target = useSpaceView((state) => state.settingsTarget);
  const [view, setView] = useState<View>({ kind: "list" });
  const [secret, setSecret] = useState<string | null>(null);
  const [pending, setPending] = useState<Readonly<Record<string, boolean>>>({});

  const subscriptions = model.subscriptions;
  const proposals = model.proposals;
  const sources = definitions.status === "ready" ? definitions.sources : null;

  // 从别处直接带着目标进来：编辑某一条，或新建（可能带着订阅提议）。
  useEffect(() => {
    if (!target) return;
    const consume = () => viewActions.setSettingsSection("subscriptions");
    if (definitions.status === "loading") return;
    if (definitions.status === "error") { consume(); setView({ kind: "pick" }); return; }
    if (target.kind === "subscription") {
      if (subscriptions.status === "loading") return;
      const record = subscriptions.status === "ready" ? subscriptions.value.find((item) => item.id === target.id) : undefined;
      const source = record ? definitions.sources.find((item) => item.kind === record.source) : undefined;
      consume();
      if (record && source) setView({ kind: "form", source, record });
      return;
    }
    if (target.proposalId) {
      if (proposals.status === "loading") return;
      const proposal = proposals.status === "ready" ? proposals.value.find((item) => item.id === target.proposalId && item.status === "pending") : undefined;
      const source = proposal ? definitions.sources.find((item) => item.kind === proposal.source) : undefined;
      consume();
      setView(proposal && source ? { kind: "form", source, proposal } : { kind: "pick" });
      return;
    }
    consume();
    setView({ kind: "pick" });
  }, [target, definitions, subscriptions, proposals]);

  const edit = useCallback((id: string) => {
    if (subscriptions.status !== "ready" || !sources) return;
    const record = subscriptions.value.find((item) => item.id === id);
    const source = record ? sources.find((item) => item.kind === record.source) : undefined;
    if (record && source) setView({ kind: "form", source, record });
    else notifySpace("找不到这个来源，可能已经被卸载");
  }, [subscriptions, sources]);

  const toggle = useCallback((id: string, next: boolean) => {
    setPending((current) => ({ ...current, [id]: next }));
    const settle = () => setPending(({ [id]: _done, ...rest }) => rest);
    updateSubscription(spaceId, id, { enabled: next }).then(
      () => { settle(); actions?.reloadSubscriptions(); },
      (failure: unknown) => { settle(); notifySpace(describeFailure(failure, "没改成，请稍后重试。")); },
    );
  }, [spaceId, actions]);

  const backToList = () => setView({ kind: "list" });

  let body;
  if (view.kind === "pick") {
    body = <SourcePicker definitions={definitions} onPick={(source) => setView({ kind: "form", source })} onBack={backToList} />;
  } else if (view.kind === "form") {
    body = (
      <SubscriptionForm
        key={view.record?.id ?? view.proposal?.id ?? view.source.kind}
        spaceId={spaceId}
        source={view.source}
        {...(view.record ? { record: view.record } : {})}
        {...(view.proposal ? { proposal: view.proposal } : {})}
        onCancel={backToList}
        onSaved={({ name, generatedSecret }) => {
          setView({ kind: "list" });
          notifySpace(`已保存订阅「${name}」`);
          actions?.reloadSubscriptions();
          if (view.proposal) actions?.reloadProposals();
          if (generatedSecret) setSecret(generatedSecret);
        }}
      />
    );
  } else {
    body = (
      <>
        <SectionHead title="订阅" lead="外面来的消息会进到这个 Space 的协调 Agent。" />
        {subscriptions.status === "loading" ? <LoadingNote /> : null}
        {subscriptions.status === "error" ? <LoadFailure message={subscriptions.message} onRetry={() => actions?.reloadSubscriptions()} /> : null}
        {subscriptions.status === "ready" ? (
          <div className="flex flex-col gap-4">
            {subscriptions.value.length === 0 ? (
              <p className="rounded-act-group border border-line bg-surface px-4 py-3.5 text-act-sm text-text-muted">还没有订阅。</p>
            ) : (
              <SettingGroup>
                {subscriptions.value.map((item) => (
                  <SubscriptionRow
                    key={item.id}
                    view={item}
                    sourceName={sources?.find((source) => source.kind === item.source)?.displayName ?? item.source}
                    enabled={pending[item.id] ?? item.enabled}
                    onEdit={edit}
                    onToggle={toggle}
                  />
                ))}
              </SettingGroup>
            )}
            <div><Button variant="primary" size="md" onClick={() => setView({ kind: "pick" })}>新建订阅</Button></div>
          </div>
        ) : null}
      </>
    );
  }

  return (
    <section aria-label="订阅">
      {body}
      {secret ? <GeneratedSecretDialog label="签名密钥" secret={secret} onClose={() => setSecret(null)} /> : null}
    </section>
  );
}
