import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Pressable } from "../../../ui/Pressable";
import { cx } from "../../../ui/cx";

export type ToolLineProps = {
  /** 动作（读取了 3 个文件 / 编辑了 nginx.conf）。 */
  readonly verb: ReactNode;
  readonly target?: ReactNode;
  /** 动作后面紧跟的内容（+N −N 等）。 */
  readonly extra?: ReactNode;
  readonly running?: boolean;
  readonly error?: boolean;
  /** 给了就能点开：右侧箭头，children 是展开内容。 */
  readonly open?: boolean;
  readonly onToggle?: () => void;
  readonly title?: string;
  readonly children?: ReactNode;
};

/** 过程行：动作 + 浅色目标；进行中动作扫光，失败变红；可展开的行右侧有箭头。 */
export function ToolLine({ verb, target, extra, running = false, error = false, open, onToggle, title, children }: ToolLineProps) {
  const content = (
    <>
      <span className={cx("tl-verb", running && "shimmer-text")}>{verb}</span>
      {target ? <span className="tl-target" title={title}>{target}</span> : null}
      {extra}
      {onToggle ? <ChevronRight size={14} aria-hidden className={cx("transition-transform duration-(--motion-fast)", open && "rotate-90")} /> : null}
    </>
  );
  return (
    <div>
      {onToggle ? (
        <Pressable className="tl flex rounded-act-xs active:bg-transparent" data-error={error || undefined} aria-expanded={open} onClick={onToggle}>{content}</Pressable>
      ) : (
        <div className="tl" data-error={error || undefined}>{content}</div>
      )}
      {open ? children : null}
    </div>
  );
}
