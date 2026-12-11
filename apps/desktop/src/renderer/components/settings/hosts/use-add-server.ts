import { useEffect, useRef, useState } from "react";
import type { HostConnection } from "@actspace/shared/host-protocol";
import type { SshHostEntry } from "@actspace/shared";
import { hostsApi } from "../../../api/hosts";
import { useHostPairing } from "./use-host-pairing";
import {
  addressOverrideValid,
  buildAddByCodeInput,
  connectionError,
  deployHostOptions,
  describeConnectionCode,
  directAttemptAddress,
  extractConnectionCode,
  matchSshHost,
  type ConnectRoute,
  type ConnectionCodeInfo,
} from "./host-copy";

export type AddedServer = { readonly connectionId: string; readonly hostId: string; readonly name: string };

/**
 * 「添加服务器」②粘贴连接码的状态和提交逻辑：解析、连接方式、直连失败自动切 SSH、
 * 过期/已用过的重新粘贴。纯计算部分都在 `host-copy.ts` 里按输入/输出测，这里只管 React 状态。
 */
export function useAddServer({ sshHosts, onAdded }: {
  sshHosts: readonly SshHostEntry[];
  /** 连接成功后调用（刷新服务器 / 手列表）。 */
  onAdded: () => Promise<unknown>;
}) {
  const deployOptions = deployHostOptions(sshHosts);
  // 本机 SSH 主机列表是异步读到的，面板挂载时可能还是空：state 只存用户的选择，实际值按当前列表派生。
  const [deployChoice, setDeployChoice] = useState<string | null>(null);
  const deployHost = deployOptions.length === 0
    ? (deployChoice ?? "")
    : (deployChoice !== null && deployOptions.some((entry) => entry.alias === deployChoice) ? deployChoice : deployOptions[0]!.alias);
  const setDeployHost = setDeployChoice;
  const [text, setText] = useState("");
  const [override, setOverride] = useState("");
  const [route, setRoute] = useState<ConnectRoute>("direct");
  const [sshChoice, setSshChoice] = useState<string | null>(null);
  const [added, setAdded] = useState<AddedServer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pairing = useHostPairing();
  const { busy } = pairing;
  const inputRef = useRef<HTMLInputElement>(null);
  const autoSwitchedFor = useRef<string | null>(null);
  // 失败那次尝试用的连接方式：自动切到「走 SSH」后 route 变了，但失败仍然是直连的失败。
  const [attemptRoute, setAttemptRoute] = useState<ConnectRoute>("direct");

  const info = describeConnectionCode(text);
  // 走 SSH 用的主机：用户选过的；否则 SSH 码里的别名；直连码按主机地址匹配本机 SSH 主机（没有相同的取第一台）。
  const sshAlias = sshChoice ?? (info === null ? "" : info.kind === "ssh" ? info.alias : matchSshHost(sshHosts, info.host));
  const setSshAlias = setSshChoice;
  const bad = text.trim() !== "" && info === null;
  const overrideOk = addressOverrideValid(text, override);
  const needOverride = info?.kind === "direct" && info.privateAddress && route === "direct";

  const applyDefaults = (value: ConnectionCodeInfo | null) => {
    setSshChoice(null);
    setRoute(value?.kind === "ssh" ? "ssh" : "direct");
  };

  const onText = (next: string) => {
    setText(next); setOverride(""); setAdded(null); setError(null);
    pairing.clear();
    applyDefaults(describeConnectionCode(next));
  };

  const progress = pairing.progress;
  const portFail = progress?.state === "failed" && progress.stage === "connect" && attemptRoute === "direct";
  const expiredOrUsed = progress?.state === "failed" && progress.stage === "authenticate";

  // 直连在「连上服务器」这一步失败：按规则预选 SSH 主机并自动切过去；本机没有 SSH 主机时不切换。
  // 按 requestId 记一次，用户手动把连接方式切回「直连」后不会被这里再切回来。
  useEffect(() => {
    if (!progress || progress.state !== "failed" || progress.stage !== "connect") return;
    if (autoSwitchedFor.current === progress.requestId) return;
    autoSwitchedFor.current = progress.requestId;
    if (info?.kind === "direct" && sshHosts.length > 0) {
      setRoute("ssh");
      setSshChoice(null);
    }
  }, [progress, info, sshHosts]);

  const submit = () => {
    if (!info || !overrideOk || busy) return;
    setError(null);
    const code = extractConnectionCode(text);
    setAttemptRoute(route);
    void pairing.start(
      (requestId) => hostsApi.addByCode(buildAddByCodeInput({ code, requestId, info, route, sshAlias, override })),
      async (connection: HostConnection) => {
        pairing.clear();
        setAdded({ connectionId: connection.id, hostId: connection.hostId, name: connection.name });
        try { await onAdded(); } catch (failure) { setError(connectionError(failure)); }
      },
    );
  };

  /** 直连连不上时的「取消」：不是中止（已经失败），是收起失败块、把连接方式按码重新算一遍（撤销自动切换）。 */
  const cancelFail = () => { pairing.clear(); applyDefaults(info); };

  /** 过期 / 已用过时的「重新粘贴」：清空输入框、回到默认连接方式，并聚焦。 */
  const repaste = () => {
    pairing.clear();
    setText(""); setOverride(""); setAdded(null); setError(null);
    setRoute("direct"); setSshChoice(null);
    inputRef.current?.focus();
  };

  return {
    deployOptions, deployHost, setDeployHost,
    text, onText, override, setOverride, route, setRoute, sshAlias, setSshAlias,
    info, bad, overrideOk, needOverride, busy, pairing, progress, portFail, expiredOrUsed,
    added, error, inputRef, submit, cancelFail, repaste,
    directAddress: info?.kind === "direct" ? directAttemptAddress(info, override) : "",
  };
}
