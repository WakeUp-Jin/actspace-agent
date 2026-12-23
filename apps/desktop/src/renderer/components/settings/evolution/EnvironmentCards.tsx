import { useRef, type KeyboardEvent, type MouseEvent } from "react";
import { Check, Ellipsis, RefreshCw } from "lucide-react";
import type { EvaluationEnvironmentStatus, EvaluationPlace } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { cn } from "../../ui/cn";
import { IconButton } from "../../ui/IconButton";
import { EnvironmentMark } from "./EnvironmentMark";
import { ENVIRONMENT_NAME, ENVIRONMENT_ORDER, cardAction, cardFoot } from "./evolution-settings-model";

const ARROW_STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** 卡片里面的按钮：点它不触发卡片本身。 */
const inside = (handler: (event: MouseEvent<HTMLElement>) => void) => (event: MouseEvent<HTMLElement>) => {
  event.stopPropagation();
  handler(event);
};

/**
 * 评估环境：三张卡片单选（本机 Docker、Modal、Daytona）。
 * 点卡片做什么由 `cardAction` 定：能选就选，没连接的云端在 Harbor 装好后打开连接弹窗，没装好时不响应；方向键只在三张之间移动焦点，Enter 或空格才触发那张卡片的动作。
 */
export function EnvironmentCards({
  place,
  status,
  onSelect,
  onOpenDialog,
  onRecheck,
}: {
  place: EvaluationPlace;
  status: EvaluationEnvironmentStatus | null;
  onSelect: (place: EvaluationPlace) => void;
  onOpenDialog: (place: "modal" | "daytona", trigger: HTMLElement) => void;
  onRecheck: () => void;
}) {
  const cards = useRef(new Map<EvaluationPlace, HTMLElement>());

  const activate = (target: EvaluationPlace, trigger: HTMLElement) => {
    const action = cardAction(target, status);
    if (action === "select") {
      if (target !== place) onSelect(target);
    } else if (action === "open-dialog" && target !== "local") {
      onOpenDialog(target, trigger);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>, current: EvaluationPlace) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      activate(current, event.currentTarget);
      return;
    }
    const step = ARROW_STEP[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = ENVIRONMENT_ORDER[(ENVIRONMENT_ORDER.indexOf(current) + step + ENVIRONMENT_ORDER.length) % ENVIRONMENT_ORDER.length]!;
    const node = cards.current.get(next);
    // 方向键只移动焦点；选中或打开弹窗要按 Enter 或空格。
    node?.focus();
  };

  return (
    <div role="radiogroup" aria-label="评估环境" className="grid grid-cols-3 gap-3 max-[600px]:grid-cols-1 max-[600px]:gap-2">
      {ENVIRONMENT_ORDER.map((id) => {
        const selected = id === place;
        const name = ENVIRONMENT_NAME[id];
        const foot = cardFoot(id, status);
        return (
          <div
            key={id}
            ref={(node) => { if (node) cards.current.set(id, node); else cards.current.delete(id); }}
            role="radio"
            aria-checked={selected}
            aria-label={name}
            tabIndex={selected ? 0 : -1}
            onClick={(event) => activate(id, event.currentTarget)}
            onKeyDown={(event) => onKeyDown(event, id)}
            className={cn(
              "grid cursor-pointer grid-cols-[minmax(0,1fr)_auto] rounded-act-group border bg-surface p-3.5 transition-[border-color,box-shadow] duration-(--motion-base) max-[600px]:grid-cols-[auto_minmax(0,1fr)_auto_auto] max-[600px]:items-center max-[600px]:gap-x-3 max-[600px]:px-3 max-[600px]:py-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
              selected ? "border-transparent ring-2 ring-text-main" : "border-line hover:border-line-strong",
            )}
          >
            <span className="col-start-1 row-start-1"><EnvironmentMark place={id} /></span>
            <span className="col-span-2 col-start-1 row-start-2 mt-3 text-act-sm font-medium leading-snug text-text-main max-[600px]:col-span-1 max-[600px]:col-start-2 max-[600px]:row-start-1 max-[600px]:mt-0">{name}</span>
            <span className="col-span-2 col-start-1 row-start-3 mt-1 flex min-h-7 items-center justify-between gap-2 max-[600px]:col-span-1 max-[600px]:col-start-3 max-[600px]:row-start-1 max-[600px]:mt-0">
              {foot.kind === "connect" ? (
                <Button variant="secondary" aria-label={`连接 ${name}`} disabled={foot.disabled} onClick={inside((event) => onOpenDialog(id as "modal" | "daytona", event.currentTarget))}>连接</Button>
              ) : (
                <>
                  <span className={cn("min-w-0 truncate text-act-xs", foot.tone === "danger" ? "text-on-danger" : "text-text-muted", foot.mono && "font-mono")}>{foot.text}</span>
                  {foot.action === "recheck" ? (
                    <IconButton label="重新检查 Docker" tooltip="重新检查" className="-mr-1.5" onClick={inside(onRecheck)}>
                      <RefreshCw size={14} aria-hidden="true" />
                    </IconButton>
                  ) : null}
                  {foot.action === "manage" ? (
                    <IconButton variant="strong" label={`管理 ${name}`} tooltip={`管理 ${name}`} className="-mr-1.5 max-[600px]:mr-0" onClick={inside((event) => onOpenDialog(id as "modal" | "daytona", event.currentTarget))}>
                      <Ellipsis size={15} aria-hidden="true" />
                    </IconButton>
                  ) : null}
                </>
              )}
            </span>
            {selected ? (
              <span aria-hidden="true" className="col-start-2 row-start-1 grid size-[18px] place-items-center self-start justify-self-end rounded-full bg-action text-on-action max-[600px]:col-start-4 max-[600px]:self-center">
                <Check size={12} />
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
