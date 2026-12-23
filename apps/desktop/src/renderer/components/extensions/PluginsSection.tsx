/**
 * 扩展页「插件」分区：当前形态里组合进来的全部插件，分「全局插件」「会话插件」两组。
 *
 * 每组里能关的插件放在最上面（开关），其余收进「内置插件 N 个，不能关闭」折叠行；有搜索词时自动展开。
 * 开关写 `tools.plugins[id]`，重启后生效：`enabled`（设置值）与 `loaded`（本次启动已加载）不同时显示提示。
 * 操控电脑开关打开即可检查系统权限。操控电脑、操控浏览器、英语学习开启并已加载时，行下展开光标、连接和学习设置；否则这些细节都不挂载，
 * 也就不会请求浏览器状态和英语学习状态。内置的命令行插件行下挂「脚本运行时」面板（随包 Python 与数据扩展下载）。
 */
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { PluginBuiltinMark, PluginListItem, SettingsV4Tools } from "@actspace/shared";
import { BrowserConnectPanel } from "./BrowserConnectPanel";
import { ComputerUsePermissions } from "./ComputerUsePermissions";
import { EnglishLearningCapability } from "./EnglishLearningCapability";
import { PythonRuntimePanel } from "./PythonRuntimePanel";
import { useBrowserBridgeStatus } from "../settings/browser-bridge-settings-shared";
import { SectionShell } from "../settings/SettingsPrimitives";
import { Button } from "../ui/Button";
import { ErrorBoundary, RenderFailure } from "../ui/ErrorBoundary";
import { Switch } from "../ui/Switch";
import { pluginsApi } from "../../api/plugins";
import { eventsApi } from "../../api/events";
import { settingsApi } from "../../api/settings";
import { PluginBundlesGroup, usePluginBundles } from "./PluginBundlesGroup";
import { RestartAppButton } from "./RestartAppButton";
import { cn } from "../ui/cn";

const GROUPS = [
  { scope: "global", title: "全局插件", description: "ActSpace 启动时加载，所有会话共用。" },
  { scope: "session", title: "会话插件", description: "每个会话里加载一份，决定 Agent 能做什么。" },
] as const;

const CURSOR_LABEL = "显示操作光标";
function hasCursorSetting(item: PluginListItem) {
  return item.id === "computer-use" && item.enabled && item.loaded && navigator.platform.startsWith("Mac");
}

function CursorSetting({ checked, pending, saveFailed, onChange, retry }: {
  checked: boolean | null;
  pending: boolean;
  saveFailed: boolean;
  onChange: (next: boolean) => void;
  retry: () => void;
}) {
  if (checked === null) return (
    <div role="alert" className="flex items-center gap-2 px-3.5 pb-3 text-act-xs text-on-danger">
      读取操作光标设置失败。
      <Button size="xs" onClick={retry}>重试</Button>
    </div>
  );
  return (
    <div className="flex items-center gap-3.5 px-3.5 pb-3">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <span className="text-act-sm text-text-main">{CURSOR_LABEL}</span>
        <span className="rounded-act-pill bg-surface-subtle px-2 py-0.5 text-act-xxs text-text-muted">下次选窗生效</span>
        {saveFailed ? <span role="alert" className="text-act-xs text-on-danger">保存失败，请重试。</span> : null}
      </div>
      <Switch checked={checked} disabled={pending} onChange={onChange} ariaLabel={CURSOR_LABEL} />
    </div>
  );
}

function BrowserPluginDetail() {
  const { status, refreshStatus } = useBrowserBridgeStatus();
  return <BrowserConnectPanel status={status} refresh={refreshStatus} />;
}

function PluginRow({ item, mark, pending, onToggle, onConfigureSpeech, children }: {
  item: PluginListItem;
  /** 自写插件包对这个内置插件做了什么：替换了它，或把它停用了。 */
  mark?: PluginBuiltinMark;
  pending: boolean;
  onToggle: (item: PluginListItem, next: boolean) => void;
  onConfigureSpeech?: () => void;
  children?: ReactNode;
}) {
  const computerUse = item.id === "computer-use";
  const unsupported = computerUse && !navigator.platform.startsWith("Mac");
  const restartHint = !unsupported && item.canDisable && item.enabled !== item.loaded ? (item.enabled ? "重启后开启" : "重启后关闭") : null;
  const showDetail = (item.canDisable && item.loaded && item.enabled && (item.id === "browser-tools" || item.id === "english-learning")) || item.id === "shell-tools";
  return (
    <div>
      <div className="flex items-center gap-3.5 px-3.5 py-[11px]">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-act-sm font-medium text-text-main">
            <span>{item.title}</span>
            <span className="rounded-full bg-surface-subtle px-2 py-px font-mono text-act-xxs font-normal text-text-muted">{item.directory}/</span>
          </div>
          <p className="mt-px text-act-xs text-text-faint">{item.description}</p>
          {unsupported ? <p className="mt-px text-act-xs text-on-warning">仅支持 macOS 15.2 及以上版本。</p>
            : item.unavailableReason ? <p className="mt-px text-act-xs text-on-warning">不可用：{item.unavailableReason}</p> : null}
          {mark?.replacedBy ? <p className="mt-px text-act-xs text-text-faint">已被 {mark.replacedBy} 替换</p> : null}
          {mark?.disabledBy ? <p className="mt-px text-act-xs text-text-faint">已被 {mark.disabledBy} 停用</p> : null}
          {computerUse && restartHint ? (
            <div className="mt-1 flex flex-wrap items-center gap-2 text-act-xs text-on-warning">
              <span>{restartHint}</span>
              <RestartAppButton />
            </div>
          ) : null}
        </div>
        {item.canDisable ? (
          <>
            {restartHint && !computerUse ? <span className="whitespace-nowrap rounded-full bg-warning-soft px-2 py-px text-act-xxs text-on-warning">{restartHint}</span> : null}
            <Switch checked={item.enabled} disabled={pending || (unsupported && !item.enabled)} onChange={(next) => onToggle(item, next)} ariaLabel={item.title} />
          </>
        ) : <span className="whitespace-nowrap text-act-xxs text-text-faint">内置</span>}
      </div>
      {children}
      {computerUse && !unsupported && item.enabled ? (
        <ErrorBoundary area="computer-use-permissions"
          fallback={({ error, retry }) => <RenderFailure error={error} message="系统权限显示出错了" className="mx-3.5 mb-3" onRetry={retry} />}>
          <ComputerUsePermissions />
        </ErrorBoundary>
      ) : null}
      {showDetail ? (
        <div className="mx-3.5 mb-3">
          {item.id === "browser-tools" ? <BrowserPluginDetail />
            : item.id === "english-learning" ? <EnglishLearningCapability onConfigure={onConfigureSpeech} />
            : item.id === "shell-tools" ? <PythonRuntimePanel /> : null}
        </div>
      ) : null}
    </div>
  );
}

export function PluginsSection({ query = "", onConfigureSpeech }: { query?: string; onConfigureSpeech?: () => void }) {
  const [items, setItems] = useState<PluginListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<"plugin" | "cursor" | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [cursor, setCursor] = useState<boolean | null>(null);
  const loadId = useRef(0);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const bundles = usePluginBundles();

  const load = useCallback(async () => {
    const id = ++loadId.current;
    try {
      const list = await pluginsApi.list();
      const visible = list.some(hasCursorSetting)
        ? await settingsApi.getV4().then(snapshot => snapshot.settings.tools.computerUseVisualCursor ?? true).catch(() => null)
        : null;
      if (id !== loadId.current) return;
      setItems(list);
      setCursor(visible);
      setError(null);
    } catch {
      if (id === loadId.current) setError("读取插件列表失败，请重试。");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (pendingId) return;
    return eventsApi.settingsChanged(({ changedNamespaces }) => {
      if (changedNamespaces.includes("tools")) void load();
    });
  }, [load, pendingId]);

  const saveTools = async (item: PluginListItem, patch: Partial<SettingsV4Tools>) => {
    setPendingId(item.id);
    setSaveError(null);
    try {
      let snapshot = await settingsApi.getV4();
      let result = await settingsApi.updateV4({ expectedRevision: snapshot.revision, namespace: "tools", patch });
      if ("latest" in result) {
        snapshot = result.latest;
        result = await settingsApi.updateV4({ expectedRevision: snapshot.revision, namespace: "tools", patch });
      }
      if ("latest" in result) throw new Error(result.message);
      await load();
    } catch {
      setSaveError("computerUseVisualCursor" in patch ? "cursor" : "plugin");
    } finally {
      setPendingId(null);
    }
  };
  const toggle = (item: PluginListItem, next: boolean) => saveTools(item, { plugins: { [item.id]: next } });

  const marks = new Map((bundles.state?.builtinMarks ?? []).map((mark) => [mark.id, mark]));
  const titleOf = (id: string) => items?.find((item) => item.id === id)?.title ?? id;

  const needle = query.trim().toLowerCase();
  // Keep the bundled Python controls discoverable even when Bash is absent on this host.
  const windows = /^Win/i.test(navigator.platform);
  const visible = (items ?? []).map(item => windows && item.id === "shell-tools"
    ? { ...item, description: "管理内置 Python 运行时和数据扩展。Windows 命令由 PowerShell 执行。" }
    : item).filter((item) => !needle || `${item.title} ${item.description} ${item.directory} ${item.id}`.toLowerCase().includes(needle)
      || (hasCursorSetting(item) && CURSOR_LABEL.includes(needle))
      || (item.id === "computer-use" && "macos 系统权限 辅助功能 屏幕录制 授权".includes(needle)));

  return (
    <SectionShell>
      <p className="text-act-xs text-text-faint">插件 · {visible.length}</p>
      {saveError === "plugin" ? <p role="alert" className="text-act-xs text-on-danger">保存失败，请重试。开关状态未更改。</p> : null}
      {error ? (
        <div role="alert" className="flex items-center gap-3 py-8 text-act-sm text-text-faint">
          {error}
          <Button size="xs" onClick={() => void load()}>重试</Button>
        </div>
      ) : items === null ? (
        <p role="status" className="py-8 text-act-sm text-text-faint">加载插件中…</p>
      ) : visible.length === 0 && !(bundles.state?.bundles ?? []).some((bundle) => bundle.name.toLowerCase().includes(needle)) ? (
        <p className="py-10 text-center text-act-sm text-text-faint">没有找到匹配的插件。</p>
      ) : (
        <div className="flex flex-col gap-[26px]">
          <PluginBundlesGroup resource={bundles} query={query} titleOf={titleOf} />
          {GROUPS.map((group) => {
            const list = visible.filter((item) => item.scope === group.scope);
            if (list.length === 0) return null;
            const optional = list.filter((item) => item.canDisable);
            const builtin = list.filter((item) => !item.canDisable);
            const expanded = needle !== "" || open[group.scope] === true;
            const renderRow = (item: PluginListItem) => (
              <PluginRow key={item.id} item={item} mark={marks.get(item.id)} pending={pendingId === item.id} onToggle={(row, next) => void toggle(row, next)} onConfigureSpeech={onConfigureSpeech}>
                {hasCursorSetting(item) ? (
                  <CursorSetting checked={cursor} pending={pendingId === item.id} retry={load} saveFailed={saveError === "cursor"}
                    onChange={next => void saveTools(item, { computerUseVisualCursor: next })} />
                ) : null}
              </PluginRow>
            );
            return (
              <section key={group.scope} aria-label={group.title} className="flex flex-col gap-2">
                <div className="flex items-baseline gap-2.5 px-1">
                  <h2 className="text-act-md font-semibold text-text-main">{group.title}</h2>
                  <span className="text-act-xs text-text-faint">{list.length}</span>
                </div>
                <p className="mx-1 -mt-1 text-act-xs text-text-faint">{group.description}</p>
                <div className="divide-y divide-line overflow-hidden rounded-act-lg border border-line bg-surface">
                  {optional.map(renderRow)}
                  {builtin.length > 0 ? (
                    // 整行铺满的折叠行，Button 是固定高度的居中文字按钮，不适用；基线里登记 1 个原生 button。
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() => setOpen((current) => ({ ...current, [group.scope]: !expanded }))}
                      className="flex w-full items-center gap-2 px-3.5 py-[11px] text-left text-act-sm text-text-muted transition-colors hover:bg-hover-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
                    >
                      <ChevronRight size={14} aria-hidden="true" className={cn("shrink-0 transition-transform", expanded && "rotate-90")} />
                      内置插件 {builtin.length} 个，不能关闭
                    </button>
                  ) : null}
                  {expanded ? builtin.map(renderRow) : null}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </SectionShell>
  );
}
