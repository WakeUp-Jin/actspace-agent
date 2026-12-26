import type { HostModelSourceView } from "@actspace/shared";
import { Select } from "../../ui/Select";
import { PlainButton } from "../../ui/PlainButton";
import { cn } from "../../ui/cn";
import { ProviderLogo } from "../ProviderLogo";
import { SegmentedControl, SettingsInput } from "../SettingsPrimitives";
import { HostField } from "./host-form";
import { AUTH_SCHEME_OPTIONS, MANUAL_TYPE_OPTIONS, SOURCE_REASON_LABELS, chosenModel, type ManualDraft, type ModelDraft, type ModelSegment } from "./host-model-draft";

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
    <div role="radiogroup" aria-label="本机的模型连接">
      {sources.map((source) => {
        const checked = source.connectionId === draft.connectionId && source.selectable;
        const model = chosenModel(draft, source);
        const pick = (nextModel?: string) => onDraft({ ...draft, connectionId: source.connectionId, models: nextModel === undefined ? draft.models : { ...draft.models, [source.connectionId]: nextModel } });
        return (
          <div key={source.connectionId} className={cn("flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 py-1", !source.selectable && "opacity-60")}>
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
                <span className="whitespace-nowrap text-act-xs text-text-faint">{SOURCE_REASON_LABELS[source.reason]}</span>
              ) : source.models.length > 1 && model !== null ? (
                <Select
                  ariaLabel={`${source.label} 的模型`}
                  disabled={disabled || !source.selectable}
                  variant="quiet"
                  align="end"
                  className="-mr-2 max-w-52 max-[600px]:-ml-2 max-[600px]:mr-0"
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
    <div className="space-y-2">
      <HostField label="接口">
        <Select ariaLabel="接口" variant="quiet" disabled={disabled} className="-ml-2 max-w-full" value={manual.type} onValueChange={(next) => set("type", next as ManualDraft["type"])} options={MANUAL_TYPE_OPTIONS.map((item) => ({ value: item.value, label: item.label }))} />
      </HostField>
      <HostField input label="模型"><SettingsInput disabled={disabled} width="full" mono autoComplete="off" autoCapitalize="off" value={manual.model} onChange={(event) => set("model", event.target.value)} maxLength={512} /></HostField>
      <HostField input label="Base URL"><SettingsInput disabled={disabled} width="full" mono autoComplete="off" autoCapitalize="off" value={manual.baseUrl} onChange={(event) => set("baseUrl", event.target.value)} maxLength={2048} /></HostField>
      <HostField input label="API Key"><SettingsInput disabled={disabled} width="full" mono type="password" autoComplete="off" value={manual.key} onChange={(event) => set("key", event.target.value)} maxLength={4096} /></HostField>
      {manual.type === "anthropic-messages" ? (
        <HostField label="认证方式">
          <Select ariaLabel="认证方式" variant="quiet" disabled={disabled} className="-ml-2 max-w-full" value={manual.authScheme} onValueChange={(next) => set("authScheme", next as ManualDraft["authScheme"])} options={AUTH_SCHEME_OPTIONS.map((item) => ({ value: item.value, label: item.label }))} />
        </HostField>
      ) : null}
    </div>
  );
}
