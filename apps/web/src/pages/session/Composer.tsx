import type { PermissionMode } from "@actspace/shared/runtime-v2";
import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useWide } from "../../app/use-wide";
import { useHost } from "../../connection/use-hosts";
import { primaryAction, type QueuedMessage } from "../../sessions/composer-state";
import type { useComposer } from "../../sessions/use-composer";
import type { SessionObservation } from "../../sessions/use-session-observation";
import { MenuLabel, MenuOption, PopMenu } from "../../ui/PopMenu";
import { PillButton } from "../../ui/PillButton";
import { Pressable } from "../../ui/Pressable";
import { ComposerBox } from "./ComposerBox";
import { FULL_ACCESS_CONFIRM, PERMISSION_DETAIL, PERMISSION_MODES, permissionModeLabel } from "./permission-modes";
import { QueueTray } from "./QueueTray";

type Props = {
  readonly hostId: string;
  readonly observation: SessionObservation;
  readonly composer: ReturnType<typeof useComposer>;
  readonly awaitingApproval: boolean;
  readonly queued: readonly QueuedMessage[];
  /** 拒绝审批后：改占位提示、保持聚焦样式；focusSignal 每次拒绝加一，用来聚焦输入框。 */
  readonly denied: boolean;
  readonly focusSignal: number;
};

/** 占位提示（前端规范 §6.3），按优先级：断开 > 刚拒绝 > 等审批 > 运行中 > 空闲。 */
export function composerPlaceholder(input: { readonly connected: boolean; readonly denied: boolean; readonly awaitingApproval: boolean; readonly running: boolean }): string {
  if (!input.connected) return "已断开，正在重连…";
  if (input.denied) return "告诉 Agent 应该怎么做…";
  if (input.awaitingApproval) return "等待审批…";
  return input.running ? "继续补充，或等它做完…" : "继续追问…";
}

/** 输入坞：排队托盘 + 输入框 + 模型 / 权限小菜单。 */
export function Composer({ hostId, observation, composer, awaitingApproval, queued, denied, focusSignal }: Props) {
  const wide = useWide();
  const host = useHost(hostId);
  const models = host?.description?.models ?? [];
  const defaultModel = host?.description?.defaultModel ?? null;
  const area = useRef<HTMLTextAreaElement>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmFull, setConfirmFull] = useState(false);
  const { draft, setDraft, connected, maintenance } = composer;
  const action = primaryAction({ hasText: draft.trim().length > 0, running: observation.running, awaitingApproval, connected, maintenance });
  // 停止后若队列为空，新消息会自动恢复执行。仍有待发任务时只入队。
  const willQueue = observation.running || (observation.tasks?.paused === true && observation.tasks.queue.length > 0);
  const permission: PermissionMode = composer.permissionMode ?? "default";
  const nameOf = (id: string | null) => (id ? models.find(model => model.id === id)?.name ?? id : null);
  const chipLabel = [composer.model ? nameOf(composer.model) : "服务器默认", permission === "default" ? null : permissionModeLabel(permission)].filter(Boolean).join(" · ");

  useEffect(() => { if (focusSignal > 0) area.current?.focus(); }, [focusSignal]);
  const closeMenu = () => { setMenuOpen(false); setConfirmFull(false); };

  const submit = () => { if (action === "send") void composer.send(); else if (action === "stop") void composer.stop(); };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    if (wide && !event.shiftKey) { event.preventDefault(); if (action === "send") void composer.send(); }
  };
  const pickModel = (id: string | null) => { closeMenu(); void composer.setModel(id); };
  const pickPermission = (mode: PermissionMode) => {
    if (mode === permission) return;
    if (mode === "full-access") { setConfirmFull(true); return; }
    closeMenu(); void composer.setPermissionMode(mode);
  };

  return (
    <div className="composer-wrap">
      {maintenance ? <p role="status" className="m-0 px-3 pb-1.5 text-act-sm text-on-warning">服务器维护中，暂时不能发送</p> : null}
      <QueueTray
        items={queued}
        paused={observation.tasks?.paused === true}
        connected={connected}
        resumeDisabled={maintenance || composer.resuming}
        onResume={() => void composer.resume()}
        onCancel={taskId => void composer.cancelQueued(taskId)}
      />
      <ComposerBox
        value={draft}
        onChange={value => { setDraft(value); if (composer.error) composer.clearError(); }}
        onKeyDown={onKeyDown}
        placeholder={composerPlaceholder({ connected, denied, awaitingApproval, running: observation.running })}
        ariaLabel="消息"
        textareaRef={area}
        disabled={!connected}
        enterKeyHint={wide ? "send" : "enter"}
        footer={
          <Pressable ref={menuTrigger} className="composer-chip hit inline-flex w-auto" aria-label="模型和权限" aria-expanded={menuOpen} disabled={!connected} onClick={() => (menuOpen ? closeMenu() : setMenuOpen(true))}>
            <SlidersHorizontal size={14} aria-hidden />
            <span className="truncate">{chipLabel}</span>
            <ChevronDown size={12} aria-hidden className="flex-none" />
          </Pressable>
        }
        action={action}
        sendLabel={action === "send" && willQueue ? "加入队列" : "发送"}
        onSubmit={submit}
        attention={denied}
      />
      <PopMenu open={menuOpen} onClose={closeMenu} trigger={menuTrigger} label="模型和权限">
        {confirmFull ? (
          <div className="p-3">
            <b className="block text-act-base font-semibold">{FULL_ACCESS_CONFIRM.title}</b>
            <p className="m-0 mt-1 text-act-sm leading-relaxed text-text-muted">{FULL_ACCESS_CONFIRM.description}</p>
            <div className="mt-3 flex justify-end gap-2">
              <PillButton tone="outline" size="lg" onClick={() => setConfirmFull(false)}>取消</PillButton>
              <PillButton tone="ink" size="lg" onClick={() => { closeMenu(); void composer.setPermissionMode("full-access"); }}>开启</PillButton>
            </div>
          </div>
        ) : (
          <div role="radiogroup" aria-label="模型和权限">
            <MenuLabel>模型</MenuLabel>
            <MenuOption selected={composer.model === null} title={`跟随服务器${nameOf(defaultModel) ? `（${nameOf(defaultModel)}）` : ""}`} onSelect={() => pickModel(null)} />
            {models.map(model => <MenuOption key={model.id} selected={composer.model === model.id} title={model.name} onSelect={() => pickModel(model.id)} />)}
            <MenuLabel>权限模式</MenuLabel>
            {PERMISSION_MODES.map(mode => <MenuOption key={mode} selected={permission === mode} title={permissionModeLabel(mode)} detail={PERMISSION_DETAIL[mode]} onSelect={() => pickPermission(mode)} />)}
          </div>
        )}
      </PopMenu>
      {composer.error ? <p role="alert" className="m-0 px-3 pt-1.5 text-act-sm text-danger">{composer.error}</p> : null}
    </div>
  );
}
