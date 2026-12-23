import { useCallback, useEffect, useRef, useState } from "react";
import { Play, Square } from "lucide-react";
import {
  DEFAULT_SPEECH_SETTINGS,
  SPEECH_MODELS,
  isSpeechModel,
  type EnglishLearningState,
  type SettingsV4NamespacePatch,
  type SettingsV4Snapshot,
  type SpeechModel,
  type SpeechSettings,
} from "@actspace/shared";
import { SettingRow, SettingsSelect, Stepper, useSettingsSaveNotice } from "./SettingsPrimitives";
import { SERVICE_INPUT_CLASS, ServiceDialog, ServiceField, ServiceKeyField, ServiceRowControl, type ServiceDialogBusy } from "./service-row";
import { IconButton } from "../ui/IconButton";
import { englishLearningApi } from "../../api/english-learning";
import { eventsApi } from "../../api/events";
import { providersApi } from "../../api/providers";
import { cn } from "../ui/cn";

const SPEECH_MODEL_OPTIONS = SPEECH_MODELS.map((value) => ({ value, label: value }));

/** 英语学习插件的语音状态（有没有 Key、在不在播放），订阅变化事件，按 revision 只收更新的。 */
function useEnglishLearningState() {
  const [state, setState] = useState<EnglishLearningState | null>(null);
  // An error or completion notification can arrive before the preview RPC
  // resolves. Use the same ordering for action replies and pushed changes.
  const accept = useCallback((next: EnglishLearningState) => {
    setState(previous => !previous || next.revision >= previous.revision ? next : previous);
  }, []);
  useEffect(() => {
    let cancelled = false;
    const remove = eventsApi.englishLearningStateChanged(accept);
    void englishLearningApi.getState().then(next => { if (!cancelled) accept(next); }).catch(() => undefined);
    return () => { cancelled = true; remove(); };
  }, [accept]);
  return [state, accept] as const;
}

/**
 * 工具 › 媒体 ›「语音播放」行（设置页规范第 7、8 节）：服务行，但没有开关——
 * 读不读出来由会话里的「英语辅助学习」决定。`autoOpen` 用于从「扩展 › 插件」的「语音配置」跳进来。
 */
export function SpeechServiceRow({
  settingsV4,
  onUpdateNamespace,
  onRefresh,
  autoOpen = false,
  onAutoOpened,
}: {
  settingsV4?: SettingsV4Snapshot | null;
  onUpdateNamespace: (input: SettingsV4NamespacePatch) => Promise<SettingsV4Snapshot | null>;
  onRefresh: () => Promise<void>;
  autoOpen?: boolean;
  onAutoOpened?: () => void;
}) {
  const [state, accept] = useEnglishLearningState();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLElement | null>(null);
  const hasKey = state?.hasApiKey === true;
  const saved = settingsV4?.settings.media.speech ?? DEFAULT_SPEECH_SETTINGS;

  useEffect(() => {
    if (!autoOpen || !state || !settingsV4) return;
    setOpen(true);
    onAutoOpened?.();
  }, [autoOpen, state, settingsV4, onAutoOpened]);

  return (
    <>
      <SettingRow
        tight
        title="语音播放"
        description={hasKey ? `MiniMax · ${saved.model} · ${saved.speed.toFixed(1)}×` : undefined}
        control={(
          <ServiceRowControl
            label="语音播放"
            configured={hasKey}
            disabled={!state || !settingsV4}
            onOpen={(trigger) => {
              triggerRef.current = trigger;
              setOpen(true);
            }}
          />
        )}
      />
      {open ? (
        <SpeechSettingsDialog
          state={state}
          saved={saved}
          returnFocus={triggerRef.current}
          onStateChange={accept}
          onUpdateNamespace={onUpdateNamespace}
          onRefresh={onRefresh}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

export function SpeechSettingsDialog({
  state,
  saved,
  returnFocus,
  onStateChange,
  onUpdateNamespace,
  onRefresh,
  onClose,
}: {
  state: EnglishLearningState | null;
  saved: SpeechSettings;
  returnFocus?: HTMLElement | null;
  onStateChange: (state: EnglishLearningState) => void;
  onUpdateNamespace: (input: SettingsV4NamespacePatch) => Promise<SettingsV4Snapshot | null>;
  onRefresh: () => Promise<void>;
  onClose: () => void;
}) {
  const notifySaved = useSettingsSaveNotice();
  const hasKey = state?.hasApiKey === true;
  const [key, setKey] = useState("");
  const [model, setModel] = useState<SpeechModel>(saved.model);
  const [voice, setVoice] = useState(saved.voiceId);
  const [speed, setSpeed] = useState(saved.speed);
  const [busy, setBusy] = useState<ServiceDialogBusy>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const playing = Boolean(state && ["playing", "synthesizing"].includes(state.speechStatus));
  const canPreview = hasKey && !previewBusy && !busy && !["unsupported", "playing", "synthesizing"].includes(state?.speechStatus ?? "unsupported");

  const save = async () => {
    if (!hasKey && !key.trim()) {
      setError("请输入 API Key。");
      return;
    }
    if (!voice.trim()) {
      setError("请填写音色。");
      return;
    }
    setBusy("save");
    setError(null);
    try {
      // Setting a Key also advances the Host revision. Save preferences against
      // the displayed snapshot first so a conflict never changes the Key.
      const speech: SpeechSettings = { ...DEFAULT_SPEECH_SETTINGS, model, voiceId: voice.trim(), speed };
      if (speech.model !== saved.model || speech.voiceId !== saved.voiceId || speech.speed !== saved.speed) {
        await onUpdateNamespace({ namespace: "media", patch: { speech } });
      }
      if (key.trim()) {
        const result = await providersApi.setKey({ provider: "speech-minimax", apiKey: key.trim() });
        if (!result.ok) {
          setError(result.error ?? "Key 保存失败，请重试。");
          return;
        }
        setKey("");
        await onRefresh();
      }
      onStateChange(await englishLearningApi.getState());
      notifySaved();
      onClose();
    } catch {
      setError("保存失败，输入已保留，请重试。");
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async () => {
    setBusy("disconnect");
    setError(null);
    try {
      const result = await providersApi.clearKey({ provider: "speech-minimax" });
      if (!result.ok) throw new Error();
      await onRefresh();
      onStateChange(await englishLearningApi.getState());
      notifySaved("已断开");
      onClose();
    } catch {
      setError("断开失败，请重试。");
    } finally {
      setBusy(null);
    }
  };

  const preview = async (run: () => Promise<EnglishLearningState>) => {
    setPreviewBusy(true);
    try { onStateChange(await run()); } catch { setError("试听失败，请重试。"); } finally { setPreviewBusy(false); }
  };

  return (
    <ServiceDialog
      title="语音播放 · MiniMax"
      returnFocus={returnFocus}
      busy={busy}
      error={error ?? state?.error?.message ?? null}
      onClose={onClose}
      onSave={() => void save()}
      onDisconnect={hasKey ? () => void disconnect() : undefined}
    >
      <ServiceKeyField label="MiniMax 语音" hasKey={hasKey} value={key} onChange={setKey} note="朗读的英文会发送至 MiniMax" autoFocus={!hasKey} />
      <ServiceField label="语音模型">
        <SettingsSelect
          ariaLabel="语音模型"
          value={model}
          options={SPEECH_MODEL_OPTIONS}
          disabled={Boolean(busy)}
          onChange={(value) => { if (isSpeechModel(value)) setModel(value); }}
        />
      </ServiceField>
      <ServiceField label="音色">
        <span className="flex items-center gap-2">
          <input
            aria-label="语音音色"
            value={voice}
            disabled={Boolean(busy)}
            aria-invalid={!voice.trim()}
            onChange={(event) => setVoice(event.target.value)}
            className={cn(SERVICE_INPUT_CLASS, "min-w-0 flex-1")}
          />
          {playing ? (
            <IconButton variant="secondary" size="lg" label="停止播放" disabled={previewBusy} onClick={() => void preview(() => englishLearningApi.stopSpeech())}>
              <Square size={11} aria-hidden="true" />
            </IconButton>
          ) : (
            <IconButton
              variant="secondary"
              size="lg"
              label="试听已保存配置"
              tooltip={hasKey ? "试听已保存配置" : "需要先配置 Key"}
              disabled={!canPreview}
              onClick={() => void preview(() => englishLearningApi.previewSpeech())}
            >
              <Play size={11} aria-hidden="true" />
            </IconButton>
          )}
        </span>
      </ServiceField>
      <ServiceField label="语速">
        <Stepper
          ariaLabel="语音语速"
          value={speed}
          min={0.5}
          max={2}
          step={0.1}
          defaultValue={1}
          disabled={Boolean(busy)}
          format={(value) => `${value.toFixed(1)}×`}
          onChange={setSpeed}
        />
      </ServiceField>
    </ServiceDialog>
  );
}
