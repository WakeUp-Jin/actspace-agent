import { useEffect, useRef, useState, type ReactNode } from "react";
import { DEFAULT_IMAGE_GENERATION_BASE_URL, DEFAULT_IMAGE_GENERATION_MODEL, type ModelConnectionsView, type SettingsV4NamespacePatch } from "@actspace/shared";
import { BROWSER_TOOL_GROUP, BROWSER_TOOL_ITEMS, PRIMARY_TOOL_ITEMS } from "../tool-catalog";
import { useToolToggle } from "../useToolToggle";
import { Switch } from "../../ui/Switch";
import { Button } from "../../ui/Button";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { SettingGroup, SettingLinkRow, SettingSubhead, InlineWarning, useSettingsSaveNotice, SettingRow } from "../SettingsPrimitives";
import type { SectionProps } from "./shared";
import { usePluginLoaded } from "../../../hooks/usePluginLoaded";
import { hasDeepseekKey } from "../deepseek-key";
import { ServiceRowControl } from "../service-row";
import { ImageGenerationSettingsDialog, formatImageGenerationEndpoint } from "../dialogs/ImageGenerationSettingsDialog";
import { SpeechServiceRow } from "../SpeechService";
import { PURPOSES, purposeSummary } from "../models/model-view";
import { modelConnectionsApi } from "../../../api/model-connections";
import { EnginePathSettings } from "../EnginePathSettings";
import { computerUseApi } from "../../../api/computer-use";

function ComputerUseGrants() {
  const [confirming, setConfirming] = useState(false);
  const notifySaved = useSettingsSaveNotice();
  const reset = async () => {
    try {
      const result = await computerUseApi.resetApplications({});
      if (result.ok !== true) return "重置应用授权失败，请重试。";
      setConfirming(false);
      notifySaved("应用授权已重置");
    } catch {
      return "重置应用授权失败，请重试。";
    }
  };
  return (
    <SettingGroup title="操控电脑" headingLevel={3}>
      <SettingRow title="所有工作区的应用授权" control={
        <Button variant="danger" onClick={() => setConfirming(true)}>重置应用授权</Button>
      } />
      {confirming ? (
        <ConfirmDialog
          title="重置应用授权？"
          description="将停止当前操控，取消待处理的申请，并清除本机所有工作区已保存的应用授权。macOS 系统权限不变。"
          confirmLabel="重置"
          pendingLabel="正在重置…"
          onCancel={() => setConfirming(false)}
          onConfirm={reset}
        />
      ) : null}
    </SettingGroup>
  );
}

/** 图片分析行的说明：「模型 › 用途 › 看图」当前的模型；没单独选时是跟随会话默认。 */
function useVisionModelLabel(): string | null {
  const [view, setView] = useState<ModelConnectionsView | null>(null);
  useEffect(() => {
    let cancelled = false;
    void modelConnectionsApi.list().then((next) => { if (!cancelled) setView(next); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);
  if (!view) return null;
  const vision = PURPOSES.find((purpose) => purpose.id === "vision")!;
  return purposeSummary(view.connections, view.purposes.vision)?.label
    ?? `跟随${PURPOSES.find((purpose) => purpose.id === vision.follow)?.label ?? "会话默认"}`;
}

export function ToolsSection({
  settings,
  onUpdate,
  settingsV4,
  onUpdateNamespace,
  onClearProvider,
  onRefresh,
  onNavigate,
  focusSpeech = false,
  onSpeechFocused,
}: SectionProps & { focusSpeech?: boolean; onSpeechFocused?: () => void }) {
  const notifySaved = useSettingsSaveNotice();
  const tools = useToolToggle({ settings, settingsV4, onUpdate, onUpdateNamespace });
  const bashAlwaysAsk = settingsV4?.settings.tools.bash.alwaysAsk ?? settings.agent.bashAlwaysAsk;
  const showFileChangeStats = settingsV4?.settings.tools.showFileChangeStats !== false;
  const [browserDetailsOpen, setBrowserDetailsOpen] = useState(false);
  // 操控浏览器插件本次启动没加载时，整个浏览器工具组都不显示。
  const browserPluginLoaded = usePluginLoaded("browser-tools") === true;
  // 英语学习插件本次启动没加载时，不显示语音播放。
  const englishLearningLoaded = usePluginLoaded("english-learning") === true;
  const visionLabel = useVisionModelLabel();
  const [imageDialogOpen, setImageDialogOpen] = useState(false);
  const imageTriggerRef = useRef<HTMLElement | null>(null);
  const image = settings.imageGeneration ?? { hasApiKey: false, baseUrl: DEFAULT_IMAGE_GENERATION_BASE_URL, model: DEFAULT_IMAGE_GENERATION_MODEL };
  // 工具偏好只写桌面本机服务。解释器是否可用由执行端插件判断。
  const windows = /^Win/i.test(navigator.platform);
  const bashApprovalLabel = "执行前确认";
  const bashEnabled = tools.isEnabled("bash");
  const browserEnabled = tools.isEnabled(BROWSER_TOOL_GROUP) && tools.isEnabled("browser_help");
  const browserExecutionTools = BROWSER_TOOL_ITEMS.filter((tool) => tool.kind !== "capability");
  const browserCapabilities = BROWSER_TOOL_ITEMS.filter((tool) => tool.kind === "capability");
  const codeTools = PRIMARY_TOOL_ITEMS.filter((tool) => ["read_file", "grep", "glob", "list_directory", "edit_file_diff", "write_file"].includes(tool.name));
  const enabledCodeTools = codeTools.filter((tool) => tools.isEnabled(tool.name)).length;
  const documentEnabled = settingsV4?.settings.tools.deepseekDocumentEnabled === true;

  const writeToolsPatch = (patch: Extract<SettingsV4NamespacePatch, { namespace: "tools" }>["patch"], legacy: () => void, label: string) => {
    if (tools.v4Writable) {
      void onUpdateNamespace({ namespace: "tools", patch }).then(() => notifySaved()).catch((error: unknown) => {
        console.error(`Failed to update ${label}`, error);
      });
    } else {
      legacy();
      notifySaved();
    }
  };

  const toggleBrowserGroup = (enabled: boolean) => {
    tools.setToolEnabled(enabled ? [BROWSER_TOOL_GROUP, "browser_help"] : [BROWSER_TOOL_GROUP], enabled);
  };

  const renderToolRow = (tool: (typeof PRIMARY_TOOL_ITEMS)[number], options: { disabled?: boolean; description?: ReactNode } = {}) => (
    <SettingRow
      key={tool.name}
      tight
      disabled={options.disabled}
      title={tool.label}
      description={options.description ?? tool.description}
      control={<Switch checked={tools.isEnabled(tool.name)} disabled={options.disabled} onChange={(next) => tools.setToolEnabled(tool.name, next)} ariaLabel={tool.label} />}
    />
  );

  const renderBrowserItem = (tool: (typeof BROWSER_TOOL_ITEMS)[number]) => renderToolRow(tool, { disabled: !browserEnabled });

  return (
    <>
      <SettingGroup title="媒体" headingLevel={3}>
        <SettingRow
          tight
          title="图片生成"
          description={image.hasApiKey ? `${image.model} · ${formatImageGenerationEndpoint(image.baseUrl)}` : undefined}
          control={(
            <ServiceRowControl
              label="图片生成"
              configured={image.hasApiKey}
              onOpen={(trigger) => {
                imageTriggerRef.current = trigger;
                setImageDialogOpen(true);
              }}
              toggle={{ checked: tools.isEnabled("generate_image"), onChange: (next) => tools.setToolEnabled("generate_image", next) }}
            />
          )}
        />
        <SettingRow
          tight
          title="图片分析"
          description={visionLabel ?? undefined}
          control={(
            <ServiceRowControl
              label="图片分析"
              configured
              onOpen={() => onNavigate("model", { focus: "purpose:vision" })}
              toggle={{ checked: tools.isEnabled("inspect_image"), onChange: (next) => tools.setToolEnabled("inspect_image", next) }}
            />
          )}
        />
        {englishLearningLoaded ? (
          <SpeechServiceRow
            settingsV4={settingsV4}
            onUpdateNamespace={onUpdateNamespace}
            onRefresh={onRefresh}
            autoOpen={focusSpeech}
            onAutoOpened={onSpeechFocused}
          />
        ) : null}
        <SettingRow
          tight
          title="文档解析"
          description={hasDeepseekKey(settings) ? "文档将发送至 DeepSeek · ¥0.0015 / 页" : <InlineWarning>尚未连接 DeepSeek，文档由本机 Python 提取。</InlineWarning>}
          control={
            <Switch
              checked={documentEnabled}
              disabled={!tools.v4Writable}
              onChange={(next) => writeToolsPatch({ deepseekDocumentEnabled: next }, () => undefined, "document parsing settings")}
              ariaLabel="文档解析"
            />
          }
        />
      </SettingGroup>
      {imageDialogOpen ? (
        <ImageGenerationSettingsDialog
          current={image}
          returnFocus={imageTriggerRef.current}
          onClose={() => setImageDialogOpen(false)}
          onClear={onClearProvider}
          onRefresh={onRefresh}
          onSaved={(firstTime) => { if (firstTime) tools.setToolEnabled("generate_image", true); }}
        />
      ) : null}

      <EnginePathSettings />

      <SettingGroup title="代码库" headingLevel={3} meta={`${enabledCodeTools} / ${codeTools.length} 已启用`}>
        {codeTools.map((tool) => renderToolRow(tool))}
      </SettingGroup>

      <SettingGroup title="终端" headingLevel={3}>
        {PRIMARY_TOOL_ITEMS.filter((tool) => tool.name === (windows ? "pwsh" : "bash")).map((tool) => (
          <SettingRow
            key={tool.name}
            title={tool.label}
            control={<Switch checked={tools.isEnabled(tool.name)} onChange={(next) => tools.setToolEnabled(tool.name, next)} ariaLabel={tool.label} />}
          />
        ))}
        {!windows && <SettingRow
          disabled={!bashEnabled}
          title={bashApprovalLabel}
          control={
            <Switch
              checked={bashAlwaysAsk}
              disabled={!bashEnabled}
              onChange={(next) => writeToolsPatch({ bash: { alwaysAsk: next } }, () => onUpdate({ agent: { bashAlwaysAsk: next } }), "Bash review settings")}
              ariaLabel={bashApprovalLabel}
            />
          }
        />}
      </SettingGroup>

      {browserPluginLoaded ? <SettingGroup title="浏览器" headingLevel={3}>
        <SettingRow
          title="浏览器工具"
          control={<Switch checked={browserEnabled} onChange={toggleBrowserGroup} ariaLabel="浏览器" />}
        />
        <SettingLinkRow
          disabled={!browserEnabled}
          title="高级设置"
          ariaLabel="浏览器高级设置"
          expanded={browserDetailsOpen}
          controlsId="browser-tool-details"
          onClick={() => setBrowserDetailsOpen((open) => !open)}
        />
        {browserDetailsOpen ? (
          <div id="browser-tool-details" className="divide-y divide-line/60">
            <SettingSubhead>执行工具</SettingSubhead>
            {browserExecutionTools.map(renderBrowserItem)}
            <SettingSubhead>敏感能力</SettingSubhead>
            {browserCapabilities.map(renderBrowserItem)}
          </div>
        ) : null}
      </SettingGroup> : null}

      {navigator.platform.startsWith("Mac") ? <ComputerUseGrants /> : null}

      <SettingGroup title="显示" headingLevel={3}>
        <SettingRow
          title="显示写入变动"
          control={
            <Switch
              checked={showFileChangeStats}
              disabled={!tools.v4Writable}
              onChange={(next) => writeToolsPatch({ showFileChangeStats: next }, () => undefined, "file change display settings")}
              ariaLabel="显示写入变动"
            />
          }
        />
      </SettingGroup>
    </>
  );
}
