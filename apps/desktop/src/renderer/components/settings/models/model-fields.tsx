import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { Check } from "lucide-react";
import type { ConnectionModelView } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { cn } from "../../ui/cn";
import { PlainButton } from "../../ui/PlainButton";
import { ProviderLogo } from "../ProviderLogo";
import { SettingsInput } from "../SettingsPrimitives";
import { familyLogo } from "./model-view";

/** 设置 › 模型里反复出现的小件：表单行、属性行、家族 mark、失焦提交的输入框、「已保存」、选项 pill。 */

/** 连接表单的一行：左边 112px 的标签，右边是值。窄屏下标签缩成小字放到值上面。 */
export function FieldRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-11 items-center gap-3 py-1.5 max-[600px]:flex-col max-[600px]:items-stretch max-[600px]:gap-0.5 max-[600px]:py-2">
      <div className="w-28 shrink-0 text-act-sm text-text-main max-[600px]:w-full max-[600px]:text-act-xs max-[600px]:text-text-faint">{label}</div>
      <div className="relative flex min-h-7 min-w-0 flex-1 items-center gap-2">{children}</div>
    </div>
  );
}

/**
 * 模型展开后的一行属性：左边 96px 的小标签，右边是值。用户改过、目录里又有原值时，值后面给「已修改 · 恢复」。
 * top：值有两行（价格）时标签贴顶对齐。
 */
export function Prop({ label, note, top = false, onRestore, children }: { label: string; note?: ReactNode; top?: boolean; onRestore?: () => void; children: ReactNode }) {
  return (
    <div className={cn("flex min-h-8 gap-3 max-[600px]:flex-col max-[600px]:items-stretch max-[600px]:gap-1 max-[600px]:py-1.5", top ? "items-start py-1.5" : "items-center")}>
      <div className={cn("w-24 shrink-0 text-act-xs leading-snug text-text-faint max-[600px]:w-full", top && "pt-0.5")}>
        {label}
        {note ? <span className="block text-act-xxs text-text-subtle max-[600px]:ml-1.5 max-[600px]:inline">{note}</span> : null}
      </div>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1">
        {children}
        {onRestore ? (
          <span className="ml-1 flex items-center gap-0.5">
            <span className="text-act-xxs text-text-subtle">已修改</span>
            <Button variant="ghost" size="xs" aria-label={`恢复${label}`} onClick={onRestore}>恢复</Button>
          </span>
        ) : null}
      </div>
    </div>
  );
}

/** 模型行开头的家族 mark，16px，不带底色。没有标识的厂商用首字母占位，不借用别家的 Logo。 */
export function FamilyMark({ model }: { model: Pick<ConnectionModelView, "apiModel" | "effective"> }) {
  const key = familyLogo(model);
  if (key) return <ProviderLogo logoKey={key} size="mark" />;
  const letter = model.apiModel.replace(/^[^/]+\//, "").slice(0, 1).toUpperCase();
  return (
    <span aria-hidden="true" className="grid h-4 w-4 shrink-0 place-items-center rounded-act-xs bg-surface-subtle text-act-3xs font-semibold text-text-faint">
      {letter}
    </span>
  );
}

/** 短暂出现的「已保存」。每次保存换一个 key 重新播放。inline：跟在文字后面，不盖在输入框里。 */
export function SavedMark({ offset = "right-2.5", inline = false }: { offset?: string; inline?: boolean }) {
  return (
    <span className={cn("pointer-events-none flex items-center gap-1 whitespace-nowrap text-act-xs text-operational animate-[settings-saved-fade_1.8s_forwards] motion-reduce:animate-none", !inline && "absolute inset-y-0", !inline && offset)}>
      <Check size={12} aria-hidden="true" />
      已保存
    </span>
  );
}

/** 失焦或回车才提交；onCommit 返回 false 表示输入不合法，输入框退回原值。Esc 放弃这次修改。 */
export function CommitInput({ value, onCommit, ...rest }: Omit<ComponentProps<typeof SettingsInput>, "value" | "onChange" | "onBlur"> & { value: string; onCommit: (text: string) => boolean | void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <SettingsInput
      {...rest}
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => { if (text !== value && onCommit(text) === false) setText(value); }}
      onKeyDown={(event) => {
        if (event.key === "Enter") (event.target as HTMLInputElement).blur();
        if (event.key === "Escape") { event.stopPropagation(); setText(value); }
      }}
    />
  );
}

/**
 * 选项 pill：选中的有底色和加粗，没选中的只是灰字。
 * role="checkbox" 是可以多选的开关（思考档位、Fast）；不传 role 时是一组里只选一个的按钮（上下文长度预设），用 aria-pressed 表达。
 */
export function Pill({ checked, role, disabled = false, onClick, children }: { checked: boolean; role?: "checkbox"; disabled?: boolean; onClick?: () => void; children: ReactNode }) {
  return (
    <PlainButton
      role={role}
      {...(role ? { "aria-checked": checked } : { "aria-pressed": checked })}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "inline-flex h-6 items-center rounded-act-sm px-2 text-act-xs transition-colors duration-(--motion-fast)",
        checked ? "bg-selected font-medium text-text-main" : "text-text-faint",
        disabled ? "cursor-default" : !checked && "hover:bg-hover-overlay hover:text-text-main",
      )}
    >
      {children}
    </PlainButton>
  );
}
