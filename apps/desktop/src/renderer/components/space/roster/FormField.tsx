import { forwardRef, type ReactNode, type TextareaHTMLAttributes } from "react";
import { cn } from "../../ui/cn";

/** 表单里的一行：标签（必填带红点）、控件、说明。名册表单、渠道接入页和订阅表单共用。 */
export function FormField({ label, required = false, hint, htmlFor, children }: {
  label: ReactNode;
  required?: boolean;
  hint?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={htmlFor} className="flex items-center gap-1.5 text-act-xs font-medium text-text-main">
        {label}
        {required ? <span className="h-1.5 w-1.5 rounded-full bg-danger" role="img" aria-label="必填" /> : null}
      </label>
      {children}
      {hint ? <p className="text-act-xs leading-relaxed text-text-muted">{hint}</p> : null}
    </div>
  );
}

const TEXT_INPUT_CLASS =
  "w-full min-w-0 rounded-act-sm border border-line bg-surface px-2.5 text-act-sm text-text-main outline-none transition-colors placeholder:text-text-subtle hover:border-line-strong focus-visible:border-focus-ring focus-visible:ring-[3px] focus-visible:ring-focus-ring/15 disabled:cursor-not-allowed disabled:opacity-55";

export const FieldInput = forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function FieldInput({ className, ...rest }, ref) {
  return <input ref={ref} spellCheck={false} className={cn(TEXT_INPUT_CLASS, "h-8", className)} {...rest} />;
});

export const FieldTextarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function FieldTextarea({ className, ...rest }, ref) {
  return <textarea ref={ref} spellCheck={false} className={cn(TEXT_INPUT_CLASS, "resize-y py-1.5 leading-relaxed", className)} {...rest} />;
});

/** 表单底部的红字：写入失败原因，不关表单。 */
export function FormError({ message }: { message: string | null }) {
  return message ? <p role="alert" className="text-act-xs leading-relaxed text-on-danger">{message}</p> : null;
}
