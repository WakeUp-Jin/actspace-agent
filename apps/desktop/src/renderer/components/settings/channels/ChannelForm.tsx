import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, ExternalLink } from "lucide-react";
import type { ChannelView, RouteTarget, SourceDefinition, SpaceJsonValue, SpaceSummary } from "@actspace/shared";
import { listChannelRouteTargets, saveChannel, testSubscriptionSource } from "../../../api/subscriptions";
import { describeFailure } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import type { SelectOption } from "../../ui/Select";
import { PlainButton } from "../../ui/PlainButton";
import { Switch } from "../../ui/Switch";
import { FieldInput, FormError, FormField } from "../../space/roster/FormField";
import { TestResultLine, type TestResult } from "../../space/settings/form-parts";
import { PageHeader, SettingsSelect } from "../SettingsPrimitives";
import { ChannelRoutes, type RouteListState } from "./ChannelRoutes";
import { DisconnectChannelDialog } from "./DisconnectChannelDialog";
import { SourceFieldInput } from "./SourceFieldInput";
import { CHANNEL_HELP, channelIntro, channelSpaceHint, ROUTE_WAITING } from "./channel-copy";
import {
  advancedFields, autoChannelName, buildChannelInput, buildRouteTargetsInput, buildTestInput, initialChannelState, needsServerSettings, outsideFields, presetMatch, routeItems,
  setConfigValue, setFilterValue, setRoute, testFailText, testOkText, testPrecheck, validateChannel, type ChannelField, type ChannelFormState,
} from "./channel-form-model";
import { cn } from "../../ui/cn";

type TargetsLoad = { readonly status: "idle" } | { readonly status: "loading" } | { readonly status: "error"; readonly message: string } | { readonly status: "ready"; readonly targets: readonly RouteTarget[] };

/** 接入页和编辑页（V1-07 第 7.2 节）：整页替换设置页的内容区，字段按来源的字段表生成。 */
export function ChannelForm({ source, channel, defaultSpaceId, spaces, onBack, onSaved, onDisconnected }: {
  source: SourceDefinition;
  /** 给了就是编辑。 */
  channel?: ChannelView;
  /** 新建时默认选的 Space（没归档的）；一个都没有时是空串。 */
  defaultSpaceId: string;
  /** 全部 Space（含已归档），下拉只列没归档的。 */
  spaces: readonly SpaceSummary[];
  onBack: () => void;
  onSaved: (saved: ChannelView) => void;
  onDisconnected: () => void;
}) {
  const route = source.channel?.route;
  const activeSpaces = useMemo(() => spaces.filter((space) => space.state === "active"), [spaces]);
  const [state, setState] = useState<ChannelFormState>(() => {
    const initial = initialChannelState(source, channel, defaultSpaceId);
    // 渠道原来选的 Space 已经归档：不能继续选，让用户重新选一个。
    return initial.spaceId !== "" && !activeSpaces.some((space) => space.id === initial.spaceId) ? { ...initial, spaceId: "" } : initial;
  });
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [targets, setTargets] = useState<TargetsLoad>({ status: "idle" });
  const [disconnecting, setDisconnecting] = useState(false);
  const stateRef = useRef(state);
  const footerRef = useRef<HTMLElement>(null);
  stateRef.current = state;
  const targetsSeq = useRef(0);

  const update = (next: ChannelFormState) => { setState(next); setTestResult(null); setSaveError(null); };
  const problem = useMemo(() => validateChannel(source, state, channel), [source, state, channel]);
  const autoName = autoChannelName(source, state.config);
  const idPrefix = `channel-${source.kind}`;
  const editing = channel !== undefined;
  const presetField = source.accountPresets?.[0]?.field;
  const match = presetMatch(source, state.config);

  // 飞书的群列表：问来源要。拿到之前只列已经指定的。
  const loadTargets = () => {
    if (route?.targets !== "source") return;
    const current = stateRef.current;
    const early = testPrecheck(source, current, channel);
    if (early) { setTargets({ status: "error", message: early }); return; }
    const mine = ++targetsSeq.current;
    setTargets({ status: "loading" });
    listChannelRouteTargets(buildRouteTargetsInput(source, current, channel)).then(
      (list) => { if (mine === targetsSeq.current) setTargets({ status: "ready", targets: list }); },
      (failure: unknown) => { if (mine === targetsSeq.current) setTargets({ status: "error", message: describeFailure(failure, "读取失败，请稍后重试。") }); },
    );
  };
  // 编辑已有渠道时直接取；卸载后到达的结果丢弃。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在进入编辑页时取一次
  useEffect(() => {
    if (editing) loadTargets();
    return () => { targetsSeq.current += 1; };
  }, []);

  // 高级设置和群列表会把底栏推到视口外。结果出来后只滚到刚好看得见的位置。
  useEffect(() => {
    if (testResult) footerRef.current?.scrollIntoView({ block: "nearest" });
  }, [testResult, targets.status]);

  const runTest = async () => {
    setSaveError(null);
    const early = testPrecheck(source, state, channel);
    if (early) { setTestResult({ ok: false, text: early }); return; }
    setTesting(true);
    setTestResult(null);
    const tested = stateRef.current;
    try {
      const result = await testSubscriptionSource(source.kind, buildTestInput(source, tested, channel));
      if (stateRef.current !== tested) return;
      if (result.ok) {
        setTestResult({ ok: true, text: testOkText(result.message) });
        setAdvancedOpen(true);
        loadTargets();
      } else {
        setTestResult({ ok: false, text: testFailText(result.message) });
      }
    } catch (failure) {
      if (stateRef.current === tested) setTestResult({ ok: false, text: testFailText(describeFailure(failure, "")) });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    if (saving) return;
    if (problem) { setAttempted(true); return; }
    setSaving(true);
    setSaveError(null);
    try {
      onSaved(await saveChannel(buildChannelInput(source, state, channel)));
    } catch (failure) {
      setSaveError(describeFailure(failure, "保存失败，请稍后重试。"));
      setSaving(false);
    }
  };

  const spaceOptions: SelectOption[] = activeSpaces.map((space) => ({ value: space.id, label: space.name }));
  // 已经指定给了归档或已删的 Space：照样列出来，免得下拉显示成空白。
  const routeSpaceOptions: SelectOption[] = [
    ...spaceOptions,
    ...[...new Set(Object.values(state.routes))].filter((id) => !activeSpaces.some((space) => space.id === id)).map((id) => ({
      value: id,
      label: `${spaces.find((space) => space.id === id)?.name ?? id}（已归档）`,
    })),
  ];

  const renderField = (item: ChannelField) => {
    const { field } = item;
    if (field.type === "secret") {
      return <SourceFieldInput key={`account-${field.key}`} field={field} idPrefix={idPrefix} value={state.secret} secretSet={channel?.hasSecret ?? false} onChange={(next) => update({ ...state, secret: typeof next === "string" ? next : "" })} />;
    }
    if (item.scope === "account") {
      return (
        <SourceFieldInput
          key={`account-${field.key}`}
          field={field}
          idPrefix={idPrefix}
          value={state.config[field.key]}
          onChange={(next: SpaceJsonValue) => update(setConfigValue(source, state, field.key, next))}
          {...(field.key === presetField ? { onBlur: () => { if (needsServerSettings(source, stateRef.current)) setAdvancedOpen(true); } } : {})}
        />
      );
    }
    return <SourceFieldInput key={`filter-${field.key}`} field={field} idPrefix={idPrefix} value={state.filter[field.key]} onChange={(next) => update(setFilterValue(state, field.key, next))} />;
  };

  const routeList: RouteListState = route?.targets === "field"
    ? (routeItems(source, state, null).length === 0 ? { status: "waiting", text: `先在上面填${route.label}，这里就能给每个${route.label}指定 Space。` } : { status: "ready" })
    : targets.status === "ready" ? { status: "ready" }
      : targets.status === "idle" ? { status: "waiting", text: ROUTE_WAITING }
        : targets;
  const items = routeItems(source, state, targets.status === "ready" ? targets.targets : null);
  const help = CHANNEL_HELP[source.kind];
  const intro = channelIntro(source.kind);
  const spaceHint = channelSpaceHint(source.kind);
  const advancedAccount = advancedFields(source);

  return (
    <>
      <PageHeader
        title={`${editing ? "编辑" : "接入"}${source.displayName}`}
        onBack={onBack}
        backLabel="渠道"
        {...(intro || help ? { description: (
          <>
            {intro ? <span>{intro}</span> : null}
            {help ? (
              <a href={help.href} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-text-main underline underline-offset-2 hover:text-text-muted">
                {help.label}<ExternalLink size={12} aria-hidden="true" />
              </a>
            ) : null}
          </>
        ) } : {})}
      />
      <form
        aria-label={`${editing ? "编辑" : "接入"}${source.displayName}`}
        className="flex max-w-[560px] flex-col gap-5"
        onSubmit={(event) => { event.preventDefault(); void save(); }}
      >
        {outsideFields(source).map(renderField)}

        <FormField label="消息送到" hint={spaceHint}>
          <div>
            <SettingsSelect
              value={state.spaceId}
              options={spaceOptions}
              onChange={(spaceId) => update({ ...state, spaceId })}
              ariaLabel="消息送到"
              disabled={activeSpaces.length === 0}
              placeholder={activeSpaces.length === 0 ? "还没有 Space" : "选一个 Space"}
            />
          </div>
        </FormField>

        <div className="flex flex-col gap-4">
          <PlainButton
            type="button"
            aria-expanded={advancedOpen}
            aria-controls={`${idPrefix}-advanced`}
            onClick={() => setAdvancedOpen((open) => !open)}
            className="-ml-1.5 inline-flex w-fit items-center gap-1.5 rounded-act-sm px-1.5 py-1 text-act-sm font-medium text-text-muted transition-colors hover:bg-hover-overlay hover:text-text-main"
          >
            <ChevronRight size={14} aria-hidden="true" className={cn("transition-transform duration-(--motion-base)", advancedOpen && "rotate-90")} />
            高级设置
          </PlainButton>
          {advancedOpen ? (
            <div id={`${idPrefix}-advanced`} className="flex flex-col gap-5 border-l-2 border-line pl-4">
              {route ? (
                <ChannelRoutes
                  label={route.label}
                  list={routeList}
                  items={items}
                  routes={state.routes}
                  spaceOptions={routeSpaceOptions}
                  onChange={(key, spaceId) => update(setRoute(state, key, spaceId))}
                  {...(route.targets === "source" ? { onRefresh: loadTargets } : {})}
                />
              ) : null}
              {source.supportsReply ? (
                <div className="flex items-center justify-between gap-6">
                  <p className="text-act-xs font-medium text-text-main">允许回复</p>
                  <Switch checked={state.replyAllowed} onChange={(replyAllowed) => update({ ...state, replyAllowed })} ariaLabel="允许回复" />
                </div>
              ) : null}
              {match && (match.kind === "known" || needsServerSettings(source, state)) && advancedAccount.some((item) => item.scope === "account") ? (
                <p className="text-act-xs leading-relaxed text-text-muted">
                  {match.kind === "known" ? `按 ${match.suffix} 自动填好了，一般不用改。` : "没认出这个邮箱，填一下服务器。"}
                </p>
              ) : null}
              {advancedAccount.map(renderField)}
              <FormField label="名字" htmlFor={`${idPrefix}-name`}>
                <FieldInput id={`${idPrefix}-name`} value={state.name} placeholder={autoName} maxLength={60} onChange={(event) => update({ ...state, name: event.target.value })} />
              </FormField>
            </div>
          ) : null}
        </div>

        <footer ref={footerRef} className="flex flex-col gap-2.5 border-t border-line/60 pt-4">
          <TestResultLine testing={testing} result={saveError ? null : testResult} />
          {attempted && problem ? <p role="alert" data-testid="form-problem" className="text-act-xs text-on-danger">{problem}</p> : null}
          <FormError message={saveError} />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="secondary" size="md" busy={testing} disabled={testing || saving} onClick={() => void runTest()}>检查连接</Button>
            {editing ? <Button type="button" variant="danger" size="md" disabled={saving} onClick={() => setDisconnecting(true)}>断开</Button> : null}
            <span className="grow" />
            <Button type="button" variant="secondary" size="md" disabled={saving} onClick={onBack}>取消</Button>
            <Button type="submit" variant="primary" size="md" busy={saving} disabled={saving}>保存</Button>
          </div>
        </footer>
      </form>
      {disconnecting && channel ? (
        <DisconnectChannelDialog channel={channel} sourceName={source.displayName} onClose={() => setDisconnecting(false)} onDisconnected={onDisconnected} />
      ) : null}
    </>
  );
}
