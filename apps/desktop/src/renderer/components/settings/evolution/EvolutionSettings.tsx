import { useRef, useState } from "react";
import type { EvaluationCloudProvider } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { SettingGroup, SettingRow, SettingsInput, Toggle } from "../SettingsPrimitives";
import { DatasetGroup } from "./DatasetGroup";
import { EnvironmentCards } from "./EnvironmentCards";
import { EnvironmentKeyDialog } from "./EnvironmentKeyDialog";
import { useEvolutionSettings } from "./use-evolution-settings";

/** 设置 › 自进化：定时运行、评估环境、评估（V2-03 §3.7）。 */
export function EvolutionSettings() {
  const state = useEvolutionSettings();
  const { settings, status, loadError, saveError } = state;
  const [dialog, setDialog] = useState<EvaluationCloudProvider | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const [time, setTime] = useState<{ source: string; value: string } | null>(null);

  if (loadError) {
    return (
      <div role="alert" className="flex items-center gap-3 text-act-sm text-danger">
        <span>{loadError}</span>
        <Button variant="secondary" size="xs" onClick={state.load}>重试</Button>
      </div>
    );
  }
  if (!settings) return <p role="status" className="text-act-sm text-text-faint">正在读取…</p>;

  const timeValue = time && time.source === settings.schedule.time ? time.value : settings.schedule.time;
  return (
    <>
      {saveError ? <p role="alert" className="text-act-xs text-danger">{saveError}</p> : null}
      <SettingGroup title="定时运行" headingLevel={3}>
        <SettingRow
          title="每天自动运行"
          control={<Toggle ariaLabel="每天自动运行" checked={settings.schedule.enabled} onChange={(enabled) => void state.update({ schedule: { enabled } })} />}
        />
        <SettingRow
          title="运行时间"
          disabled={!settings.schedule.enabled}
          control={
            <SettingsInput
              type="time"
              width="sm"
              aria-label="运行时间"
              disabled={!settings.schedule.enabled}
              value={timeValue}
              onChange={(event) => {
                setTime({ source: settings.schedule.time, value: event.target.value });
                if (/^([01]\d|2[0-3]):[0-5]\d$/.test(event.target.value)) void state.update({ schedule: { time: event.target.value } });
              }}
            />
          }
        />
      </SettingGroup>

      <section className="flex min-w-0 flex-col gap-2.5">
        <h3 className="px-0.5 text-act-sm font-semibold text-text-main">评估环境</h3>
        {status && !status.base.ok ? (
          <p role="alert" className="px-0.5 text-act-xs text-on-danger">{status.base.detail ?? "评估服务不可用"}。</p>
        ) : null}
        <EnvironmentCards
          place={settings.evaluation.place}
          status={status}
          onSelect={(place) => void state.update({ evaluation: { place } })}
          onOpenDialog={(provider, node) => { trigger.current = node; setDialog(provider); }}
          onRecheck={() => void state.refreshStatus()}
        />
      </section>

      <DatasetGroup evaluation={settings.evaluation} onUpdate={state.update} />

      {dialog && status ? (
        <EnvironmentKeyDialog
          provider={dialog}
          status={status}
          returnFocus={trigger.current}
          onStatus={state.applyStatus}
          onDone={() => void state.reloadSettings()}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </>
  );
}
