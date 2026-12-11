import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AppSettings,
  SecretProviderId,
  UsageActivitySnapshot,
  WorkspaceEntry,
} from "@actspace/shared";
import { SettingsNav, type SettingsSectionId } from "./SettingsNav";
import { HostConnectionsSettings } from "./HostConnectionsSettings";
import { ModelsPage } from "./models/ModelsPage";
import { SearchSettings } from "./SearchSettings";
import { ShortcutSettings } from "./ShortcutSettings";
import { SpeechSettingsSection } from "./SpeechSettingsSection";
import { usePluginLoaded } from "../../hooks/usePluginLoaded";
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
import { MediaDefaultsSection } from "./sections/MediaDefaultsSection";
import { ResourceUsageSection } from "./resources/ResourceUsageSection";
import { ConversationDisplaySection } from "./sections/ConversationDisplaySection";
import { SessionDefaultsSection } from "./sections/SessionDefaultsSection";
import { SubagentSection } from "./sections/SubagentSection";
import { TaskModelDefaultsSection } from "./sections/TaskModelDefaultsSection";
import { ToolsSection } from "./sections/ToolsSection";
import { ChannelsPage } from "./channels/ChannelsPage";
import type { ChannelEntry } from "../space/nav/space-nav-context";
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
  const { settings, settingsV4, settingsError, refresh, update, updateNamespace, replaceSettings, saveProviderKey, clearProviderKey } =
    useSettings(onSettingsChange);
  const [keyModalProvider, setKeyModalProvider] = useState<SecretProviderId | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!shellRef.current?.contains(document.activeElement) && !document.querySelector('[aria-modal="true"]')) shellRef.current?.focus();
  }, []);

  const navigate = useCallback((nextSection: SettingsSectionId) => {
    setSection(nextSection);
    onSectionChange?.(nextSection);
    mainRef.current?.scrollTo?.({ top: 0 });
  }, [onSectionChange]);

  useEffect(() => {
    if (!focusSpeech || !settings || section !== "general") return;
    document.getElementById("speech-settings")?.scrollIntoView({ block: "start" });
    onSpeechFocused?.();
  }, [focusSpeech, settings, section, onSpeechFocused]);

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
      <div className="window-chrome-bar" role="presentation">
        <div className="chrome-left" />
        <div className="chrome-center" />
        <div className="chrome-right" />
      </div>

      {/* 导航列与内容区各自延伸到窗口顶部，顶部 chrome 区域不再是一条独立色带。 */}
      <div className="flex min-h-0 flex-1 overflow-hidden max-[820px]:flex-col">
        <SettingsNav
          active={section}
          onSelect={navigate}
          onBack={onBack}
        />
        <main
          ref={mainRef}
          aria-label="设置内容"
          className={`mt-[var(--window-chrome-strip-height)] min-h-0 flex-1 bg-app-bg max-[820px]:mt-0 overflow-y-auto`}
        >
          {settings ? (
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
            />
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

function SettingsContent({ section, channelEntry, onChannelEntryHandled, hostEntry, onHostEntryHandled, onCreateHostSession, ...rest }: SectionProps & {
  section: SettingsSectionId;
  channelEntry?: ChannelEntry | null | undefined;
  onChannelEntryHandled?: (() => void) | undefined;
  hostEntry?: string | null | undefined;
  onHostEntryHandled?: (() => void) | undefined;
  onCreateHostSession?: ((hostId: string) => void) | undefined;
}) {
  // 英语学习插件本次启动没加载时，不挂载语音设置。
  const englishLearningLoaded = usePluginLoaded("english-learning") === true;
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
          <MediaDefaultsSection
            settings={rest.settings}
            onClear={rest.onClearProvider}
            onRefresh={rest.onRefresh}
            onNavigate={rest.onNavigate}
          />
          {englishLearningLoaded ? <SpeechSettingsSection /> : null}
          <ShortcutSettings settings={rest.settings} onSettingsChange={rest.onReplaceSettings} />
        </PageShell>
      );
    case "model":
      return (
        // 「模型」的页头由 ModelsPage 自己画：二级路由要把返回箭头放进标题行。
        <PageShell>
          <ModelsPage onChanged={rest.onRefresh} />
        </PageShell>
      );
    case "search":
      return (
        <PageShell title="搜索与网页读取">
          <SearchSettings {...rest} />
        </PageShell>
      );
    case "tools":
      return <PageShell title="工具"><ToolsSection {...rest} /></PageShell>;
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
    case "subagents":
      return <PageShell title="子 Agent"><SubagentSection onNavigate={rest.onNavigate} /></PageShell>;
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
