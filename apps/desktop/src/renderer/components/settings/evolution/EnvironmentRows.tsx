import { useRef, type KeyboardEvent, type MouseEvent } from "react";
import { Ellipsis, RefreshCw } from "lucide-react";
import type { EvaluationEnvironmentStatus, EvaluationPlace } from "@actspace/shared";
import { Button } from "../../ui/Button";
import { cn } from "../../ui/cn";
import { IconButton } from "../../ui/IconButton";
import { ROW_HOVER_CLASS, SETTING_ROWS_CLASS } from "../SettingsPrimitives";
import { EnvironmentMark } from "./EnvironmentMark";
import { ENVIRONMENT_NAME, ENVIRONMENT_ORDER, environmentAction, environmentFoot } from "./evolution-settings-model";

const ARROW_STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** 行里面的按钮：点它不触发这一行本身。 */
const inside = (handler: (event: MouseEvent<HTMLElement>) => void) => (event: MouseEvent<HTMLElement>) => {
  event.stopPropagation();
  handler(event);
};

/**
 * 评估环境：三行单选（本机 Docker、Modal、Daytona）。
 * 点一行做什么由 `environmentAction` 定：能选就选，没连接的云端在 Harbor 装好后打开连接弹窗，没装好时不响应；方向键只在三行之间移动焦点，Enter 或空格才触发那一行的动作。
 */
export function EnvironmentRows({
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
  const rows = useRef(new Map<EvaluationPlace, HTMLElement>());

  const activate = (target: EvaluationPlace, trigger: HTMLElement) => {
    const action = environmentAction(target, status);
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
    const node = rows.current.get(next);
    // 方向键只移动焦点；选中或打开弹窗要按 Enter 或空格。
    node?.focus();
  };

  return (
    <div role="radiogroup" aria-label="评估环境" className={SETTING_ROWS_CLASS}>
      {ENVIRONMENT_ORDER.map((id) => {
        const selected = id === place;
        const name = ENVIRONMENT_NAME[id];
        const foot = environmentFoot(id, status);
        const inert = environmentAction(id, status) === "none";
        return (
          <div
            key={id}
            ref={(node) => { if (node) rows.current.set(id, node); else rows.current.delete(id); }}
            role="radio"
            aria-checked={selected}
            aria-label={name}
            tabIndex={selected ? 0 : -1}
            onClick={(event) => activate(id, event.currentTarget)}
            onKeyDown={(event) => onKeyDown(event, id)}
            className={cn(
              ROW_HOVER_CLASS,
              "flex min-h-12 items-center gap-3 py-2 focus-visible:outline-none focus-visible:before:opacity-100",
              inert ? "cursor-default" : "cursor-pointer hover:before:opacity-100",
            )}
          >
            <span aria-hidden="true" className={cn("grid size-3.5 shrink-0 place-items-center rounded-full border-[1.5px]", selected ? "border-text-main" : "border-line-strong")}>
              {selected ? <span className="size-1.5 rounded-full bg-text-main" /> : null}
            </span>
            <EnvironmentMark place={id} size={24} />
            <span className="min-w-0 flex-1 truncate text-act-sm leading-snug text-text-main">{name}</span>
            {foot.kind === "connect" ? (
              <Button variant="secondary" aria-label={`连接 ${name}`} disabled={foot.disabled} onClick={inside((event) => onOpenDialog(id as "modal" | "daytona", event.currentTarget))}>连接</Button>
            ) : (
              <span className="flex min-w-0 items-center gap-1">
                <span className={cn("min-w-0 truncate text-act-xs", foot.tone === "danger" ? "text-on-danger" : "text-text-faint", foot.mono && "font-mono")}>{foot.text}</span>
                {foot.action === "recheck" ? (
                  <IconButton label="重新检查 Docker" tooltip="重新检查" className="-mr-1.5" onClick={inside(onRecheck)}>
                    <RefreshCw size={14} aria-hidden="true" />
                  </IconButton>
                ) : null}
                {foot.action === "manage" ? (
                  <IconButton label={`管理 ${name}`} tooltip={`管理 ${name}`} className="-mr-1.5" onClick={inside((event) => onOpenDialog(id as "modal" | "daytona", event.currentTarget))}>
                    <Ellipsis size={15} aria-hidden="true" />
                  </IconButton>
                ) : null}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
