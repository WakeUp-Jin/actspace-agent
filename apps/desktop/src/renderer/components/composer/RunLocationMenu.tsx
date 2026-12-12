import { Check, GitFork, Laptop } from "lucide-react";
import type { ReactElement } from "react";
import type { SessionRunLocation } from "@actspace/shared";
import type { HostConnectionState } from "@actspace/shared/host-protocol";
import { describeReadiness, type ReadinessTone } from "../../target/readiness";
import type { Capability, RunTarget } from "../../target/run-target";
import { cn } from "../ui/cn";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "../ui/Menu";

export type RunTargetDotTone = "connected" | ReadinessTone;

const DOT_CLASS: Record<RunTargetDotTone, string> = {
  connected: "bg-operational",
  pending: "bg-warning animate-pulse motion-reduce:animate-none",
  offline: "border-[1.5px] border-text-subtle",
  error: "bg-danger",
};

/** 运行目标的状态点：运行位置菜单的 Host 行、新建页的运行位置按钮、对话中的状态行共用。 */
export function RunTargetDot({ tone, className }: { tone: RunTargetDotTone; className?: string }) {
  return <span aria-hidden="true" data-tone={tone} className={cn("inline-block size-[7px] shrink-0 rounded-full", DOT_CLASS[tone], className)} />;
}

export function hostStateTone(state: HostConnectionState): RunTargetDotTone {
  return state === "connected" ? "connected" : describeReadiness({ state }, "").tone ?? "error";
}

/** Host 行右侧的状态文字；connected 时不显示。 */
export function hostStateLabel(state: HostConnectionState): string | null {
  return state === "connected" ? null : describeReadiness({ state }, "").label;
}

export type RunLocationMenuProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 触发按钮，经 MenuTrigger asChild 挂上。 */
  children: ReactElement;
  target: RunTarget;
  /** 本机时是原地运行还是新建工作树。 */
  runLocation: SessionRunLocation;
  newWorktree: Capability;
  /** 新建工作树的起点分支，用在说明「从 {branch} 创建隔离分支」。 */
  branch?: string;
  onSelectLocal: () => void;
  onSelectWorktree: () => void;
};

const ICON_CLASS = "shrink-0 text-text-muted";
const SECOND_LINE_CLASS = "truncate text-act-xxs text-text-faint";

/**
 * 09 T17：新建页的运行位置菜单。只有「本机」「新建工作树」两项；远程会话只从新建会话页的 Agent 选择器建
 * （选一台服务器上的 Agent，运行目标就是这台服务器，界面规范第 23 节）。
 */
export function RunLocationMenu({
  open, onOpenChange, children, target, runLocation, newWorktree, branch, onSelectLocal, onSelectWorktree,
}: RunLocationMenuProps) {
  const isLocal = target.kind === "local";
  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <MenuTrigger asChild>{children}</MenuTrigger>
      <MenuContent className="w-[240px]">
        <MenuItem role="menuitemradio" aria-checked={isLocal && runLocation === "this_mac"} onSelect={onSelectLocal}>
          <Laptop className={ICON_CLASS} size={15} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">本机</span>
          {isLocal && runLocation === "this_mac" ? <Check className="shrink-0" size={14} aria-hidden="true" /> : null}
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          role="menuitemradio"
          aria-checked={isLocal && runLocation === "worktree"}
          disabled={!newWorktree.enabled}
          className="py-1"
          onSelect={onSelectWorktree}
        >
          <GitFork className={ICON_CLASS} size={15} aria-hidden="true" />
          <span className="flex min-w-0 flex-1 flex-col leading-tight">
            <span className="truncate">新建工作树</span>
            <span className={SECOND_LINE_CLASS}>{newWorktree.enabled ? (branch ? `从 ${branch} 创建隔离分支` : "创建隔离分支") : newWorktree.reason}</span>
          </span>
          {isLocal && runLocation === "worktree" ? <Check className="shrink-0" size={14} aria-hidden="true" /> : null}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
