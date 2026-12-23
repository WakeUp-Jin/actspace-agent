import type { ComputerUseMode, ComputerUseState } from "@actspace/shared";
import { useState, type RefObject } from "react";
import { computerUseReasons } from "../computer-use-reasons";
import { SegmentedControl } from "../settings/SettingsPrimitives";
import { Button } from "../ui/Button";
import { cn } from "../ui/cn";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import type { useComputerUse } from "./use-computer-use";

type Props = {
  control: ReturnType<typeof useComputerUse>;
  open: boolean;
  close: () => void;
  prepare: () => Promise<string>;
  returnFocus: RefObject<HTMLTextAreaElement | null>;
  streaming: boolean;
};

// The choice belongs to this confirmation only. Cancel, Stop and a new grant all reset it.
function GrantDialog({ control, close, prepare, returnFocus }: Props) {
  const [mode, setMode] = useState<ComputerUseMode>("background");
  return (
    <ConfirmDialog
      title="允许本会话操控所选窗口？"
      description="Agent 可截取所选窗口的画面并操作鼠标和键盘。截图随会话保存在本机，可回看。用于推理的截图会发给当前模型服务。可在输入框上方停止，或按 ⌃⌥Esc 紧急停止。"
      confirmLabel="选择并授权"
      pendingLabel="准备会话…"
      returnFocus={returnFocus}
      onCancel={close}
      onConfirm={async () => {
        try {
          const sessionId = await prepare();
          close();
          void control.command("select", sessionId, mode);
        } catch {
          return "无法准备会话，请检查工作区和模型后重试。";
        }
      }}
    >
      <SegmentedControl<ComputerUseMode>
        ariaLabel="操控方式"
        value={mode}
        options={[{ value: "background", label: "后台操控" }, { value: "foreground", label: "前台操控" }]}
        onChange={setMode}
      />
      <p role="status" className="mt-2 text-act-sm leading-normal text-text-main">
        {mode === "background"
          ? "请让所选应用留在后台，你可以继续使用其他应用。部分应用会忽略后台输入。无法单独操作所选窗口时，Agent 会暂停。"
          : "需要将所选窗口保持在最前。Agent 操作时会占用鼠标和键盘。"}
      </p>
    </ConfirmDialog>
  );
}

function stateDetail(state: ComputerUseState | undefined, streaming: boolean, resumed: boolean) {
  if (state?.status === "waiting") {
    if (state.mode === "foreground") {
      return streaming || resumed ? "请在 15 秒内切回目标窗口，等待重新观察。" : "发送消息后，请在 15 秒内切回目标窗口。";
    }
    return streaming ? null : "发送消息后，Agent 才能观察所选窗口。";
  }
  if (state?.status === "paused" && state.mode === "foreground") {
    if (state.reason === "focus_lost") return "请将目标窗口置前，尽量最小化同一应用的其他窗口。恢复后，Agent 需先单击目标输入框再输入。";
    if (state.reason === "occluded") return "请移开遮挡，将目标窗口置前。";
  }
  const reason = state && "reason" in state ? state.reason : undefined;
  if (state?.status !== "paused" && reason === "background_unavailable") return "无法安全地只操作所选窗口，请检查弹窗和其他窗口后重新选择。";
  if (state?.status !== "paused" && reason === "target_in_use") return "所选应用需留在后台，请切换到其他应用后重新选择窗口。";
  if (reason && reason !== "cancelled") return computerUseReasons[reason];
  if (state?.status === "busy") return computerUseReasons.busy;
  return state?.status === "unavailable" ? "操控电脑不可用，请检查插件和系统权限。" : null;
}

export default function ComputerUseControls(props: Props) {
  const { control, open, streaming } = props;
  const { command, view, monitoring } = control;
  if (open && !monitoring) return <GrantDialog {...props} />;
  const { state, pending, uncertain, resumed } = view ?? {};
  const paused = state?.status === "paused";
  const target = state && "title" in state ? state : undefined;
  const detail = uncertain ? "无法确认操控状态。请重试停止，或按 ⌃⌥Esc 紧急停止。"
    : pending === "stop" ? null : stateDetail(state, streaming, !!resumed);
  if (!monitoring && !detail) return null;
  const status = uncertain ? "状态未知" : pending === "stop" ? "正在停止" : paused ? "已暂停"
    : state?.status === "selecting" ? "正在选窗"
    : state?.status === "waiting" ? (state.mode === "foreground" ? "等待切回" : "等待观察") : "操控中";
  return (
    <section aria-label="操控电脑" className="grid min-w-0 gap-1 rounded-act-lg border border-line bg-surface px-3 py-2 text-act-sm">
      {monitoring ? (
        <div className="flex min-w-0 items-center gap-2">
          <span role="status" className="flex shrink-0 items-center gap-1 whitespace-nowrap font-medium">
            {target && !uncertain ? <span className="text-text-main">{target.mode === "background" ? "后台" : "前台"}</span> : null}
            <span className={uncertain || paused ? "text-on-warning" : state?.status === "active" && !pending ? "text-operational" : "text-text-main"}>{status}</span>
          </span>
          <bdi className="min-w-0 flex-1 truncate text-text-muted" title={target?.title}>{target?.title || (target ? "—" : null)}</bdi>
          {target && !uncertain ? (
            <Button size="xs" variant="ghost" disabled={!!pending} onClick={() => void command(paused ? "resume" : "pause")}>
              {paused ? "恢复" : "暂停"}
            </Button>
          ) : null}
          <Button size="xs" variant="danger" aria-label="停止操控电脑" aria-keyshortcuts="Control+Alt+Escape" disabled={pending === "stop"} onClick={() => void command("stop")}>
            停止 <kbd className="font-mono text-act-xxs">⌃⌥Esc</kbd>
          </Button>
        </div>
      ) : null}
      {detail ? (
        <div className="flex min-w-0 items-center gap-2">
          <span role={monitoring && !uncertain ? "status" : "alert"} className={cn("min-w-0 flex-1 text-act-xs leading-5", monitoring && !uncertain ? "text-text-muted" : "text-on-warning")}>{detail}</span>
          {!monitoring ? <Button size="xs" variant="ghost" onClick={control.dismiss}>关闭</Button> : null}
        </div>
      ) : null}
    </section>
  );
}
