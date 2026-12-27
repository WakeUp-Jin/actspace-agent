import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type InputHTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { Check, ChevronDown, ChevronRight, CircleExclamationPoint, Minus, Plus, RotateCcw } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/Tooltip";
import { BackIconButton } from "../ui/BackIconButton";
import { Button } from "../ui/Button";
import { cn } from "../ui/cn";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuCheckboxItem, MenuContent, MenuItem, MenuTrigger } from "../ui/Menu";
import { SELECT_QUIET_TRIGGER_CLASS, SELECT_TRIGGER_CLASS, Select, type SelectOption } from "../ui/Select";

/**
 * 设置页通用展示原子组件。样式所有权：这些组件只负责"长什么样"，
 * 业务状态由调用方（各分区）持有，遵循 frontend-style-scope-conventions。
 * 视觉规则见 docs/design-docs/frontend/front-设置页规范.md。
 */

/* ---------------------------------------------------------------- 页面与分组 */

/**
 * 设置页外壳。不传 title 时不画页头，由内容自己渲染 PageHeader（例如「模型」页的
 * 二级路由要把返回箭头放进标题行）。
 */
export function PageShell({
  title,
  width = "default",
  children,
}: {
  title?: string;
  width?: "default" | "wide";
  children: ReactNode;
}) {
  return (
    <div className={cn("mx-auto w-full px-12 pb-20 pt-10 max-[600px]:px-4 max-[600px]:pb-12 max-[600px]:pt-6", width === "wide" ? "max-w-[928px]" : "max-w-[760px]")}>
      {title ? <PageHeader title={title} /> : null}
      <div className={cn("flex min-w-0 flex-col gap-8 max-[600px]:gap-7", title && "mt-8 max-[600px]:mt-6")}>{children}</div>
    </div>
  );
}

/**
 * 页面标题。二级页传 onBack：返回箭头和标题同一行、同一层级（macOS 系统设置的做法），
 * 不再在标题上方另放一个小号的返回链接；leading 放服务商 logo 这类身份图标。
 */
export function PageHeader({
  title,
  description,
  onBack,
  backLabel,
  leading,
  tag,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  onBack?: () => void;
  /** 返回目标的名字，生成「返回 X」的 aria-label 和 Tooltip。 */
  backLabel?: string;
  leading?: ReactNode;
  tag?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 items-center gap-2.5">
        {onBack ? (
          <BackIconButton backLabel={backLabel} onClick={onBack} />
        ) : null}
        {leading ? <span className="shrink-0">{leading}</span> : null}
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h2 className="min-w-0 truncate text-act-xl font-semibold leading-tight tracking-tight text-text-main">{title}</h2>
            {tag}
          </div>
          {description ? <div className="flex max-w-[62ch] flex-wrap items-center gap-1.5 text-act-xs leading-relaxed text-text-faint">{description}</div> : null}
        </div>
      </div>
      {children}
    </header>
  );
}

function GroupHeading({ level, children }: { level: 3 | 4; children: ReactNode }) {
  const className = "text-act-xs font-medium text-text-faint";
  return level === 3 ? <h3 className={className}>{children}</h3> : <h4 className={className}>{children}</h4>;
}

/** 无容器的分组标题 + 内容，用于内容不是设置行的区域（如主题缩略图、表格）。 */
export function SectionShell({
  title,
  action,
  headingLevel = 3,
  children,
}: {
  title?: string;
  action?: ReactNode;
  headingLevel?: 3 | 4;
  children: ReactNode;
}) {
  return (
    <section className="flex min-w-0 w-full flex-col gap-1">
      <GroupHeader title={title} right={action} headingLevel={headingLevel} />
      {children}
    </section>
  );
}

function GroupHeader({
  title,
  count,
  description,
  right,
  headingLevel,
}: {
  title?: string;
  count?: number;
  description?: ReactNode;
  right?: ReactNode;
  headingLevel: 3 | 4;
}) {
  if (!title && !description && !right) return null;
  return (
    <header className="flex min-h-7 items-center justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        {title ? (
          <div className="flex items-baseline gap-2">
            <GroupHeading level={headingLevel}>{title}</GroupHeading>
            {count !== undefined ? <span className="text-act-xs tabular-nums text-text-subtle">{count}</span> : null}
          </div>
        ) : null}
        {description ? <p className="max-w-[58ch] pb-1 text-act-xs leading-relaxed text-text-faint">{description}</p> : null}
      </div>
      {right ? <div className="flex shrink-0 items-center gap-1.5">{right}</div> : null}
    </header>
  );
}

/** 分组里的行用发丝线隔开，上下各收一条线。分隔线用 :where 写，优先级为零：行下的编辑区可以用 border-t-0 去掉自己头上那条。 */
export const SETTING_ROWS_CLASS = "border-y border-line/60 [:where(&>*+*)]:border-t [:where(&>*+*)]:border-line/60";

/**
 * 分组：一个小标签 + 几行设置，没有外框和底色，行之间用发丝线隔开。
 * plain：不画线，内容怎么排由调用方决定。
 */
export function SettingGroup({
  title,
  count,
  description,
  meta,
  action,
  headingLevel = 4,
  id,
  plain = false,
  ariaLabel,
  children,
}: {
  title?: string;
  /** 标题后面的数量，例如「模型 4」。 */
  count?: number;
  description?: ReactNode;
  /** 分组右上角的计数等短信息，例如「6 / 6 已启用」。 */
  meta?: ReactNode;
  /** 分组右上角的动作按钮。 */
  action?: ReactNode;
  headingLevel?: 3 | 4;
  id?: string;
  plain?: boolean;
  /** 需要让分组成为有名字的区域（region）时传。 */
  ariaLabel?: string;
  children: ReactNode;
}) {
  const right = action ?? (meta ? <span className="whitespace-nowrap text-act-xs text-text-faint">{meta}</span> : null);
  return (
    <section id={id} aria-label={ariaLabel} className="flex min-w-0 flex-col gap-1 scroll-mt-8">
      <GroupHeader title={title} count={count} description={description} right={right} headingLevel={headingLevel} />
      <div className={plain ? "contents" : SETTING_ROWS_CLASS}>
        {children}
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- 行 */

function rowPadding({ tight }: { tight?: boolean }) {
  return tight ? "min-h-10 py-1.5" : "min-h-12 py-2";
}

function RowLabel({
  title,
  description,
  monoDescription,
}: {
  title: ReactNode;
  description?: ReactNode;
  monoDescription?: boolean;
}) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-act-sm leading-snug text-text-main">{title}</div>
      {description ? (
        <div className={monoDescription ? "mt-0.5 break-all font-mono text-act-xs leading-relaxed text-text-faint" : "mt-0.5 text-act-xs leading-relaxed text-text-faint"}>
          {description}
        </div>
      ) : null}
    </>
  );
}

export function SettingRow({
  title,
  description,
  control,
  align = "center",
  tight = false,
  disabled = false,
  monoDescription = false,
  leading,
}: {
  title: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  align?: "center" | "start";
  tight?: boolean;
  /** 只负责变灰；控件本身的 disabled 由调用方传入。 */
  disabled?: boolean;
  monoDescription?: boolean;
  leading?: ReactNode;
}) {
  return (
    <div
      aria-disabled={disabled || undefined}
      className={cn(
        // 窄屏下控件留在行尾；标题至少占四成宽，控件放不下时才整块换到标题下面。
        "flex justify-between gap-6 max-[600px]:flex-wrap max-[600px]:gap-x-3 max-[600px]:gap-y-2",
        rowPadding({ tight }),
        align === "start" ? "items-start" : "items-center",
      )}
    >
      {leading ? <div className={cn("shrink-0 max-[600px]:hidden", disabled && "opacity-45")}>{leading}</div> : null}
      <div className={cn("min-w-0 flex-1 max-[600px]:min-w-[40%]", disabled && "opacity-45")}>
        <RowLabel title={title} description={description} monoDescription={monoDescription} />
      </div>
      {control ? (
        <div className={cn("flex shrink-0 items-center gap-2 max-[600px]:max-w-full max-[600px]:flex-wrap", disabled && "opacity-45")}>{control}</div>
      ) : null}
    </div>
  );
}

/**
 * 整行可点的行：右侧是当前值和箭头。展开型传 expanded，箭头旋转 90°。
 * 悬停底色画在伪元素上，比行左右各宽出 8px：行本身没有内边距，底色贴着文字会显得挤，而分隔线要和别的行对齐。
 * ROW_HOVER_CLASS 只画这块底色，什么时候显示由用的地方加（hover:before:opacity-100）。
 */
export const ROW_HOVER_CLASS =
  "relative isolate before:absolute before:-inset-x-2 before:inset-y-0 before:-z-10 before:rounded-act-sm before:bg-hover-overlay before:opacity-0 before:transition-opacity before:duration-(--motion-fast)";
const LINK_ROW_CLASS = `${ROW_HOVER_CLASS} flex w-full items-center gap-4 text-left focus-visible:outline-none disabled:cursor-not-allowed enabled:hover:before:opacity-100 focus-visible:before:opacity-100`;

export function SettingLinkRow({
  title,
  description,
  value,
  trailing,
  leading,
  onClick,
  expanded,
  ariaLabel,
  controlsId,
  tight = false,
  disabled = false,
  monoDescription = false,
}: {
  title: ReactNode;
  description?: ReactNode;
  value?: ReactNode;
  /** 值之后、箭头之前的附加内容，例如状态点。 */
  trailing?: ReactNode;
  leading?: ReactNode;
  onClick: () => void;
  expanded?: boolean;
  ariaLabel?: string;
  controlsId?: string;
  tight?: boolean;
  disabled?: boolean;
  monoDescription?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-expanded={expanded}
      aria-controls={controlsId}
      className={cn(LINK_ROW_CLASS, rowPadding({ tight }))}
    >
      {leading ? <span className={cn("-mr-1 shrink-0", disabled && "opacity-45")}>{leading}</span> : null}
      <span className={cn("block min-w-0 flex-1", disabled && "opacity-45")}>
        <RowLabel title={title} description={description} monoDescription={monoDescription} />
      </span>
      <span className={cn("flex min-w-0 shrink items-center gap-2", disabled && "opacity-45")}>
        {value !== undefined && value !== null ? (
          <span className="min-w-0 max-w-[240px] truncate text-act-sm text-text-faint">{value}</span>
        ) : null}
        {trailing}
        <ChevronRight
          size={14}
          aria-hidden="true"
          className={cn("shrink-0 text-text-subtle transition-transform duration-(--motion-base)", expanded && "rotate-90")}
        />
      </span>
    </button>
  );
}

export function SettingSubhead({ children }: { children: ReactNode }) {
  return (
    <div className="pb-1.5 pt-3 text-act-xxs font-medium text-text-subtle">
      {children}
    </div>
  );
}

/** 行下方的编辑区：内容 + 左侧提示 / 右侧「取消 / 保存」。Esc 取消。和上面那一行之间不画线，读起来是同一项。 */
export function SettingEditor({
  id,
  returnFocusId,
  children,
  hint,
  error,
  onCancel,
  onSave,
  saving = false,
  saveDisabled = false,
  saveLabel = "保存",
  saveAriaLabel,
}: {
  id?: string;
  /** 菜单打开编辑器时，指定稳定的菜单按钮；普通行使用 aria-controls 关联。 */
  returnFocusId?: string;
  children: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  onCancel: () => void;
  onSave: () => void;
  saving?: boolean;
  saveDisabled?: boolean;
  saveLabel?: string;
  saveAriaLabel?: string;
}) {
  const editorRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    let ownsFocus = editor.contains(document.activeElement);
    const trackFocus = (event: FocusEvent) => {
      ownsFocus = event.target instanceof Node && editor.contains(event.target);
    };
    document.addEventListener("focusin", trackFocus);
    return () => {
      document.removeEventListener("focusin", trackFocus);
      if (!ownsFocus && !editor.contains(document.activeElement)) return;
      // 异步保存禁用当前按钮时 Chromium 会失焦到 body，但不会产生新的 focusin。
      // 记住最后的焦点归属；用户主动聚焦其他控件后则不再恢复。
      // 卸载后再恢复，避免抢走主动移到别处的焦点，也兼容 StrictMode 的效果重放。
      queueMicrotask(() => {
        const active = document.activeElement;
        if (editor.isConnected || (active && active !== document.body && active !== document.documentElement)) return;
        const trigger = returnFocusId
          ? document.getElementById(returnFocusId)
          : id ? Array.from(document.querySelectorAll<HTMLElement>("[aria-controls]"))
            .find((element) => element.getAttribute("aria-controls") === id) : undefined;
        trigger?.focus();
      });
    };
  }, [id, returnFocusId]);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!saving) onCancel();
  };
  return (
    <div ref={editorRef} id={id} className="border-t-0 pb-4 pt-1" onKeyDown={onKeyDown}>
      {children}
      <div className="mt-2.5 flex items-center justify-between gap-3 max-[600px]:flex-col max-[600px]:items-start">
        {error ? (
          <span role="alert" className="text-act-xs leading-relaxed text-on-danger">{error}</span>
        ) : (
          <span className="text-act-xs leading-relaxed text-text-faint">{hint}</span>
        )}
        <div className="flex shrink-0 items-center gap-1.5">
          <Button variant="ghost" onClick={onCancel} disabled={saving}>取消</Button>
          <Button variant="primary" onClick={onSave} disabled={saving || saveDisabled} busy={saving} aria-label={saveAriaLabel}>
            {saving ? "保存中…" : saveLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** 一个页面内同一时间只展开一个行内编辑器。 */
export function useSingleEditor<T extends string>() {
  const [openId, setOpenId] = useState<T | null>(null);
  const open = useCallback((id: T) => setOpenId(id), []);
  const close = useCallback(() => setOpenId(null), []);
  const toggle = useCallback((id: T) => setOpenId((current) => (current === id ? null : id)), []);
  const isOpen = useCallback((id: T) => openId === id, [openId]);
  return { openId, open, close, toggle, isOpen };
}

/* ---------------------------------------------------------------- 状态与标记 */

export type StatusTone = "ok" | "off" | "warn" | "error" | "neutral";

const STATUS_DOT_CLASS: Record<StatusTone, string> = {
  ok: "h-1.5 w-1.5 bg-operational",
  off: "h-[7px] w-[7px] border-[1.5px] border-line-strong",
  warn: "h-1.5 w-1.5 bg-warning",
  error: "h-1.5 w-1.5 bg-danger",
  neutral: "h-1.5 w-1.5 bg-line-strong",
};

export function StatusDot({ tone, children }: { tone: StatusTone; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap text-act-xs",
        tone === "warn" ? "text-warning" : tone === "error" ? "text-on-danger" : "text-text-muted",
      )}
    >
      <span aria-hidden="true" data-state={tone} className={cn("shrink-0 rounded-full", STATUS_DOT_CLASS[tone])} />
      {children}
    </span>
  );
}

/** 行说明位置的琥珀色提醒，可带一个跳转动作。 */
export function InlineWarning({
  children,
  actionLabel,
  onAction,
}: {
  children: ReactNode;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-act-xs leading-relaxed text-warning">
      <CircleExclamationPoint size={13} aria-hidden="true" className="shrink-0" />
      <span>{children}</span>
      {actionLabel && onAction ? (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onAction();
          }}
          className="rounded-sm underline underline-offset-2 hover:text-on-warning focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/30"
        >
          {actionLabel}
        </button>
      ) : null}
    </span>
  );
}

export function SettingTag({ tone = "neutral", children }: { tone?: "neutral" | "warn" | "ok"; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex h-[18px] shrink-0 items-center rounded-act-xs px-1.5 text-act-xxs leading-none",
        tone === "warn" ? "bg-warning-soft font-medium text-warning"
          : tone === "ok" ? "bg-operational-soft font-medium text-operational"
            : "bg-surface-subtle text-text-faint",
      )}
    >
      {children}
    </span>
  );
}

/**
 * 分段单选：2–4 个互斥选项。选中项抬起为 surface 底色，其余为中性文字。
 * `semantics="tabs"` 时按标签页读（tablist / tab，配合调用方的 tabpanel），外观不变，窄屏也不撑满。
 */
export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  size = "default",
  semantics = "radio",
  idPrefix,
}: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  ariaLabel: string;
  size?: "default" | "sm";
  semantics?: "radio" | "tabs";
  /** 标签页语义下给每个标签生成 `${idPrefix}-tab-${value}` 的 id，面板用 aria-labelledby 指回来。 */
  idPrefix?: string;
}) {
  const tabs = semantics === "tabs";
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const index = options.findIndex((option) => option.value === value);
    let nextIndex = -1;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % options.length;
    else if (event.key === "ArrowLeft") nextIndex = (index + options.length - 1) % options.length;
    else if (tabs && event.key === "Home") nextIndex = 0;
    else if (tabs && event.key === "End") nextIndex = options.length - 1;
    if (nextIndex < 0) return;
    event.preventDefault();
    const next = options[nextIndex];
    onChange(next.value);
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-value="${next.value}"]`)?.focus();
  };
  return (
    <div role={tabs ? "tablist" : "radiogroup"} aria-label={ariaLabel} onKeyDown={onKeyDown} className="inline-flex max-w-full rounded-act-sm bg-surface-subtle p-0.5">
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role={tabs ? "tab" : "radio"}
            {...(tabs ? { "aria-selected": selected, id: idPrefix ? `${idPrefix}-tab-${option.value}` : undefined } : { "aria-checked": selected })}
            tabIndex={selected ? 0 : -1}
            data-value={option.value}
            onClick={() => onChange(option.value)}
            className={cn(
              "whitespace-nowrap rounded-act-xs font-medium transition-colors duration-(--motion-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/30",
              size === "sm" ? "h-6 px-2.5 text-act-xs" : "h-7 px-3 text-act-sm",
              selected ? "bg-surface text-text-main shadow-act-thumb" : "text-text-muted hover:text-text-main",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/* ---------------------------------------------------------------- 按钮与输入 */

const INPUT_WIDTH = { xs: "w-20", sm: "w-[120px]", md: "w-[220px]", full: "w-full" } as const;

export const SettingsInput = forwardRef<
  HTMLInputElement,
  Omit<InputHTMLAttributes<HTMLInputElement>, "width"> & {
    width?: keyof typeof INPUT_WIDTH;
    numeric?: boolean;
    mono?: boolean;
    invalid?: boolean;
    /** 表单里成组的字段：平时像一行文字，悬停有底色，聚焦才出现输入框。左边缘和文字对齐（框向左探出 8px）。 */
    quiet?: boolean;
  }
>(function SettingsInput({ width = "md", numeric = false, mono = false, invalid = false, quiet = false, className, ...rest }, ref) {
  return (
    <input
      ref={ref}
      aria-invalid={invalid || undefined}
      spellCheck={false}
      className={cn(
        "min-w-0 rounded-act-sm border text-act-sm text-text-main outline-none transition-colors placeholder:text-text-faint",
        "focus-visible:border-focus-ring focus-visible:ring-[3px] focus-visible:ring-focus-ring/15 disabled:cursor-not-allowed",
        quiet
          ? "-mx-2 h-7 px-2 enabled:hover:bg-hover-overlay focus-visible:bg-surface enabled:focus-visible:hover:bg-surface disabled:text-text-muted"
          : "h-[30px] bg-surface px-2.5 hover:border-line-strong disabled:opacity-55 disabled:hover:border-line",
        invalid ? "border-danger aria-invalid:focus-visible:border-danger aria-invalid:focus-visible:ring-danger/15" : quiet ? "border-transparent" : "border-line",
        numeric && "text-right tabular-nums",
        // 数字框的上下箭头即使不显示也占着右边的位置，行尾的数字会和别的行对不齐。
        numeric && quiet && "[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none",
        mono && "font-mono text-act-xs",
        INPUT_WIDTH[width],
        className,
      )}
      {...rest}
    />
  );
});

/* ---------------------------------------------------------------- 浮层菜单 */

// 下拉和菜单都挂到 body；定位、键盘、Esc、外部点击交给 ui 原语。

export type { SelectOption };

/** 单选下拉。选中项高亮并带勾选；options 带 group 时按组显示小标题。 */
export function SettingsSelect({
  value,
  options,
  onChange,
  disabled = false,
  ariaLabel,
  size = "default",
  placeholder,
  quiet = false,
}: {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  ariaLabel: string;
  size?: "default" | "sm";
  placeholder?: string;
  /** 设置行行尾用：平时只有当前值和箭头，宽度跟着文字走，右边缘和行对齐。筛选条、表单里不传。 */
  quiet?: boolean;
}) {
  return (
    <Select
      value={value}
      options={options}
      onValueChange={onChange}
      disabled={disabled}
      ariaLabel={ariaLabel}
      placeholder={placeholder}
      variant={quiet ? "quiet" : "box"}
      align={quiet ? "end" : "start"}
      className={quiet ? "-mr-2 max-w-[300px]" : cn(size === "sm" ? "min-w-30" : "min-w-[216px]", "max-w-[300px] max-[600px]:w-full")}
    />
  );
}

/**
 * 多选下拉。触发器和 SettingsSelect 一样，菜单项是复选框，勾选后不收起（便于连续勾选）。
 * 触发器展示已选标签拼接，空时显示 placeholder。
 */
export function MultiSelect({
  values,
  options,
  onChange,
  disabled = false,
  ariaLabel,
  placeholder = "未选择",
  quiet = false,
}: {
  values: string[];
  options: SelectOption[];
  onChange: (values: string[]) => void;
  disabled?: boolean;
  ariaLabel: string;
  placeholder?: string;
  /** 同 SettingsSelect：设置行行尾用的安静样子。 */
  quiet?: boolean;
}) {
  const selectedLabels = options.filter((o) => values.includes(o.value)).map((o) => o.label);
  const toggle = (value: string) => {
    onChange(values.includes(value) ? values.filter((v) => v !== value) : [...values, value]);
  };

  return (
    <Menu>
      <MenuTrigger asChild>
        <button
          type="button"
          aria-label={ariaLabel}
          disabled={disabled}
          className={quiet ? cn(SELECT_QUIET_TRIGGER_CLASS, "group -mr-2 max-w-[260px]") : cn(SELECT_TRIGGER_CLASS, "group min-w-[216px] max-w-[260px] max-[600px]:w-full")}
        >
          <span className={cn("truncate", selectedLabels.length === 0 && "text-text-subtle")}>
            {selectedLabels.length === 0 ? placeholder : selectedLabels.join("、")}
          </span>
          <ChevronDown
            size={14}
            className="shrink-0 text-text-faint transition-transform duration-(--motion-base) group-data-[state=open]:rotate-180 motion-reduce:transition-none"
            aria-hidden="true"
          />
        </button>
      </MenuTrigger>
      <MenuContent align="end" className="max-h-[min(280px,var(--radix-dropdown-menu-content-available-height))] min-w-(--radix-dropdown-menu-trigger-width)">
        {options.map((option) => (
          <MenuCheckboxItem
            key={option.value}
            checked={values.includes(option.value)}
            disabled={option.disabled}
            onCheckedChange={() => toggle(option.value)}
            onSelect={(event) => event.preventDefault()}
          >
            <span className="truncate">{option.label}</span>
          </MenuCheckboxItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

export type SettingsMenuItem = { label: string; onSelect: () => void; danger?: boolean; disabled?: boolean };

/** 「管理」这类按钮打开的动作菜单。 */
export function SettingsMenuButton({
  id,
  label,
  ariaLabel,
  items,
  disabled = false,
}: {
  id?: string;
  label: ReactNode;
  ariaLabel: string;
  items: SettingsMenuItem[];
  disabled?: boolean;
}) {
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button id={id} variant="ghost" aria-label={ariaLabel} disabled={disabled}>
          {label}
        </Button>
      </MenuTrigger>
      <MenuContent align="end" className="min-w-[140px]">
        {items.map((item) => (
          <MenuItem key={item.label} danger={item.danger} disabled={item.disabled} onSelect={item.onSelect}>
            {item.label}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

/* ---------------------------------------------------------------- 数值 */

/**
 * 步进器：（↺）− [值] +。纯展示，状态由调用方持有；越界时禁用对应方向按钮。
 * 传 defaultValue 后，当前值与默认不同时在左侧出现重置按钮（仿 Cursor）。
 */
export function Stepper({
  value,
  onChange,
  min,
  max,
  step = 1,
  format,
  ariaLabel,
  defaultValue,
  disabled = false,
}: {
  value: number;
  onChange: (next: number) => void;
  min: number;
  max: number;
  step?: number;
  format?: (value: number) => string;
  ariaLabel: string;
  defaultValue?: number;
  disabled?: boolean;
}) {
  const decimals = (String(step).split(".")[1] ?? "").length;
  const roundToStep = (next: number) => Number(Math.min(max, Math.max(min, next)).toFixed(decimals));
  const atMin = disabled || value <= min + 1e-9;
  const atMax = disabled || value >= max - 1e-9;
  const display = format ? format(value) : String(value);
  const canReset = !disabled && defaultValue !== undefined && Math.abs(value - defaultValue) > 1e-9;
  const stepButton = "grid h-full w-7 place-items-center rounded-act-sm text-text-faint transition-colors hover:bg-hover-overlay hover:text-text-main aria-disabled:cursor-not-allowed aria-disabled:opacity-40 aria-disabled:hover:bg-transparent aria-disabled:hover:text-text-faint";

  return (
    <div className="inline-flex items-center gap-1.5">
      {defaultValue !== undefined ? (
        <IconButton
          label={`${ariaLabel}重置`}
          tooltip={`重置 ${ariaLabel}`}
          onClick={() => onChange(defaultValue)}
          className={cn(!canReset && "invisible")}
        >
          <RotateCcw size={13} aria-hidden="true" />
        </IconButton>
      ) : null}
      <div role="group" aria-label={ariaLabel} className={cn("-mr-2 inline-flex h-7 items-center", disabled && "opacity-55")}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={`${ariaLabel}减小`}
              aria-disabled={atMin}
              onClick={() => {
                if (atMin) return;
                onChange(roundToStep(value - step));
              }}
              className={stepButton}
            >
              <Minus size={14} aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipContent>减小 {ariaLabel}</TooltipContent>
        </Tooltip>
        <span className="min-w-11 text-center text-act-sm tabular-nums text-text-main">{display}</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={`${ariaLabel}增大`}
              aria-disabled={atMax}
              onClick={() => {
                if (atMax) return;
                onChange(roundToStep(value + step));
              }}
              className={stepButton}
            >
              <Plus size={14} aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipContent>增大 {ariaLabel}</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- 保存提示 */

const SaveNoticeContext = createContext<(text?: string) => void>(() => {});

/** 设置壳内的底部"已保存"提示。只在设置中心使用，成功才提示，失败在出错的行显示。 */
export function SettingsSaveNoticeProvider({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState<{ text: string; id: number } | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const notify = useCallback((text = "已保存") => {
    window.clearTimeout(timer.current);
    setNotice({ text, id: Date.now() });
    timer.current = window.setTimeout(() => setNotice(null), 1400);
  }, []);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  return (
    <SaveNoticeContext.Provider value={notify}>
      {children}
      <div
        role="status"
        aria-live="polite"
        className={cn(
          "pointer-events-none fixed bottom-7 left-1/2 z-(--act-z-popover) inline-flex h-[30px] -translate-x-1/2 items-center gap-1.5 rounded-act-md bg-action px-3 text-act-xs font-medium text-on-action shadow-act-popover transition-[opacity,transform] duration-(--motion-base) motion-reduce:transition-none",
          notice ? "translate-y-0 opacity-100" : "translate-y-2 opacity-0",
        )}
      >
        {notice ? (
          <>
            <Check size={13} aria-hidden="true" />
            {notice.text}
          </>
        ) : null}
      </div>
    </SaveNoticeContext.Provider>
  );
}

export function useSettingsSaveNotice(): (text?: string) => void {
  return useContext(SaveNoticeContext);
}
