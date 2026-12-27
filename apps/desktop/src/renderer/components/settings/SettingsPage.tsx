import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AppSettings,
  SecretProviderId,
  UsageActivitySnapshot,
  WorkspaceEntry,
} from "@actspace/shared";
import { SettingsNav, type SettingsNavigateOptions, type SettingsSectionId } from "./SettingsNav";
import { HostConnectionsSettings } from "./HostConnectionsSettings";
import { ModelsPage } from "./models/ModelsPage";
import { SearchSettings } from "./SearchSettings";
import { ShortcutSettings } from "./ShortcutSettings";
import { ProviderKeyModal } from "./dialogs/ProviderKeyModal";
import { PageShell, SettingsSaveNoticeProvider } from "./SettingsPrimitives";
import { useSettings } from "./use-settings";
import type { SectionProps } from "./sections/shared";
import { AgentInstructionsSection } from "./sections/AgentInstructionsSection";
import { AppearanceSection } from "./sections/AppearanceSection";
import { ArchivedChatsSection } from "./sections/ArchivedChatsSection";
import { ArchivedSpacesSection } from "./sections/ArchivedSpacesSection";
import { GeneralSection } from "./sections/GeneralSection";
import { LocalUpdateSection } from "./sections/LocalUpdateSection";
import { ResourceUsageSection } from "./resources/ResourceUsageSection";
import { ConversationDisplaySection } from "./sections/ConversationDisplaySection";
import { SessionDefaultsSection } from "./sections/SessionDefaultsSection";
import { TaskModelDefaultsSection } from "./sections/TaskModelDefaultsSection";
import { ToolsSection } from "./sections/ToolsSection";
import { ChannelsPage } from "./channels/ChannelsPage";
import { EvolutionSettings } from "./evolution/EvolutionSettings";
import type { ChannelEntry } from "../space/nav/space-nav-context";
import { ErrorBoundary, RenderFailure } from "../ui/ErrorBoundary";
import { UsageStatisticsPage } from "../UsageStatisticsPage";
import type { UsageQuery } from "../usage/usage-query";
import { HarnessStatsPage } from "../harness-stats/HarnessStatsPage";

// 设置页入口：左侧导航 + 右侧按 section 渲染。数据加载与保存在 use-settings，各 section 在 sections/ 下。
// 测试从这里 import TaskModelDefaultsSection 单独渲染，保留再导出。
export { TaskModelDefaultsSection };

export function SettingsPage({
  onBack,
  initialSection = "general",
  focusSpeech = false,
  onSpeechFocused,
  onSectionChange,
  channelEntry,
  onChannelEntryHandled,
  hostEntry,
  onHostEntryHandled,
  onSettingsChange,
  onArchivedSessionsChange,
  usageActivitySnapshot,
  usageProgress,
  onUsageCancel,
  usageLoading,
  usageError,
  onUsageQuery,
  workspaces,
  onCreateHostSession,
}: {
  onBack: () => void;
  initialSection?: SettingsSectionId;
  focusSpeech?: boolean;
  onSpeechFocused?: () => void;
  onSectionChange?: (section: SettingsSectionId) => void;
  /** 从别处（Space 的订阅页、外部事件卡片）直接进「渠道」：打开某个渠道的编辑页，或带一个默认 Space。 */
  channelEntry?: ChannelEntry | null;
  onChannelEntryHandled?: () => void;
  /** 从名册详情的「去设置」进「Agent 服务器」：展开这台服务器。 */
  hostEntry?: string | null;
  onHostEntryHandled?: () => void;
  /** 设置变更后回传最新快照，供上层（如 Composer 默认模型）联动。 */
  onSettingsChange?: (settings: AppSettings) => void;
  /** 归档会话恢复后通知上层刷新普通会话列表。 */
  onArchivedSessionsChange?: () => void;
  usageActivitySnapshot?: UsageActivitySnapshot | null;
  usageProgress?: import("@actspace/shared").UsageQueryProgress | null;
  onUsageCancel?: () => void;
  usageLoading?: boolean;
  usageError?: string | null;
  onUsageQuery?: (query: UsageQuery) => void;
  workspaces?: WorkspaceEntry[];
  /** 「Agent 服务器」添加流程里「新建会话」：关闭设置、新建一个运行位置是这台服务器的会话。 */
  onCreateHostSession?: (hostId: string) => void;
}) {
  const [section, setSection] = useState<SettingsSectionId>(initialSection);
  const [focusTarget, setFocusTarget] = useState<string | null>(null);
  const { settings, settingsV4, settingsError, refresh, update, updateNamespace, replaceSettings, saveProviderKey, clearProviderKey } =
    useSettings(onSettingsChange);
  const [keyModalProvider, setKeyModalProvider] = useState<SecretProviderId | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!shellRef.current?.contains(document.activeElement) && !document.querySelector('[aria-modal="true"]')) shellRef.current?.focus();
  }, []);

  const navigate = useCallback((nextSection: SettingsSectionId, options?: SettingsNavigateOptions) => {
    setSection(nextSection);
    setFocusTarget(options?.focus ?? null);
    onSectionChange?.(nextSection);
    mainRef.current?.scrollTo?.({ top: 0 });
  }, [onSectionChange]);

  return (
    <SettingsSaveNoticeProvider>
    <div
      ref={shellRef}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        event.stopPropagation();
        onBack();
      }}
      data-testid="settings-page-shell"
      className="flex h-screen min-h-0 flex-col overflow-hidden bg-app-bg text-text-main"
    >
      <div className="window-chrome-bar h-[var(--settings-window-inset)]" role="presentation">
        <div className="chrome-left" />
        <div className="chrome-center" />
        <div className="chrome-right" />
      </div>

      {/* 短窗口也能把导航末项滚到可点击区域，macOS 为系统按钮留出独立空间。 */}
      <div className="mt-[var(--settings-window-inset)] flex min-h-0 flex-1 overflow-hidden max-[821px]:flex-col">
        <SettingsNav
          active={section}
          onSelect={navigate}
          onBack={onBack}
        />
        {/* 两侧都留出滚动条的位置：长页和短页之间切换，内容列不会横向跳。 */}
        <main
          ref={mainRef}
          aria-label="设置内容"
          className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-app-bg [scrollbar-gutter:stable_both-edges]"
        >
          {settings ? (
            // 一页渲染出错时，左侧导航和「返回应用」照常可用；换一页就重新渲染。
            <ErrorBoundary
              area="settings"
              resetKey={section}
              fallback={({ error, retry }) => <PageShell><RenderFailure message="这一页出错了" error={error} onRetry={retry} /></PageShell>}
            >
              <SettingsContent
                section={section}
                settings={settings}
                onUpdate={update}
                onConnectProvider={setKeyModalProvider}
                onClearProvider={clearProviderKey}
                onSaveProviderKey={saveProviderKey}
                onNavigate={navigate}
                onArchivedSessionsChange={onArchivedSessionsChange}
                onRefresh={refresh}
                settingsV4={settingsV4}
                onUpdateNamespace={updateNamespace}
                onReplaceSettings={replaceSettings}
                usageActivitySnapshot={usageActivitySnapshot}
                usageProgress={usageProgress}
                onUsageCancel={onUsageCancel}
                usageLoading={usageLoading}
                usageError={usageError}
                onUsageQuery={onUsageQuery}
                workspaces={workspaces}
                channelEntry={channelEntry}
                onChannelEntryHandled={onChannelEntryHandled}
                hostEntry={hostEntry}
                onHostEntryHandled={onHostEntryHandled}
                onCreateHostSession={onCreateHostSession}
                focusTarget={focusTarget}
                onFocusHandled={() => setFocusTarget(null)}
                focusSpeech={focusSpeech && section === "tools"}
                onSpeechFocused={onSpeechFocused}
              />
            </ErrorBoundary>
          ) : settingsError ? (
            <div className="flex h-full items-center justify-center px-6 text-center text-act-sm text-text-faint">
              {settingsError}
            </div>
          ) : (
            <div className="flex h-full items-center justify-center text-act-sm text-text-faint">加载设置中…</div>
          )}
        </main>
      </div>

      {keyModalProvider ? (
        <ProviderKeyModal
          provider={keyModalProvider}
          onClose={() => setKeyModalProvider(null)}
          onSave={(apiKey) => saveProviderKey(keyModalProvider, apiKey)}
        />
      ) : null}
    </div>
    </SettingsSaveNoticeProvider>
  );
}

function SettingsContent({
  section,
  channelEntry,
  onChannelEntryHandled,
  hostEntry,
  onHostEntryHandled,
  onCreateHostSession,
  focusTarget,
  onFocusHandled,
  focusSpeech,
  onSpeechFocused,
  ...rest
}: SectionProps & {
  section: SettingsSectionId;
  focusTarget: string | null;
  onFocusHandled: () => void;
  focusSpeech: boolean;
  onSpeechFocused?: (() => void) | undefined;
  channelEntry?: ChannelEntry | null | undefined;
  onChannelEntryHandled?: (() => void) | undefined;
  hostEntry?: string | null | undefined;
  onHostEntryHandled?: (() => void) | undefined;
  onCreateHostSession?: ((hostId: string) => void) | undefined;
}) {
  switch (section) {
    case "hosts": return <HostConnectionsSettings onCreateHostSession={onCreateHostSession} expandHostId={hostEntry ?? null} onExpanded={onHostEntryHandled} />;
    case "general":
      return (
        <PageShell title="通用">
          <SessionDefaultsSection {...rest} />
          <ConversationDisplaySection {...rest} />
          <GeneralSection {...rest} />
          <AgentInstructionsSection {...rest} />
          <TaskModelDefaultsSection
            settingsV4={rest.settingsV4}
            onUpdateNamespace={rest.onUpdateNamespace}
            onNavigate={rest.onNavigate}
          />
          <ShortcutSettings settings={rest.settings} onSettingsChange={rest.onReplaceSettings} />
        </PageShell>
      );
    case "model":
      return (
        // 「模型」的页头由 ModelsPage 自己画：二级路由要把返回箭头放进标题行。
        <PageShell>
          <ModelsPage onChanged={rest.onRefresh} focus={focusTarget} onFocusHandled={onFocusHandled} />
        </PageShell>
      );
    case "search":
      return (
        <PageShell title="搜索与网页读取">
          <SearchSettings {...rest} />
        </PageShell>
      );
    case "tools":
      return <PageShell title="工具"><ToolsSection {...rest} focusSpeech={focusSpeech} onSpeechFocused={onSpeechFocused} /></PageShell>;
    case "appearance":
      return <PageShell title="外观"><AppearanceSection /></PageShell>;
    case "archivedChats":
      return (
        <PageShell title="归档">
          <ArchivedSpacesSection />
          <ArchivedChatsSection onArchivedSessionsChange={rest.onArchivedSessionsChange} />
        </PageShell>
      );
    case "channels":
      return <ChannelsPage entry={channelEntry ?? null} {...(onChannelEntryHandled ? { onEntryHandled: onChannelEntryHandled } : {})} />;
    case "evolution":
      return <PageShell title="自进化"><EvolutionSettings /></PageShell>;
    case "usage":
      return (
        <UsageStatisticsPage
          activitySnapshot={rest.usageActivitySnapshot ?? null}
          progress={rest.usageProgress}
          onCancel={rest.onUsageCancel}
          isLoading={rest.usageLoading}
          error={rest.usageError}
          onQuery={rest.onUsageQuery}
          workspaces={rest.workspaces}
          settingsV4={rest.settingsV4}
          onUpdateNamespace={rest.onUpdateNamespace}
        />
      );
    case "harnessStats":
      return <HarnessStatsPage />;
    case "resources":
      return <PageShell title="资源占用"><ResourceUsageSection {...rest} /></PageShell>;
    case "update":
      return <PageShell title="更新"><LocalUpdateSection /></PageShell>;
    default:
      return null;
  }
}
