import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type { PrimaryAction } from "../../sessions/composer-state";
import { SendButton } from "../../ui/SendButton";

export type ComposerBoxProps = {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  readonly placeholder: string;
  readonly ariaLabel: string;
  readonly textareaRef?: RefObject<HTMLTextAreaElement>;
  readonly disabled?: boolean;
  readonly enterKeyHint?: "send" | "enter";
  /** 下面一行左侧：模型和权限的小胶囊，或新建时的一行小字。 */
  readonly footer: ReactNode;
  readonly action: PrimaryAction;
  readonly sendLabel?: string;
  readonly onSubmit: () => void;
  /** 拒绝审批后等用户说明：保持聚焦样式。 */
  readonly attention?: boolean;
};

const MAX_HEIGHT = 158;

/** 输入框卡片（圆角 18）：上面多行文本，最多长到 6 行后内部滚动；下面一行左侧 footer、右侧圆形主按钮。 */
export function ComposerBox({ value, onChange, onKeyDown, placeholder, ariaLabel, textareaRef, disabled = false, enterKeyHint = "enter", footer, action, sendLabel, onSubmit, attention = false }: ComposerBoxProps) {
  const own = useRef<HTMLTextAreaElement>(null);
  const area = textareaRef ?? own;
  useLayoutEffect(() => {
    const element = area.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT)}px`;
  }, [value, area]);
  return (
    <div className="composer" data-attention={attention || undefined}>
      <textarea ref={area} rows={1} className="composer-text" value={value} placeholder={placeholder} aria-label={ariaLabel} enterKeyHint={enterKeyHint} disabled={disabled} onChange={event => onChange(event.target.value)} onKeyDown={onKeyDown} />
      <div className="composer-bar">
        {footer}
        <SendButton stop={action === "stop"} sendLabel={sendLabel} disabled={action === "disabled"} onClick={onSubmit} />
      </div>
    </div>
  );
}
