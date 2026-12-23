import { useEffect, useRef, useState } from "react";
import { ChevronRight, LoaderCircle, ExternalLink } from "lucide-react";
import type { EvaluationCloudProvider, EvaluationEnvironmentStatus, EvaluationProviderResult } from "@actspace/shared";
import { harnessEvolutionApi } from "../../../api/harness-evolution";
import { Button } from "../../ui/Button";
import { friendlyError } from "../../harness-evolution/evolution-model";
import { InlineWarning, useSettingsSaveNotice } from "../SettingsPrimitives";
import { SERVICE_INPUT_CLASS, ServiceDialog, ServiceField } from "../service-row";
import { EnvironmentMark } from "./EnvironmentMark";
import {
  EVALUATION_PROVIDER_COPY,
  connectInput,
  connectProblem,
  connectReady,
  type ConnectForm,
  type EvaluationField,
} from "./evolution-settings-model";
import { cn } from "../../ui/cn";

type Phase = "idle" | "verifying" | "disconnecting";

/**
 * 云端环境的连接弹窗（Modal、Daytona）。提交时直接验证，通过才保存；Harbor 由设置页上的 Harbor 行安装。
 */
export function EnvironmentKeyDialog({
  provider,
  status,
  returnFocus,
  onStatus,
  onDone,
  onClose,
}: {
  provider: EvaluationCloudProvider;
  status: EvaluationEnvironmentStatus;
  returnFocus: HTMLElement | null;
  /** 装组件、连接、断开后，把返回的最新状态交给页面。 */
  onStatus: (status: EvaluationEnvironmentStatus) => void;
  /** 连上、保存或断开成功：页面重读设置。 */
  onDone: () => void;
  onClose: () => void;
}) {
  const copy = EVALUATION_PROVIDER_COPY[provider];
  const saved = status[provider];
  const notify = useSettingsSaveNotice();
  const [form, setForm] = useState<ConnectForm>(() => (provider === "daytona" && saved.apiUrl ? { apiUrl: saved.apiUrl } : {}));
  const [advanced, setAdvanced] = useState(Boolean(saved.apiUrl));
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const busy = phase !== "idle";
  const ready = connectReady(provider, form, saved.connected, saved.apiUrl);

  const accept = (result: EvaluationProviderResult, text: string) => {
    if (!alive.current) return;
    if (!result.ok) { setPhase("idle"); setError(result.message); return; }
    onStatus(result.status);
    onDone();
    notify(text);
    onClose();
  };

  const verify = async () => {
    setPhase("verifying");
    try {
      accept(await harnessEvolutionApi.connectEvaluationProvider(connectInput(provider, form, saved.apiUrl)), saved.connected ? "已保存" : "已连接");
    } catch (failure) {
      if (alive.current) { setPhase("idle"); setError(friendlyError(failure, "评估服务不可用。")); }
    }
  };

  const submit = async () => {
    if (busy || !ready) return;
    setError(null);
    // 地址这类明显的错在界面上先拦住，不进入验证，输入留着。
    const problem = connectProblem(connectInput(provider, form, saved.apiUrl));
    if (problem) { setError(problem); return; }
    await verify();
  };

  const disconnect = async () => {
    setPhase("disconnecting");
    setError(null);
    try {
      accept(await harnessEvolutionApi.disconnectEvaluationProvider({ provider }), "已断开");
    } catch (failure) {
      if (alive.current) { setPhase("idle"); setError(friendlyError(failure, "评估服务不可用。")); }
    }
  };

  const statusLine = phase === "verifying" ? `正在验证 ${copy.secretName}…` : null;
  const field = (item: EvaluationField, first: boolean) => (
    <ServiceField
      key={item.id}
      label={item.label}
      {...(first ? { labelAction: (
        <a href={copy.getUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 rounded-act-xs text-act-xs text-link hover:underline hover:underline-offset-2 focus-visible:outline-2 focus-visible:outline-focus-ring">
          获取 {copy.secretName}
          <ExternalLink size={12} aria-hidden="true" />
        </a>
      ) } : {})}
    >
      <input
        type={item.secret ? "password" : "text"}
        autoComplete="off"
        spellCheck={false}
        autoFocus={first}
        disabled={busy}
        aria-label={`${copy.name} ${item.label}`}
        placeholder={saved.connected && item.id !== "apiUrl" ? "已保存在本机，粘贴新的替换" : item.placeholder}
        value={form[item.id] ?? ""}
        onChange={(event) => { setForm((current) => ({ ...current, [item.id]: event.target.value })); setError(null); }}
        className={cn(SERVICE_INPUT_CLASS, "font-mono")}
      />
    </ServiceField>
  );

  return (
    <ServiceDialog
      title={copy.name}
      titleMark={<EnvironmentMark place={provider} size={24} />}
      returnFocus={returnFocus}
      busy={busy ? (phase === "disconnecting" ? "disconnect" : "save") : null}
      error={error}
      status={statusLine ? (<><LoaderCircle size={13} className="animate-spin" aria-hidden="true" />{statusLine}</>) : null}
      saveLabel={saved.connected ? "保存" : "连接"}
      busyLabel={saved.connected ? "保存中…" : "连接中…"}
      saveDisabled={!ready}
      onClose={onClose}
      onSave={() => void submit()}
      {...(saved.connected ? { onDisconnect: () => void disconnect() } : {})}
    >
      {copy.fields.map((item, index) => field(item, index === 0))}
      {copy.advanced.length > 0 ? (
        <Button
          variant="ghost"
          size="xs"
          aria-expanded={advanced}
          disabled={busy}
          onClick={() => setAdvanced((open) => !open)}
          className="-my-1 -ml-1.5 justify-self-start"
        >
          <ChevronRight size={13} aria-hidden="true" className={advanced ? "rotate-90 transition-transform duration-(--motion-base)" : "transition-transform duration-(--motion-base)"} />
          高级设置
        </Button>
      ) : null}
      {advanced ? copy.advanced.map((item) => field(item, false)) : null}
      <InlineWarning>评估时，模型的 API Key 会发送至 {copy.name}</InlineWarning>
    </ServiceDialog>
  );
}
