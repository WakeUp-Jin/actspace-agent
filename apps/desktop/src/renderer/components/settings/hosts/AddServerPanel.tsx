import { useState } from "react";
import { Check } from "lucide-react";
import type { HostEndpoint, HostConnection } from "@actspace/shared/host-protocol";
import type { RemoteHandView } from "@actspace/shared";
import { hostsApi } from "../../../api/hosts";
import { Button } from "../../ui/Button";
import { Select } from "../../ui/Select";
import { cn } from "../../ui/cn";
import { SettingsInput } from "../SettingsPrimitives";
import { isPrivateHostAddress } from "@actspace/shared";
import { addressOverrideValid, connectedSummary, connectionError, describeConnectionCode, extractConnectionCode } from "./host-copy";

import { useHostPairing } from "./use-host-pairing";
import { HostPairingProgress } from "./HostPairingProgress";

type Mode = "code" | "manual";
export type AddedServer = { readonly connectionId: string; readonly name: string };

export type AddServerPanelProps = {
  /** 连接成功后调用（刷新列表）。 */
  onAdded: () => Promise<unknown>;
  /** 找刚添加的服务器的手 / Agent 视图，用来写结果行。 */
  viewOf: (connectionId: string) => RemoteHandView | undefined;
  /** 列表读取失败的原因（来自连接列表）。 */
  listError: string | null;
};

const CHIP_CLASS = "inline-flex items-center gap-1 rounded-act-xs bg-surface-subtle px-2 py-0.5 text-act-xs text-text-muted";
const CHIP_WARN_CLASS = "inline-flex items-center gap-1 rounded-act-xs bg-warning-soft px-2 py-0.5 text-act-xs text-on-warning";
const LABEL_CLASS = "block space-y-1.5 text-act-sm text-text-main";

/** 添加服务器：默认一个连接码输入框（方案 A）；「手动填写地址」「通过 SSH 隧道」是次要入口，沿用原来的表单。 */
export function AddServerPanel({ onAdded, viewOf, listError }: AddServerPanelProps) {
  const [mode, setMode] = useState<Mode>("code");
  const [text, setText] = useState("");
  const [added, setAdded] = useState<AddedServer | null>(null);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"wss" | "ssh">("wss");
  const [address, setAddress] = useState("");
  const [port, setPort] = useState("4317");
  const [code, setCode] = useState("");
  const pairing = useHostPairing();
  const { busy } = pairing;
  const [error, setError] = useState<string | null>(null);
  const [publicAddress, setPublicAddress] = useState("");
  const info = describeConnectionCode(text);
  const override = info?.kind === "direct" && info.privateAddress ? publicAddress.trim() : "";
  const overrideOk = addressOverrideValid(text, override);
  const stillPrivate = info?.kind === "direct" && info.privateAddress && (override === "" || isPrivateHostAddress(override.replace(/^\[|\]$/g, "")));

  const perform = (operation: (requestId: string) => Promise<HostConnection>) => {
    setError(null); setAdded(null);
    return pairing.start(operation, async connection => {
      setText(""); setPublicAddress(""); setCode(""); setName(""); setAddress("");
      setAdded({ connectionId: connection.id, name: connection.name });
      try { await onAdded(); } catch (failure) { setError(connectionError(failure)); }
    });
  };
  const progress = pairing.progress ? <HostPairingProgress progress={pairing.progress} tickMs={pairing.tickMs} /> : null;
  const waitingLabel = pairing.progress?.stage === "credentials" && (pairing.progress.elapsedMs[2] ?? 0) + pairing.tickMs >= 8000 ? "等系统授权…" : "正在连接…";
  const retry = pairing.progress?.state === "failed" || pairing.progress?.state === "cancelled";
  const cancel = busy ? <Button variant="secondary" disabled={pairing.cancelling} onClick={() => { void pairing.cancel(); }}>{pairing.cancelling ? "正在取消…" : "取消"}</Button> : null;
  const openManual = (nextKind: "wss" | "ssh") => { pairing.clear(); setMode("manual"); setKind(nextKind); setAddress(""); setError(null); setAdded(null); };
  const shownError = error ?? (listError ? connectionError(listError) : null);
  const addedView = added ? viewOf(added.connectionId) : undefined;

  if (mode === "manual") {
    return (
      <form
        className="space-y-4 px-4 py-4"
        onChange={() => pairing.clear()}
        onSubmit={(event) => {
          event.preventDefault();
          const endpoint: HostEndpoint = kind === "wss" ? { kind, url: address.trim() } : { kind, alias: address.trim(), port: Number(port) };
          void perform(requestId => hostsApi.add({ name, endpoint, code, requestId }));
        }}
      >
        <h4 className="text-act-sm font-semibold text-text-main">添加服务器</h4>
        <label className={LABEL_CLASS}><span>名称</span><SettingsInput disabled={busy} width="full" value={name} onChange={(event) => setName(event.target.value)} required maxLength={128} placeholder="我的云端 Agent" /></label>
        <div className={LABEL_CLASS}>
          <span>连接方式</span>
          <Select ariaLabel="连接方式" disabled={busy} className="w-full" value={kind} onValueChange={(next) => { setKind(next as "wss" | "ssh"); setAddress(""); }} options={[{ value: "wss", label: "WSS" }, { value: "ssh", label: "SSH 隧道" }]} />
        </div>
        <label className={LABEL_CLASS}><span>{kind === "wss" ? "服务器地址" : "SSH 配置别名"}</span><SettingsInput disabled={busy} width="full" value={address} onChange={(event) => setAddress(event.target.value)} required placeholder={kind === "wss" ? "wss://agent.example.com/rpc" : "my-server"} /></label>
        {kind === "ssh" ? (
          <label className={LABEL_CLASS}><span>服务器上的 Host 端口</span><SettingsInput disabled={busy} width="full" type="number" min={1} max={65535} value={port} onChange={(event) => setPort(event.target.value)} required /></label>
        ) : null}
        <label className={LABEL_CLASS}><span>一次性配对码</span><SettingsInput disabled={busy} width="full" type="password" autoComplete="off" value={code} onChange={(event) => setCode(event.target.value)} required maxLength={128} /></label>
        {progress}
        {shownError ? <p role="alert" className="text-act-sm text-on-danger">{shownError}</p> : null}
        {added ? <ConnectedResult text={connectedSummary(added.name, addedView)} /> : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary" busy={busy} disabled={busy}>{busy ? waitingLabel : retry ? "重试" : "配对并连接"}</Button>
          {cancel}
          <Button variant="ghost" disabled={busy} onClick={() => { pairing.clear(); setMode("code"); setError(null); }}>使用连接码</Button>
        </div>
      </form>
    );
  }

  return (
    <form
      className="space-y-3 px-4 py-4"
      onChange={() => pairing.clear()}
      onSubmit={(event) => {
        event.preventDefault();
        if (!info) { setError(connectionError(new Error("Invalid connection code"))); return; }
        if (!overrideOk) return;
        void perform(requestId => hostsApi.addByCode({ code: extractConnectionCode(text), requestId, ...(override ? { address: override } : {}) }));
      }}
    >
      <h4 className="text-act-sm font-semibold text-text-main">添加服务器</h4>
      <label className={LABEL_CLASS}>
        <span>连接码</span>
        <SettingsInput
          disabled={busy} width="full" mono value={text} autoComplete="off" autoCapitalize="off"
          placeholder="actspace://192.168.1.20:4317/K7QD-M2XP"
          onChange={(event) => { setText(event.target.value); setPublicAddress(""); setAdded(null); setError(null); }}
        />
      </label>
      {info ? (
        <div className="flex flex-wrap gap-1.5" aria-label="解析结果">
          {info.kind === "ssh" ? (
            <span className={CHIP_CLASS}>SSH 隧道 <b className="font-mono font-medium text-text-main">{info.alias}:{info.port}</b></span>
          ) : (
            <span className={stillPrivate ? CHIP_WARN_CLASS : CHIP_CLASS}>地址 <b className={cn("font-mono font-medium", stillPrivate ? "text-on-warning" : "text-text-main")}>{info.address}</b>{info.privateAddress ? " · 内网" : ""}</span>
          )}
        </div>
      ) : null}
      {info?.kind === "direct" && info.privateAddress ? (
        <label className={LABEL_CLASS}>
          <span>公网地址</span>
          <SettingsInput disabled={busy} width="full" mono value={publicAddress} autoComplete="off" autoCapitalize="off" placeholder={info.host} invalid={!overrideOk} onChange={(event) => setPublicAddress(event.target.value)} />
        </label>
      ) : null}
      {progress}
      {shownError ? <p role="alert" className="text-act-sm text-on-danger">{shownError}</p> : null}
      {added ? <ConnectedResult text={connectedSummary(added.name, addedView)} /> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" busy={busy} disabled={busy || text.trim() === "" || !overrideOk}>{busy ? waitingLabel : retry ? "重试" : "连接"}</Button>
        {cancel}
        <span className="flex items-center gap-1 text-act-xs text-text-faint">
          <Button variant="ghost" size="xs" disabled={busy} onClick={() => openManual("wss")}>手动填写地址</Button>
          <span aria-hidden="true">·</span>
          <Button variant="ghost" size="xs" disabled={busy} onClick={() => openManual("ssh")}>通过 SSH 隧道</Button>
        </span>
      </div>
    </form>
  );
}

function ConnectedResult({ text }: { text: string }) {
  return (
    <div role="status" className="flex items-center gap-2 rounded-act-md bg-operational-soft px-3 py-2 text-act-sm text-operational">
      <Check size={14} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0">{text}</span>
    </div>
  );
}
