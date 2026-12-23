import { useState, type ReactNode } from "react";
import { Ellipsis } from "lucide-react";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Dialog, DialogContent, DialogTitle } from "../ui/Dialog";
import { Switch } from "../ui/Switch";
import { cn } from "../ui/cn";

/**
 * 服务行右侧控件（设置页规范第 8 节）：未配置只有「配置 / 连接」，不放开关；
 * 已配置是 ⋯（打开同一个配置弹窗）加可选的启用开关。
 */
export function ServiceRowControl({
  label,
  configured,
  configureLabel = "配置",
  onOpen,
  toggle,
  disabled = false,
}: {
  label: string;
  configured: boolean;
  configureLabel?: string;
  onOpen: (trigger: HTMLElement) => void;
  toggle?: { checked: boolean; disabled?: boolean; ariaLabel?: string; onChange: (next: boolean) => void };
  disabled?: boolean;
}) {
  if (!configured) {
    return (
      <Button variant="secondary" aria-label={`${configureLabel}${label}`} disabled={disabled} onClick={(event) => onOpen(event.currentTarget)}>
        {configureLabel}
      </Button>
    );
  }
  return (
    <>
      <IconButton variant="strong" label={`管理${label}`} disabled={disabled} onClick={(event) => onOpen(event.currentTarget)}>
        <Ellipsis size={15} aria-hidden="true" />
      </IconButton>
      {toggle ? (
        <Switch ariaLabel={toggle.ariaLabel ?? label} checked={toggle.checked} disabled={toggle.disabled} onChange={toggle.onChange} />
      ) : null}
    </>
  );
}

/** 两步断开：第一下只换成确认文字，第二下才执行；弹窗关闭（组件卸载）即复位。 */
export function DisconnectServiceButton({ busy, disabled, onConfirm }: { busy: boolean; disabled?: boolean; onConfirm: () => void }) {
  const [armed, setArmed] = useState(false);
  return (
    <Button
      variant="danger"
      disabled={disabled}
      onClick={() => {
        if (armed) onConfirm();
        else setArmed(true);
      }}
    >
      {busy ? "断开中…" : armed ? "再点一次，清除配置" : "断开服务"}
    </Button>
  );
}

export type ServiceDialogBusy = "save" | "disconnect" | null;

/** 服务配置小弹窗：标题是行名，下面是字段；保存失败的错误留在弹窗里。进行中不能关，点遮罩不关。 */
export function ServiceDialog({
  title,
  titleMark,
  returnFocus,
  busy,
  error,
  status,
  saveLabel = "保存",
  busyLabel = "保存中…",
  saveDisabled = false,
  onClose,
  onSave,
  onDisconnect,
  children,
}: {
  title: string;
  /** 标题左边的图标块，例如品牌标志。 */
  titleMark?: ReactNode;
  returnFocus?: HTMLElement | null;
  busy: ServiceDialogBusy;
  error: string | null;
  /** 进行中的一行说明（「正在验证…」），放在错误的位置，和错误不会同时出现。 */
  status?: ReactNode;
  /** 主按钮的文字，默认「保存」；进行中显示 `busyLabel`。 */
  saveLabel?: string;
  busyLabel?: string;
  saveDisabled?: boolean;
  onClose: () => void;
  onSave: () => void;
  onDisconnect?: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent size="sm" closeOnOutsideClick={false} returnFocus={returnFocus} className="max-h-[86vh] overflow-y-auto p-5">
        <DialogTitle className={titleMark ? "flex items-center gap-2.5 text-act-lg font-semibold text-text-main" : "text-act-lg font-semibold text-text-main"}>
          {titleMark}
          {title}
        </DialogTitle>
        <form
          className="mt-4 grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && !saveDisabled) onSave();
          }}
        >
          {children}
          {status ? <p role="status" className="flex items-center gap-2 text-act-xs text-text-muted">{status}</p> : null}
          {error ? <p role="alert" className="text-act-xs text-on-danger">{error}</p> : null}
          <div className="mt-2 flex items-center justify-between gap-3">
            <div>
              {onDisconnect ? <DisconnectServiceButton busy={busy === "disconnect"} disabled={Boolean(busy)} onConfirm={onDisconnect} /> : null}
            </div>
            <div className="flex items-center gap-2">
              <Button variant="secondary" onClick={onClose} disabled={Boolean(busy)}>取消</Button>
              <Button type="submit" variant="primary" disabled={Boolean(busy) || saveDisabled}>
                {busy === "save" ? busyLabel : saveLabel}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export const SERVICE_INPUT_CLASS =
  "h-10 w-full rounded-act-md border border-line bg-surface-subtle px-3 text-act-sm text-text-main outline-none placeholder:text-text-faint focus-visible:border-focus-ring focus-visible:ring-2 focus-visible:ring-focus-ring/20 disabled:opacity-55";

/**
 * 弹窗里的一个字段：小标题 + 控件，可带一行附注（如数据会发给谁）。
 * 字段里可能有多个控件（输入框 + 试听、步进器），所以不用 <label> 包裹；控件自己带 aria-label。
 */
export function ServiceField({ label, labelAction, note, children }: { label: string; /** 标题右边的链接，例如「获取 Token」。 */ labelAction?: ReactNode; note?: ReactNode; children: ReactNode }) {
  const heading = <span className="text-act-xs font-semibold text-text-muted">{label}</span>;
  return (
    <div className="flex flex-col gap-1.5">
      {labelAction ? <div className="flex items-center justify-between gap-3">{heading}{labelAction}</div> : heading}
      {children}
      {note ? <span className="text-act-xxs text-text-faint">{note}</span> : null}
    </div>
  );
}

/** API Key 字段：已保存的 Key 不回显，占位写「已保存在本机」，粘贴新 Key 替换。 */
export function ServiceKeyField({
  label,
  hasKey,
  value,
  onChange,
  note,
  autoFocus,
}: {
  label: string;
  hasKey: boolean;
  value: string;
  onChange: (value: string) => void;
  note?: ReactNode;
  autoFocus?: boolean;
}) {
  return (
    <ServiceField label="API Key" note={note}>
      <input
        type="password"
        autoComplete="new-password"
        autoFocus={autoFocus}
        aria-label={`${label} API Key`}
        placeholder={hasKey ? "已保存在本机，粘贴新 Key 替换" : `粘贴 ${label} API Key`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={cn(SERVICE_INPUT_CLASS, "font-mono")}
      />
    </ServiceField>
  );
}
