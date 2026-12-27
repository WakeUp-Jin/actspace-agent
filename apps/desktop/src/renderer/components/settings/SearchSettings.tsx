import { useEffect, useRef, useState } from "react";
import { hasDeepseekKey } from "./deepseek-key";
import type {
  AppSettings,
  SearchProviderId,
  SearchUsageResult,
  SecretProviderId,
  SetProviderKeyResult,
  SettingsUpdateInput,
  SettingsV4NamespacePatch,
  SettingsV4Snapshot,
} from "@actspace/shared";
import { Switch } from "../ui/Switch";
import { SettingGroup, SettingRow, SettingTag, useSettingsSaveNotice } from "./SettingsPrimitives";
import { ServiceDialog, ServiceKeyField, ServiceRowControl, type ServiceDialogBusy } from "./service-row";
import { useToolToggle } from "./useToolToggle";
import { settingsApi } from "../../api/settings";

const WEB_SEARCH_TOOL = "web_search";

export const SEARCH_PROVIDER_ROWS: Array<{
  provider: SearchProviderId;
  label: string;
  tag?: string;
  description: string;
}> = [
  { provider: "deepseek", label: "DeepSeek", description: "¥0.005 / 次" },
  { provider: "zhipu", label: "智谱 Web Search", description: "search_pro ¥0.03 / 次" },
  { provider: "tavily", label: "Tavily", tag: "国际 1", description: "每月 1000 credits 免费，超出按量计费。" },
  { provider: "tinyfish", label: "TinyFish", tag: "国际 2", description: "搜索接口目前免费（按套餐限速）。" },
  { provider: "exa", label: "Exa", tag: "国际 3", description: "按量计费" },
];

export function SearchSettings({
  settings,
  settingsV4,
  onUpdate,
  onUpdateNamespace,
  onSaveProviderKey,
  onClearProvider,
}: {
  settings: AppSettings;
  settingsV4?: SettingsV4Snapshot | null;
  onUpdate: (input: SettingsUpdateInput) => void;
  onUpdateNamespace: (input: SettingsV4NamespacePatch) => Promise<SettingsV4Snapshot | null>;
  onSaveProviderKey: (provider: SecretProviderId, apiKey: string) => Promise<SetProviderKeyResult>;
  onClearProvider: (provider: SecretProviderId) => Promise<void>;
}) {
  const notifySaved = useSettingsSaveNotice();
  const [writeError, setWriteError] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const saveTools = async (patch: Partial<import("@actspace/shared").SettingsV4Tools>) => {
    setWriteError(null);
    setWriting(true);
    try {
      const result = await onUpdateNamespace({ namespace: "tools", patch });
      if (!result) throw new Error("保存失败，请重试。");
      notifySaved();
    } catch { setWriteError("保存失败，请重试。"); }
    finally { setWriting(false); }
  };
  const deepseekConnected = hasDeepseekKey(settings);
  const hasKey = (provider: SearchProviderId) => provider === "deepseek" ? deepseekConnected : settings.searchProviders[provider]?.hasApiKey === true;
  const tools = useToolToggle({ settings, settingsV4, onUpdate, onUpdateNamespace });
  const connectedCount = SEARCH_PROVIDER_ROWS.filter(({ provider }) => hasKey(provider)).length;

  return (
    <>
      {writeError ? <p role="alert" className="text-act-xs leading-relaxed text-on-danger">{writeError}</p> : null}
      <SettingGroup>
        <SettingRow
          title="允许联网搜索"
          control={
            <Switch
              checked={tools.isEnabled(WEB_SEARCH_TOOL)}
              onChange={(next) => tools.setToolEnabled(WEB_SEARCH_TOOL, next)}
              ariaLabel="允许联网搜索"
            />
          }
        />
        <SettingRow
          title="使用 DeepSeek 深度搜索"
          description={deepseekConnected ? "问题将发送至 DeepSeek · 搜索 ¥0.005 / 次，另计模型用量" : "请先连接 DeepSeek"}
          control={<Switch
            ariaLabel="使用 DeepSeek 深度搜索"
            checked={deepseekConnected && settingsV4?.settings.tools.deepseekDeepSearchEnabled === true}
            // With web search off the stored choice is kept, only greyed out; turning web search back on restores it.
            disabled={!settingsV4 || writing || !deepseekConnected || !tools.isEnabled(WEB_SEARCH_TOOL)}
            onChange={(deepseekDeepSearchEnabled) => void saveTools({ deepseekDeepSearchEnabled })}
          />}
        />
      </SettingGroup>

      <SettingGroup
        title="搜索通道"
        headingLevel={3}
        meta={`${connectedCount} / ${SEARCH_PROVIDER_ROWS.length} 已连接`}
      >
        {SEARCH_PROVIDER_ROWS.map((row) => (
          <SearchProviderRow
            key={row.provider}
            {...row}
            hasApiKey={hasKey(row.provider)}
            enabled={hasKey(row.provider) && (settingsV4?.settings.tools.searchProviders[row.provider]?.enabled ?? (row.provider !== "deepseek"))}
            toggleDisabled={!settingsV4 || writing || !hasKey(row.provider)}
            onToggle={(enabled) => saveTools({ searchProviders: { [row.provider]: { enabled } } })}
            onSaveKey={(apiKey) => onSaveProviderKey(row.provider, apiKey)}
            onClear={() => onClearProvider(row.provider)}
          />
        ))}
      </SettingGroup>
      <SettingGroup title="网页读取" headingLevel={3}>
        <SettingRow
          title="使用 DeepSeek 抓取网页"
          description={deepseekConnected ? "网址将发送至 DeepSeek · ¥0.005 / 次" : "请先连接 DeepSeek"}
          control={<Switch
            ariaLabel="使用 DeepSeek 抓取网页"
            checked={deepseekConnected && settingsV4?.settings.tools.deepseekFetchEnabled === true}
            disabled={!settingsV4 || writing || !deepseekConnected}
            onChange={(deepseekFetchEnabled) => void saveTools({ deepseekFetchEnabled })}
          />}
        />
      </SettingGroup>
    </>
  );
}

/** 一条搜索通道（设置页规范第 6、8 节）：未连接只有「连接」，已连接是 ⋯ 加启用开关；两者打开同一个 Key 弹窗。 */
function SearchProviderRow({
  provider,
  label,
  tag,
  description,
  hasApiKey,
  enabled,
  toggleDisabled,
  onToggle,
  onSaveKey,
  onClear,
}: {
  provider: SearchProviderId;
  label: string;
  tag?: string;
  description: string;
  hasApiKey: boolean;
  enabled: boolean;
  toggleDisabled: boolean;
  onToggle: (enabled: boolean) => Promise<void>;
  onSaveKey: (apiKey: string) => Promise<SetProviderKeyResult>;
  onClear: () => Promise<void>;
}) {
  const notifySaved = useSettingsSaveNotice();
  const [open, setOpen] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState<ServiceDialogBusy>(null);
  const [error, setError] = useState<string | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  const close = () => {
    setApiKey("");
    setError(null);
    setOpen(false);
  };

  const save = async () => {
    if (!apiKey.trim()) {
      setError("请输入 API Key。");
      return;
    }
    setBusy("save");
    setError(null);
    try {
      const result = await onSaveKey(apiKey.trim());
      if (!result.ok) {
        setError(result.error ?? "保存失败，请检查 Key 后重试。");
        return;
      }
      // 第一次连接成功自动打开开关（规范第 8 节）；等它写完再提示，免得「已保存」盖掉「已连接」。
      if (!hasApiKey) await onToggle(true);
      close();
      notifySaved(hasApiKey ? "已更换" : "已连接");
    } catch {
      setError("保存失败，请检查 Key 后重试。");
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async () => {
    setBusy("disconnect");
    setError(null);
    try {
      await onClear();
      close();
      notifySaved("已断开");
    } catch {
      setError("断开失败，请重试。");
    } finally {
      setBusy(null);
    }
  };

  const usage = provider === "tavily" ? <TavilyUsage hasApiKey={hasApiKey} /> : null;

  return (
    <>
      <SettingRow
        title={<>{label}{tag ? <SettingTag>{tag}</SettingTag> : null}</>}
        description={<>{description}{usage}</>}
        control={(
          <ServiceRowControl
            label={label}
            configured={hasApiKey}
            configureLabel="连接"
            onOpen={(trigger) => {
              triggerRef.current = trigger;
              setOpen(true);
            }}
            toggle={{ checked: enabled, disabled: toggleDisabled, ariaLabel: `启用 ${label} 搜索`, onChange: (next) => void onToggle(next) }}
          />
        )}
      />
      {open ? (
        <ServiceDialog
          title={label}
          returnFocus={triggerRef.current}
          busy={busy}
          error={error}
          saveDisabled={!apiKey.trim()}
          onClose={close}
          onSave={() => void save()}
          onDisconnect={hasApiKey && provider !== "deepseek" ? () => void disconnect() : undefined}
        >
          <ServiceKeyField
            label={label}
            hasKey={hasApiKey}
            value={apiKey}
            onChange={setApiKey}
            autoFocus
            note={provider === "deepseek" && hasApiKey ? "更换会影响模型与网页抓取" : undefined}
          />
        </ServiceDialog>
      ) : null}
    </>
  );
}

/** Tavily 额度：账户级 plan credits 用量（GET /usage）。其余通道没有公开用量接口。 */
function TavilyUsage({ hasApiKey }: { hasApiKey: boolean }) {
  const [usage, setUsage] = useState<SearchUsageResult | null>(null);

  useEffect(() => {
    if (!hasApiKey) {
      setUsage(null);
      return;
    }
    let cancelled = false;
    settingsApi.getSearchUsage()
      .then((result) => {
        if (!cancelled) setUsage(result);
      })
      .catch(() => {
        if (!cancelled) setUsage(null);
      });
    return () => {
      cancelled = true;
    };
  }, [hasApiKey]);

  if (!usage?.ok || !usage.tavily) return null;
  const { planUsage, planLimit } = usage.tavily;
  return (
    <span className="block text-text-faint">
      本周期已用 {planUsage}{planLimit !== null ? ` / ${planLimit}` : ""} credits
      {planLimit !== null ? `，剩余 ${Math.max(planLimit - planUsage, 0)}` : ""}
    </span>
  );
}
