import { useState } from "react";
import { Check } from "lucide-react";
import type { HostEndpoint } from "@actspace/shared/host-protocol";
import type { RemoteHandView } from "@actspace/shared";
import { hostsApi } from "../../../api/hosts";
import { Button } from "../../ui/Button";
import { Select } from "../../ui/Select";
import { SettingsInput } from "../SettingsPrimitives";
import { connectedSummary, connectionCodeAddress, connectionError, extractConnectionCode } from "./host-copy";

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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const parsedAddress = connectionCodeAddress(text);

  const perform = async (operation: () => Promise<AddedServer | null>) => {
    setBusy(true); setError(null);
    try {
      const result = await operation();
      await onAdded();
      setAdded(result);
    } catch (failure) { setError(connectionError(failure)); }
    finally { setBusy(false); }
  };
  const openManual = (nextKind: "wss" | "ssh") => { setMode("manual"); setKind(nextKind); setAddress(""); setError(null); setAdded(null); };
  const shownError = error ?? (listError ? connectionError(listError) : null);
  const addedView = added ? viewOf(added.connectionId) : undefined;

  if (mode === "manual") {
    return (
      <form
        className="space-y-4 px-4 py-4"
        onSubmit={(event) => {
          event.preventDefault();
          const endpoint: HostEndpoint = kind === "wss" ? { kind, url: address.trim() } : { kind, alias: address.trim(), port: Number(port) };
          void perform(async () => {
            const connection = await hostsApi.add({ name, endpoint, code });
            setCode(""); setName(""); setAddress("");
            return connection ? { connectionId: connection.id, name: connection.name } : null;
          });
        }}
      >
        <h4 className="text-act-sm font-semibold text-text-main">添加服务器</h4>
        <label className={LABEL_CLASS}><span>名称</span><SettingsInput width="full" value={name} onChange={(event) => setName(event.target.value)} required maxLength={128} placeholder="我的云端 Agent" /></label>
        <div className={LABEL_CLASS}>
          <span>连接方式</span>
          <Select ariaLabel="连接方式" className="w-full" value={kind} onValueChange={(next) => { setKind(next as "wss" | "ssh"); setAddress(""); }} options={[{ value: "wss", label: "WSS" }, { value: "ssh", label: "SSH 隧道" }]} />
        </div>
        <label className={LABEL_CLASS}><span>{kind === "wss" ? "服务器地址" : "SSH 配置别名"}</span><SettingsInput width="full" value={address} onChange={(event) => setAddress(event.target.value)} required placeholder={kind === "wss" ? "wss://agent.example.com/rpc" : "my-server"} /></label>
        {kind === "ssh" ? (
          <>
            <label className={LABEL_CLASS}><span>服务器上的 Host 端口</span><SettingsInput width="full" type="number" min={1} max={65535} value={port} onChange={(event) => setPort(event.target.value)} required /></label>
            <p className="text-act-xs text-text-muted">首次连接前需先在终端完成 SSH 验证</p>
          </>
        ) : null}
        <label className={LABEL_CLASS}><span>一次性配对码</span><SettingsInput width="full" type="password" autoComplete="off" value={code} onChange={(event) => setCode(event.target.value)} required maxLength={128} /></label>
        {shownError ? <p role="alert" className="text-act-sm text-on-danger">{shownError}</p> : null}
        {added ? <ConnectedResult text={connectedSummary(added.name, addedView)} /> : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary" busy={busy} disabled={busy}>{busy ? "正在连接…" : "配对并连接"}</Button>
          <Button variant="ghost" onClick={() => { setMode("code"); setError(null); }}>使用连接码</Button>
        </div>
      </form>
    );
  }

  return (
    <form
      className="space-y-3 px-4 py-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!parsedAddress) return;
        void perform(async () => {
          const connection = await hostsApi.addByCode({ code: extractConnectionCode(text) });
          setText("");
          return { connectionId: connection.id, name: connection.name };
        });
      }}
    >
      <h4 className="text-act-sm font-semibold text-text-main">添加服务器</h4>
      <label className={LABEL_CLASS}>
        <span>连接码</span>
        <SettingsInput
          width="full" mono value={text} autoComplete="off" autoCapitalize="off"
          placeholder="actspace://192.168.1.20:4317/K7QD-M2XP"
          onChange={(event) => { setText(event.target.value); setAdded(null); setError(null); }}
        />
      </label>
      {parsedAddress ? (
        <div className="flex flex-wrap gap-1.5" aria-label="解析结果">
          <span className="inline-flex items-center gap-1 rounded-act-xs bg-surface-subtle px-2 py-0.5 text-act-xs text-text-muted">地址 <b className="font-mono font-medium text-text-main">{parsedAddress}</b></span>
        </div>
      ) : null}
      {shownError ? <p role="alert" className="text-act-sm text-on-danger">{shownError}</p> : null}
      {added ? <ConnectedResult text={connectedSummary(added.name, addedView)} /> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" busy={busy} disabled={busy || !parsedAddress}>{busy ? "正在连接…" : "连接"}</Button>
        <span className="flex items-center gap-1 text-act-xs text-text-faint">
          <Button variant="ghost" size="xs" onClick={() => openManual("wss")}>手动填写地址</Button>
          <span aria-hidden="true">·</span>
          <Button variant="ghost" size="xs" onClick={() => openManual("ssh")}>通过 SSH 隧道</Button>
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
