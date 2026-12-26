import { RotateCcw } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  DEFAULT_QUICK_OPEN_ACCELERATOR,
  SESSION_TITLE_PLACEHOLDER,
  type AppSettings,
  type QuickOpenShortcutSettings,
  type QuickOpenShortcutStatus,
  type QuickOpenShortcutUpdateInput,
  type WorkspaceEntry,
} from "@actspace/shared";
import { SettingGroup, SettingRow, SettingsSelect } from "./SettingsPrimitives";
import { IconButton } from "../ui/IconButton";
import { Switch } from "../ui/Switch";
import { quickOpenApi } from "../../api/quick-open";
import { sessionsApi } from "../../api/sessions";
import { formatAccelerator, usesWindowsKey } from "../../shortcuts";
import { SessionSearch } from "../sidebar/SessionSearch";
import { workspacesApi } from "../../api/workspaces";

const FALLBACK_QUICK_OPEN_SETTINGS: QuickOpenShortcutSettings = {
  enabled: true,
  accelerator: DEFAULT_QUICK_OPEN_ACCELERATOR,
  target: { kind: "automatic" },
};

export function getQuickOpenSettings(settings: AppSettings): QuickOpenShortcutSettings {
  return settings.shortcuts?.quickOpen ?? FALLBACK_QUICK_OPEN_SETTINGS;
}

export function acceleratorFromKeyboardEvent(event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): string | null {
  if (["Meta", "Control", "Alt", "Shift"].includes(event.key)) return null;
  const modifiers: string[] = [];
  // Windows 的 Meta 是 Win 键，Electron 用 Super 表示它。Win 和 Ctrl 可同时按下。
  const win = event.metaKey && usesWindowsKey();
  if (win) modifiers.push("Super");
  if (event.ctrlKey || (event.metaKey && !win)) modifiers.push("CommandOrControl");
  if (event.altKey) modifiers.push("Alt");
  if (event.shiftKey) modifiers.push("Shift");
  if (modifiers.length === 0) return null;
  const key = ({
    " ": "Space",
    ArrowUp: "Up",
    ArrowDown: "Down",
    ArrowLeft: "Left",
    ArrowRight: "Right",
  } as Record<string, string>)[event.key] ?? (event.key.length === 1 ? event.key.toUpperCase() : event.key);
  return [...modifiers, key].join("+");
}

export function ShortcutSettings({
  settings,
  onSettingsChange,
}: {
  settings: AppSettings;
  onSettingsChange: (settings: AppSettings) => void;
}) {
  const quickOpen = getQuickOpenSettings(settings);
  const [status, setStatus] = useState<QuickOpenShortcutStatus | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceEntry[]>([]);
  const [choosingSession, setChoosingSession] = useState(false);
  const sessionId = quickOpen.target.kind === "session" ? quickOpen.target.sessionId : null;
  const [chosen, setChosen] = useState<{ id: string; title: string } | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [saving, setSaving] = useState(false);
  const recorderRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (isRecording) recorderRef.current?.focus();
  }, [isRecording]);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      quickOpenApi.getShortcutStatus(),
      workspacesApi.list(),
    ]).then(([nextStatus, registry]) => {
      if (cancelled) return;
      // 工作区列表可能比录制结果更晚返回，初始状态不能覆盖已完成的注册结果。
      setStatus((current) => current ?? nextStatus);
      setWorkspaces(registry?.items.filter((workspace) => !workspace.hidden) ?? []);
    }).catch((error: unknown) => {
      if (!cancelled) console.error("Failed to load shortcut settings context", error);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // 只取当前目标的预览，不为显示名称翻页或读取所有会话。
  useEffect(() => {
    if (!sessionId) { setChosen(null); return; }
    if (chosen?.id === sessionId) return;
    let active = true;
    void sessionsApi.getPreview({ sessionId }).catch(() => null).then(preview => {
      if (!active) return;
      const title = preview ? preview.title?.trim() || SESSION_TITLE_PLACEHOLDER : "无法读取会话，请重新选择";
      setChosen({ id: sessionId, title });
    });
    return () => { active = false; };
  }, [sessionId, chosen?.id]);

  const update = async (input: QuickOpenShortcutUpdateInput) => {
    if (saving) return false;
    setSaving(true);
    try {
      const result = await quickOpenApi.updateShortcut(input);
      setStatus(result.ok === true ? result.status : { ...result.status, error: result.error });
      onSettingsChange(result.settings);
      return result.ok;
    } catch (error) {
      console.error("Failed to update quick open shortcut", error);
      setStatus({ registered: false, accelerator: quickOpen.accelerator, error: "快捷键设置保存失败。" });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const projectOptions = useMemo(
    () => workspaces.map((workspace) => ({
      value: workspace.id,
      label: workspace.label,
    })),
    [workspaces],
  );
  const targetKind = quickOpen.target.kind;
  const selectedWorkspaceId = quickOpen.target.kind === "workspace" ? quickOpen.target.workspaceId : "";
  const targetOptions = [
    { value: "automatic", label: "自动选择第一个项目" },
    { value: "workspace", label: "指定工作区" },
    { value: "session", label: "指定会话" },
  ];

  const keys = acceleratorKeys(formatAccelerator(quickOpen.accelerator));
  const dependentDisabled = !quickOpen.enabled;

  return (
      <SettingGroup title="快捷键" headingLevel={3}>
        <SettingRow
          title="快速唤起"
          control={<Switch checked={quickOpen.enabled} disabled={saving} ariaLabel="启用快速唤起" onChange={(enabled) => void update({ enabled })} />}
        />
        <SettingRow
          disabled={dependentDisabled}
          title="快捷键"
          description={status?.error ? <span className="text-on-danger">{status.error}</span> : undefined}
          control={
            <>
              <button
                ref={recorderRef}
                type="button"
                disabled={dependentDisabled || saving}
                aria-label="录制快速唤起快捷键"
                onClick={() => setIsRecording(true)}
                onBlur={() => setIsRecording(false)}
                onKeyDown={(event) => {
                  if (!isRecording) return;
                  event.preventDefault();
                  event.stopPropagation();
                  if (event.key === "Escape") {
                    setIsRecording(false);
                    return;
                  }
                  const accelerator = acceleratorFromKeyboardEvent(event.nativeEvent);
                  if (!accelerator) return;
                  setIsRecording(false);
                  void update({ accelerator });
                }}
                className="inline-flex h-[30px] items-center gap-1 rounded-act-sm px-1 outline-none transition-colors hover:bg-hover-overlay focus-visible:ring-[3px] focus-visible:ring-focus-ring/15 disabled:cursor-not-allowed"
              >
                {isRecording ? (
                  <span className="px-1.5 text-act-xs text-text-muted">请按下组合键…</span>
                ) : (
                  keys.map((key, index) => (
                    <span key={`${key}-${index}`} className="inline-flex items-center gap-1">
                      {key.separator ? <span className="text-act-xxs text-text-subtle">+</span> : null}
                      <Kbd>{key.label}</Kbd>
                    </span>
                  ))
                )}
              </button>
              <IconButton
                label="恢复默认快捷键"
                disabled={dependentDisabled || saving || quickOpen.accelerator === DEFAULT_QUICK_OPEN_ACCELERATOR}
                onClick={() => void update({ accelerator: DEFAULT_QUICK_OPEN_ACCELERATOR })}
              >
                <RotateCcw size={13} aria-hidden="true" />
              </IconButton>
            </>
          }
        />
        <SettingRow
          disabled={dependentDisabled}
          title="打开目标"
          control={
            <SettingsSelect
              quiet
              value={choosingSession ? "session" : targetKind}
              options={targetOptions}
              disabled={dependentDisabled || saving}
              ariaLabel="快速唤起打开目标"
              onChange={(kind) => {
                if (kind !== "session") setChoosingSession(false);
                if (kind === "workspace" && projectOptions[0]) void update({ target: { kind, workspaceId: projectOptions[0].value } });
                else if (kind === "session") setChoosingSession(true);
                else void update({ target: { kind: "automatic" } });
              }}
            />
          }
        />
        {targetKind === "workspace" && !choosingSession ? (
          <SettingRow
            disabled={dependentDisabled}
            title="默认工作区"
            control={
              <SettingsSelect
                quiet
                value={selectedWorkspaceId}
                options={projectOptions.some((option) => option.value === selectedWorkspaceId)
                  ? projectOptions
                  : [{ value: selectedWorkspaceId, label: "已移除的工作区（将自动降级）" }, ...projectOptions]}
                disabled={dependentDisabled || saving || projectOptions.length === 0}
                ariaLabel="快速唤起默认工作区"
                onChange={(workspaceId) => void update({ target: { kind: "workspace", workspaceId } })}
              />
            }
          />
        ) : null}
        {targetKind === "session" || choosingSession ? (
          <SettingRow
            disabled={dependentDisabled}
            title="默认会话"
            description={chosen?.id === sessionId ? chosen.title : undefined}
            control={<SessionSearch buttonLabel="选择快速唤起会话" disabled={dependentDisabled || saving} onSelect={(sessionId, title) => {
              void update({ target: { kind: "session", sessionId } }).then(saved => {
                if (saved) {
                  if (title) setChosen({ id: sessionId, title });
                  setChoosingSession(false);
                }
              });
            }} />}
          />
        ) : null}
      </SettingGroup>
  );
}

/** 把格式化后的快捷键拆成键帽。macOS 的修饰符是单字符（⌘⇧），其他平台用 "+" 连接。 */
function acceleratorKeys(formatted: string): Array<{ label: string; separator: boolean }> {
  if (formatted.includes("+")) {
    return formatted.split("+").map((label, index) => ({ label, separator: index > 0 }));
  }
  const modifiers = formatted.match(/^[⌘⌃⌥⇧]*/)?.[0] ?? "";
  const rest = formatted.slice(modifiers.length);
  return [...modifiers.split(""), ...(rest ? [rest] : [])].map((label) => ({ label, separator: false }));
}

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-grid h-6 min-w-6 place-items-center rounded-act-sm border border-b-2 border-line bg-surface px-1.5 font-sans text-act-xs font-medium text-text-main">
      {children}
    </kbd>
  );
}
