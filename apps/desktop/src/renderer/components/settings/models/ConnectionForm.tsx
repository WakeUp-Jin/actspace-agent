import { useEffect, useRef, useState } from "react";
import {
  PROTOCOL_LABELS,
  type ConnectionUpdateInput,
  type ConnectionView,
  type CustomConnectionPromptCacheMode,
  type ModelApi,
} from "@actspace/shared";
import { Button } from "../../ui/Button";
import { Select } from "../../ui/Select";
import { SettingGroup, SettingsInput } from "../SettingsPrimitives";
import { CommitInput, FieldRow, SavedMark } from "./model-fields";
import { formatMultiplier } from "./model-view";

const PROTOCOL_OPTIONS = (Object.keys(PROTOCOL_LABELS) as ModelApi[]).map((value) => ({ value, label: PROTOCOL_LABELS[value] }));
const PROMPT_CACHE_OPTIONS: { value: CustomConnectionPromptCacheMode; label: string }[] = [
  { value: "short", label: "5 分钟" },
  { value: "long", label: "1 小时" },
  { value: "off", label: "关闭" },
];

export type SavedFlash = { field: string | null; tick: number; flash: (field: string) => void };
export type ConnectionFieldUpdate = (field: string, patch: Omit<ConnectionUpdateInput, "connectionId">) => Promise<boolean>;

/** 哪个字段刚保存：这一行短暂显示「已保存」，1.9 秒后收起。 */
export function useSavedFlash(): SavedFlash {
  const [state, setState] = useState<{ field: string | null; tick: number }>({ field: null, tick: 0 });
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return {
    ...state,
    flash: (field) => {
      window.clearTimeout(timer.current);
      setState((current) => ({ field, tick: current.tick + 1 }));
      timer.current = window.setTimeout(() => setState((current) => ({ ...current, field: null })), 1900);
    },
  };
}

/**
 * 连接分组：名称、协议、地址、Key、代理、提示缓存、价格倍率。字段平时像一行文字，点进去才是输入框；失焦保存，行尾短暂显示「已保存」。
 * 内置连接的名称来自模板，只读。价格倍率只有中转有。
 */
export function ConnectionGroup({ connection, saved, update }: { connection: ConnectionView; saved: SavedFlash; update: ConnectionFieldUpdate }) {
  const builtin = connection.connectionId.endsWith(":default");
  const mark = (field: string) => (saved.field === field ? <SavedMark key={saved.tick} /> : null);
  const inlineMark = (field: string) => (saved.field === field ? <SavedMark key={saved.tick} inline /> : null);
  return (
    <SettingGroup title="连接" headingLevel={3}>
      <FieldRow label="名称">
        {builtin
          ? <SettingsInput quiet width="full" value={connection.label} disabled aria-label="名称" />
          : <CommitInput quiet width="full" value={connection.label} aria-label="名称" onCommit={(text) => { if (!text.trim()) return false; void update("label", { label: text.trim() }); }} />}
        {mark("label")}
      </FieldRow>
      {connection.relay ? (
        <FieldRow label="协议">
          <Select variant="quiet" value={connection.protocol} options={PROTOCOL_OPTIONS} ariaLabel="协议" className="-ml-2" onValueChange={(protocol) => void update("protocol", { protocol: protocol as ModelApi })} />
          {inlineMark("protocol")}
        </FieldRow>
      ) : null}
      <FieldRow label="服务地址">
        <CommitInput
          quiet
          width="full"
          mono
          value={connection.baseUrl}
          placeholder={connection.defaultBaseUrl ?? "https://your-relay.com"}
          aria-label="服务地址"
          onCommit={(text) => {
            const baseUrl = text.trim() || connection.defaultBaseUrl || "";
            if (!baseUrl) return false;
            void update("baseUrl", { baseUrl });
          }}
        />
        {mark("baseUrl")}
      </FieldRow>
      <FieldRow label="API Key">
        <KeyField label="API Key" saved={connection.hasApiKey} justSaved={saved.field === "apiKey"} savedTick={saved.tick} onSave={(apiKey) => update("apiKey", { apiKey })} />
      </FieldRow>
      {connection.hasManagementKey !== undefined ? (
        <FieldRow label="管理 Key">
          <KeyField
            label="管理 Key"
            saved={connection.hasManagementKey}
            emptyPlaceholder="查余额用，粘贴 OpenRouter 的管理 Key"
            justSaved={saved.field === "managementKey"}
            savedTick={saved.tick}
            onSave={(managementKey) => update("managementKey", { managementKey })}
            onClear={() => void update("managementKey", { managementKey: null })}
          />
        </FieldRow>
      ) : null}
      <FieldRow label="代理">
        <CommitInput
          quiet
          width="full"
          mono
          value={connection.proxy.enabled ? connection.proxy.url ?? "" : ""}
          placeholder="跟随系统代理"
          aria-label="代理"
          onCommit={(text) => void update("proxy", { proxy: text.trim() ? { enabled: true, url: text.trim() } : { enabled: false, url: null } })}
        />
        {mark("proxy")}
      </FieldRow>
      {connection.promptCacheMode ? (
        <FieldRow label="提示缓存">
          <Select
            variant="quiet"
            value={connection.promptCacheMode}
            options={PROMPT_CACHE_OPTIONS}
            ariaLabel="提示缓存"
            className="-ml-2"
            onValueChange={(mode) => void update("promptCacheMode", { promptCacheMode: mode as CustomConnectionPromptCacheMode })}
          />
          <span className="min-w-0 text-act-xs text-text-faint">1 小时写入按输入价 2 倍计</span>
          {inlineMark("promptCacheMode")}
        </FieldRow>
      ) : null}
      {connection.relay ? (
        <FieldRow label="价格倍率">
          <span aria-hidden="true" className="whitespace-nowrap text-act-xs text-text-faint">官方价 ×</span>
          <CommitInput
            quiet
            width="xs"
            value={formatMultiplier(connection.multiplier)}
            aria-label="价格倍率"
            className="tabular-nums"
            onCommit={(text) => {
              const value = Number(text);
              if (!text.trim() || !Number.isFinite(value) || value <= 0) return false;
              void update("multiplier", { multiplier: value });
            }}
          />
          <span className="min-w-0 text-act-xs text-text-faint">手填的价格不乘倍率</span>
          {inlineMark("multiplier")}
        </FieldRow>
      ) : null}
    </SettingGroup>
  );
}

/**
 * Key 不回显。已保存时只写「已保存在本机」，点「替换」才出现输入框；还没保存时直接是输入框。
 * 输入框里有内容或正在替换时，行尾是「取消 / 保存」。回车保存，Esc 取消。
 */
function KeyField({ label, saved, emptyPlaceholder = "粘贴 Key", justSaved, savedTick, onSave, onClear }: {
  label: string;
  saved: boolean;
  emptyPlaceholder?: string;
  justSaved: boolean;
  savedTick: number;
  onSave: (key: string) => Promise<boolean>;
  onClear?: () => void;
}) {
  const [value, setValue] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState(false);
  const dirty = value.trim().length > 0;
  const cancel = () => { setValue(""); setReplacing(false); };
  const save = async () => {
    if (!dirty || busy) return;
    setBusy(true);
    const ok = await onSave(value.trim());
    setBusy(false);
    if (ok) cancel();
  };
  if (saved && !replacing) {
    return (
      <>
        <span aria-hidden="true" className="font-mono text-act-xs tracking-widest text-text-muted">••••••••••••</span>
        <span className="min-w-0 truncate text-act-xs text-text-faint">已保存在本机</span>
        {justSaved ? <SavedMark key={savedTick} inline /> : null}
        <span className="flex-1" />
        {onClear ? <Button variant="ghost" size="xs" aria-label={`清除${label}`} onClick={onClear}>清除</Button> : null}
        <Button variant="ghost" size="xs" className="-mr-2" aria-label={`替换 ${label}`} onClick={() => setReplacing(true)}>替换</Button>
      </>
    );
  }
  return (
    <>
      <SettingsInput
        quiet
        width="full"
        mono
        type="password"
        autoComplete="off"
        autoFocus={replacing}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") void save();
          if (event.key === "Escape") { event.stopPropagation(); cancel(); }
        }}
        placeholder={saved ? "粘贴新的 Key" : emptyPlaceholder}
        aria-label={label}
      />
      {dirty || replacing ? (
        <span className="flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="xs" onClick={cancel}>取消</Button>
          <Button variant="primary" size="xs" busy={busy} disabled={!dirty || busy} onClick={() => void save()}>保存</Button>
        </span>
      ) : null}
    </>
  );
}
