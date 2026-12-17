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

type Phase = "idle" | "installing" | "verifying" | "disconnecting";

/**
 * 云端环境的连接弹窗（Modal、Daytona）。提交时缺组件就先装、再验证，通过才保存；
 * 安装在 Host 里后台跑，页面每 3 秒看一次状态（`useEvolutionSettings`），这里跟着 `status` 往下走。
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
  const [installStarted, setInstallStarted] = useState(false);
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

  // 组件的下一个状态：装好了接着验证；装失败、缺组件就停在这里。
  const proceed = (component: EvaluationEnvironmentStatus[EvaluationCloudProvider]["component"], reason?: string) => {
    if (component === "installed") void verify();
    else if (component === "failed") { setPhase("idle"); setError(reason ?? `安装 ${copy.name} 组件失败。`); }
    else if (component === "missing") { setPhase("idle"); setError(`缺少 ${copy.name} 组件。`); }
  };

  const submit = async () => {
    if (busy || !ready) return;
    setError(null);
    // 地址这类明显的错在界面上先拦住，不进入安装和验证，输入留着。
    const problem = connectProblem(connectInput(provider, form, saved.apiUrl));
    if (problem) { setError(problem); return; }
    if (saved.component === "installed") { await verify(); return; }
    setPhase("installing");
    setInstallStarted(false);
    try {
      const result = await harnessEvolutionApi.installEvaluationComponent({ provider });
      if (!alive.current) return;
      if (!result.ok) { setPhase("idle"); setError(result.message); return; }
      onStatus(result.status);
      setInstallStarted(true);
    } catch (failure) {
      if (alive.current) { setPhase("idle"); setError(friendlyError(failure, "评估服务不可用。")); }
    }
  };

  // 每次渲染都换成最新的 proceed，下面的 effect 只在组件状态变化时读它。
  const proceedRef = useRef(proceed);
  proceedRef.current = proceed;
  const component = saved.component;
  const componentError = saved.componentError;
  useEffect(() => {
    if (phase !== "installing" || !installStarted || component === "installing") return;
    setInstallStarted(false);
    proceedRef.current(component, componentError);
  }, [phase, installStarted, component, componentError]);

  const disconnect = async () => {
    setPhase("disconnecting");
    setError(null);
    try {
      accept(await harnessEvolutionApi.disconnectEvaluationProvider({ provider }), "已断开");
    } catch (failure) {
      if (alive.current) { setPhase("idle"); setError(friendlyError(failure, "评估服务不可用。")); }
    }
  };

  const statusLine = phase === "installing" ? `正在安装 ${copy.name} 组件…` : phase === "verifying" ? `正在验证 ${copy.secretName}…` : null;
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
        className={`${SERVICE_INPUT_CLASS} font-mono`}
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
