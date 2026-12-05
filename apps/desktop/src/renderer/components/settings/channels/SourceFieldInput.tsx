import type { SourceField, SpaceJsonValue } from "@actspace/shared";
import { FieldInput, FieldTextarea, FormField } from "../../space/roster/FormField";
import { SettingsSelect, Toggle } from "../SettingsPrimitives";

/** 把「每行一个」的文字拆成列表；空行丢掉。 */
export function parseListText(text: string): string[] {
  return text.split(/[\n,，]/).map((item) => item.trim()).filter(Boolean);
}

export function listToText(value: SpaceJsonValue | undefined): string {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").join("\n") : "";
}

/** 字段的当前值转成表单里的文字（数字和列表也先当文字编辑，保存时再转回去）。 */
export function fieldInitialValue(field: SourceField, stored: SpaceJsonValue | undefined): SpaceJsonValue {
  const value = stored === undefined ? field.default : stored;
  switch (field.type) {
    case "boolean": return value === true;
    case "list": return listToText(value);
    case "number": return typeof value === "number" ? String(value) : typeof value === "string" ? value : "";
    default: return typeof value === "string" ? value : "";
  }
}

/** 表单里的值转成提交的值。 */
export function fieldSubmitValue(field: SourceField, value: SpaceJsonValue | undefined): SpaceJsonValue | undefined {
  switch (field.type) {
    case "boolean": return value === true;
    case "list": return parseListText(typeof value === "string" ? value : "");
    case "number": {
      const text = typeof value === "string" ? value.trim() : "";
      if (!text) return undefined;
      const parsed = Number(text);
      return Number.isFinite(parsed) ? parsed : undefined;
    }
    default: {
      const text = typeof value === "string" ? value : "";
      return text === "" ? undefined : text;
    }
  }
}

/**
 * 按字段表生成的一个输入（渠道接入页和订阅表单共用）。密钥字段是密码框：只进不出，
 * 已经设过时占位写「已设置，留空不改」。
 */
export function SourceFieldInput({ field, value, onChange, onBlur, secretSet = false, idPrefix }: {
  field: SourceField;
  value: SpaceJsonValue | undefined;
  onChange: (next: SpaceJsonValue) => void;
  /** 单行文字输入失去焦点（邮箱地址改完后判断认不认得后缀）。 */
  onBlur?: () => void;
  /** 密钥字段：已经设过。 */
  secretSet?: boolean;
  idPrefix: string;
}) {
  const id = `${idPrefix}-${field.key}`;
  const text = typeof value === "string" ? value : "";
  if (field.type === "boolean") {
    return (
      <FormField label={field.label} hint={field.description}>
        <div><Toggle checked={value === true} onChange={onChange} ariaLabel={field.label} /></div>
      </FormField>
    );
  }
  if (field.type === "select") {
    return (
      <FormField label={field.label} required={field.required ?? false} hint={field.description}>
        <SettingsSelect
          value={text}
          options={(field.options ?? []).map((option) => ({ value: option.value, label: option.label }))}
          onChange={onChange}
          ariaLabel={field.label}
          {...(field.placeholder ? { placeholder: field.placeholder } : {})}
        />
      </FormField>
    );
  }
  if (field.type === "multiline" || field.type === "list") {
    return (
      <FormField label={field.label} required={field.required ?? false} htmlFor={id} hint={field.description ?? (field.type === "list" ? "每行一个。" : undefined)}>
        <FieldTextarea id={id} rows={field.type === "list" ? 3 : 4} value={text} placeholder={field.placeholder} onChange={(event) => onChange(event.target.value)} />
      </FormField>
    );
  }
  if (field.type === "secret") {
    const placeholder = secretSet ? "已设置，留空不改" : field.generate ? "留空由系统生成，只显示一次" : "填进去之后只能覆盖，不能看";
    return (
      <FormField label={field.label} required={(field.required ?? false) && !secretSet} htmlFor={id} hint={field.description}>
        <FieldInput id={id} type="password" autoComplete="off" value={text} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />
      </FormField>
    );
  }
  return (
    <FormField label={field.label} required={field.required ?? false} htmlFor={id} hint={field.description}>
      <FieldInput id={id} type="text" inputMode={field.type === "number" ? "decimal" : undefined} value={text} placeholder={field.placeholder} onChange={(event) => onChange(event.target.value)} onBlur={onBlur} />
    </FormField>
  );
}
