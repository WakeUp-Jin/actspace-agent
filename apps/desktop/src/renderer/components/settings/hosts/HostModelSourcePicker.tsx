import type { HostModelSourceView } from "@actspace/shared";
import { Select } from "../../ui/Select";
import { PlainButton } from "../../ui/PlainButton";
import { cn } from "../../ui/cn";
import { ProviderLogo } from "../ProviderLogo";
import { SegmentedControl, SettingsInput } from "../SettingsPrimitives";
import { AUTH_SCHEME_OPTIONS, MANUAL_TYPE_OPTIONS, SOURCE_REASON_LABELS, chosenModel, type ManualDraft, type ModelDraft, type ModelSegment } from "./host-model-draft";

const LABEL_CLASS = "block space-y-1.5 text-act-sm text-text-main";
const SEGMENTS: readonly { value: ModelSegment; label: string }[] = [{ value: "local", label: "用本机的" }, { value: "manual", label: "手动填" }];

/** 编辑区顶部的分段和下面的内容：本机连接单选列表，或手动填的四项。 */
export function HostModelSourcePicker({ sources, draft, disabled, onDraft }: {
  sources: readonly HostModelSourceView[];
  draft: ModelDraft;
  disabled: boolean;
  onDraft: (next: ModelDraft) => void;
}) {
  return (
    <div className="space-y-3">
      <SegmentedControl ariaLabel="模型来源" size="sm" value={draft.segment} options={SEGMENTS} onChange={(segment) => onDraft({ ...draft, segment })} />
      {draft.segment === "local" ? (
        <LocalSources sources={sources} draft={draft} disabled={disabled} onDraft={onDraft} />
      ) : (
        <ManualFields manual={draft.manual} disabled={disabled} onChange={(manual) => onDraft({ ...draft, manual })} />
      )}
    </div>
  );
}

function LocalSources({ sources, draft, disabled, onDraft }: { sources: readonly HostModelSourceView[]; draft: ModelDraft; disabled: boolean; onDraft: (next: ModelDraft) => void }) {
  return (
    <div role="radiogroup" aria-label="本机的模型连接" className="divide-y divide-line/60 rounded-act-md bg-surface">
      {sources.map((source) => {
        const checked = source.connectionId === draft.connectionId && source.selectable;
        const model = chosenModel(draft, source);
        const pick = (nextModel?: string) => onDraft({ ...draft, connectionId: source.connectionId, models: nextModel === undefined ? draft.models : { ...draft.models, [source.connectionId]: nextModel } });
        return (
          <div key={source.connectionId} className={cn("flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2", !source.selectable && "opacity-60")}>
            <PlainButton
              role="radio"
              aria-checked={checked}
              aria-label={source.label}
              disabled={disabled || !source.selectable}
              onClick={() => pick()}
              className="flex min-w-0 flex-1 basis-40 items-center gap-2.5 rounded-act-sm disabled:cursor-not-allowed"
            >
              <span aria-hidden="true" className={cn("grid size-3.5 shrink-0 place-items-center rounded-full border-[1.5px]", checked ? "border-text-main" : "border-line-strong")}>
                {checked ? <span className="size-1.5 rounded-full bg-text-main" /> : null}
              </span>
              <ProviderLogo provider={source.providerId} size="xs" />
              <span className="min-w-0 truncate text-act-sm text-text-main" title={source.label}>{source.label}</span>
              <span className="shrink-0 whitespace-nowrap text-act-xs text-text-faint">{source.protocolLabel}</span>
            </PlainButton>
            <div className="ml-auto flex min-w-0 items-center justify-end max-[600px]:ml-6 max-[600px]:basis-full max-[600px]:justify-start">
              {source.reason ? (
                <span className="whitespace-nowrap text-act-xs text-text-muted">{SOURCE_REASON_LABELS[source.reason]}</span>
              ) : source.models.length > 1 && model !== null ? (
                <Select
                  ariaLabel={`${source.label} 的模型`}
                  disabled={disabled || !source.selectable}
                  className="w-52 max-[600px]:w-full"
                  value={model}
                  onValueChange={(next) => pick(next)}
                  options={source.models.map((item) => ({ value: item.id, label: item.label }))}
                />
              ) : (
                <span className="min-w-0 truncate text-act-sm text-text-muted" title={model ?? undefined}>{source.models[0]?.label ?? ""}</span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ManualFields({ manual, disabled, onChange }: { manual: ManualDraft; disabled: boolean; onChange: (next: ManualDraft) => void }) {
  const set = <K extends keyof ManualDraft>(key: K, value: ManualDraft[K]) => onChange({ ...manual, [key]: value });
  return (
    <div className="space-y-3">
      <div className={LABEL_CLASS}>
        <span>接口</span>
        <Select ariaLabel="接口" disabled={disabled} className="w-full" value={manual.type} onValueChange={(next) => set("type", next as ManualDraft["type"])} options={MANUAL_TYPE_OPTIONS.map((item) => ({ value: item.value, label: item.label }))} />
      </div>
      <label className={LABEL_CLASS}><span>模型</span><SettingsInput disabled={disabled} width="full" mono autoComplete="off" autoCapitalize="off" value={manual.model} onChange={(event) => set("model", event.target.value)} maxLength={512} /></label>
      <label className={LABEL_CLASS}><span>Base URL</span><SettingsInput disabled={disabled} width="full" mono autoComplete="off" autoCapitalize="off" value={manual.baseUrl} onChange={(event) => set("baseUrl", event.target.value)} maxLength={2048} /></label>
      <label className={LABEL_CLASS}><span>API Key</span><SettingsInput disabled={disabled} width="full" mono type="password" autoComplete="off" value={manual.key} onChange={(event) => set("key", event.target.value)} maxLength={4096} /></label>
      {manual.type === "anthropic-messages" ? (
        <div className={LABEL_CLASS}>
          <span>认证方式</span>
          <Select ariaLabel="认证方式" disabled={disabled} className="w-full" value={manual.authScheme} onValueChange={(next) => set("authScheme", next as ManualDraft["authScheme"])} options={AUTH_SCHEME_OPTIONS.map((item) => ({ value: item.value, label: item.label }))} />
        </div>
      ) : null}
    </div>
  );
}
