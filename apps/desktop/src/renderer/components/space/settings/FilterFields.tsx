import { type ReactNode, useSyncExternalStore } from "react";
import { subscribeSessionClock } from "../../sidebar/session-clock";
import type { SourceDefinition, SourceField, SpaceJsonValue } from "@actspace/shared";
import { SegmentedControl, SettingsSelect } from "../../settings/SettingsPrimitives";
import { SourceFieldInput } from "../../settings/channels/SourceFieldInput";
import { FormField } from "../roster/FormField";
import { isScheduleSource, scheduleNext, visibleFilterFields, type FormState } from "./subscription-form-model";
import { cn } from "../../ui/cn";

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"].map((label, index) => ({ value: String(index), label }));
const ZONES: readonly { value: string; label: string }[] = [
  { value: "Asia/Shanghai", label: "Asia/Shanghai · 北京" },
  { value: "Asia/Tokyo", label: "Asia/Tokyo · 东京" },
  { value: "Asia/Singapore", label: "Asia/Singapore · 新加坡" },
  { value: "Europe/London", label: "Europe/London · 伦敦" },
  { value: "Europe/Berlin", label: "Europe/Berlin · 柏林" },
  { value: "America/New_York", label: "America/New_York · 纽约" },
  { value: "America/Los_Angeles", label: "America/Los_Angeles · 洛杉矶" },
  { value: "UTC", label: "UTC" },
];

type Props = {
  readonly source: SourceDefinition;
  readonly values: FormState["values"];
  readonly onChange: (key: string, value: SpaceJsonValue) => void;
  readonly idPrefix: string;
};

/** 订阅表单里按来源字段表生成的那一块（不含密钥字段）。定时来源有自己的分段、星期、时区和「下一次」。 */
export function FilterFields({ source, values, onChange, idPrefix }: Props) {
  if (isScheduleSource(source)) return <ScheduleFields source={source} values={values} onChange={onChange} idPrefix={idPrefix} />;
  return (
    <>
      {visibleFilterFields(source, values).map((field) => (
        <SourceFieldInput key={field.key} field={field} value={values[field.key]} onChange={(next) => onChange(field.key, next)} idPrefix={idPrefix} />
      ))}
    </>
  );
}

function ScheduleFields({ source, values, onChange, idPrefix }: Props) {
  const minute = useSyncExternalStore(subscribeSessionClock, () => Math.floor(Date.now() / 60_000));
  const next = scheduleNext(source, values, minute * 60_000);
  const nextLine = next ? (
    <p key="next-run" role="status" className={cn("text-act-xs", next.ok ? "text-text-muted" : "text-on-danger")} data-testid="schedule-next">{next.ok ? next.text : "时间格式不对"}</p>
  ) : null;
  const rendered: ReactNode[] = [];
  let nextPlaced = false;
  for (const field of visibleFilterFields(source, values)) {
    if (field.key === "text" && !nextPlaced) { rendered.push(nextLine); nextPlaced = true; }
    rendered.push(<ScheduleField key={field.key} field={field} value={values[field.key]} onChange={(value) => onChange(field.key, value)} idPrefix={idPrefix} />);
  }
  if (!nextPlaced) rendered.push(nextLine);
  return <>{rendered}</>;
}

function ScheduleField({ field, value, onChange, idPrefix }: { field: SourceField; value: SpaceJsonValue | undefined; onChange: (next: SpaceJsonValue) => void; idPrefix: string }) {
  const current = typeof value === "string" ? value : "";
  if (field.key === "mode" && field.type === "select" && field.options && field.options.length <= 4) {
    return (
      <FormField label={field.label} required={field.required ?? false}>
        <div><SegmentedControl value={current} options={field.options} onChange={onChange} ariaLabel={field.label} /></div>
      </FormField>
    );
  }
  if (field.key === "weekday" && field.type === "number") {
    return (
      <FormField label="星期" required={field.required ?? false}>
        <SettingsSelect value={current} options={WEEKDAYS} onChange={onChange} ariaLabel="星期" placeholder="选星期几" />
      </FormField>
    );
  }
  if (field.key === "timezone" && field.type === "text") {
    const options = ZONES.some((zone) => zone.value === current) || current === "" ? ZONES : [{ value: current, label: current }, ...ZONES];
    return (
      <FormField label="时区" required={field.required ?? false}>
        <SettingsSelect value={current} options={[...options]} onChange={onChange} ariaLabel="时区" placeholder="选时区" />
      </FormField>
    );
  }
  return <SourceFieldInput field={field} value={value} onChange={onChange} idPrefix={idPrefix} />;
}
