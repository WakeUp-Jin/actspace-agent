import { Check } from "lucide-react";
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { cx } from "./cx";

/**
 * 从触发处上方弹出的小菜单：绝对定位在最近的 relative 容器上方，不走 portal。
 * 点菜单外部或按 Esc 关闭。样式 .composer-menu 在 styles/session.css。
 */
export function PopMenu({ open, onClose, trigger, label, children }: { readonly open: boolean; readonly onClose: () => void; readonly trigger: RefObject<HTMLElement>; readonly label: string; readonly children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      // 触发按钮由自己的 click 切换，不能在 pointerdown 时先关掉。
      const target = event.target;
      if (target instanceof Node && !root.current?.contains(target) && !trigger.current?.contains(target)) onClose();
    };
    const onEscape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", onEscape);
    return () => { document.removeEventListener("pointerdown", outside, true); document.removeEventListener("keydown", onEscape); };
  }, [open, onClose, trigger]);
  if (!open) return null;
  return <div ref={root} role="group" aria-label={label} className="composer-menu anim-rise">{children}</div>;
}

export function MenuLabel({ children }: { readonly children: ReactNode }) {
  return <div className="composer-menu-label">{children}</div>;
}

/** 菜单里的单选行：标题 + 一句说明，选中时右侧打勾。 */
export function MenuOption({ selected, title, detail, onSelect, disabled = false }: { readonly selected: boolean; readonly title: ReactNode; readonly detail?: ReactNode; readonly onSelect: () => void; readonly disabled?: boolean }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onSelect}
      className={cx(selected && "bg-surface-subtle", "flex w-full items-center gap-3 rounded-act-md px-2.5 text-left transition-colors duration-(--motion-fast) hover:bg-hover-overlay active:bg-hover-overlay disabled:cursor-default disabled:opacity-50", detail ? "min-h-[52px] py-2" : "min-h-11")}
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-act-base">{title}</span>
        {detail ? <span className="block text-act-xs text-text-faint">{detail}</span> : null}
      </span>
      {selected ? <Check size={18} aria-hidden className="flex-none text-text-main" /> : null}
    </button>
  );
}
