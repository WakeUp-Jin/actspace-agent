import { listSshHosts } from "./ssh-config";
import { RemoteArtifacts } from "./artifacts";
import { RemoteSessionRouter } from "./session-router";
import type { BrowserWindow } from "electron";
import { HOST_IPC } from "@actspace/shared/host-protocol";
import { RUNTIME_FIXED_RENDERER_CHANNELS } from "@actspace/shared/runtime-v2";
import { desktopBridgeContract as contract } from "@actspace/shared/desktop-bridge";
import type { RemoteHostRegistry } from "./registry";
import type { RemoteHandDirectory } from "./hand-directory";
import { HostModelChanges } from "./model-change";
import type { HostModelSources } from "./model-sources";
import { createIpcRegistrar } from "../ipc/registry";
/** 入参形状（含 `hosts.call` 的方法白名单）由 `ipc/guards.ts` 校验，这里只做转发。 */
export function registerRemoteHostIpc(registry: RemoteHostRegistry, hands: RemoteHandDirectory, models: HostModelSources, getWindow: () => BrowserWindow | null, activate: (sessionId: string | null) => Promise<void>): () => void {
  const ipc = createIpcRegistrar({ getWindow, untrustedMessage: "Untrusted Host IPC sender" });
  const artifacts = () => new RemoteArtifacts(new RemoteSessionRouter(registry), () => getWindow() ?? undefined);
  ipc.handle(contract.hosts.activate, sessionId => activate(sessionId));
  ipc.handle(contract.hosts.preview, ({ hostId, sessionId, artifactId }) => artifacts().safePreview({ hostId, sessionId }, artifactId));
  ipc.handle(contract.hosts.download, ({ hostId, sessionId, artifactId }) => artifacts().save({ hostId, sessionId }, artifactId));
  ipc.handle(contract.hosts.list, () => registry.list());
  ipc.handle(contract.hosts.addByCode, ({ code, requestId, address, sshAlias }) => registry.addByCode(code, requestId || undefined, address || undefined, sshAlias || undefined));
  ipc.handle(contract.hosts.sshHosts, () => listSshHosts());
  ipc.handle(contract.hosts.handList, () => hands.views());
  ipc.handle(contract.hosts.setHandEnabled, ({ connectionId, enabled }) => registry.setHandEnabled(connectionId, enabled));
  ipc.handle(contract.hosts.cancelPairing, ({ requestId }) => registry.cancelPairing(requestId));
  ipc.handle(contract.hosts.remove, id => registry.remove(id));
  ipc.handle(contract.hosts.reconnect, id => registry.reconnect(id));
  ipc.handle(contract.hosts.call, ({ hostId, method, params }) => registry.call(hostId, method, params));
  const send = (channel: string, payload: unknown) => { const window = getWindow(); if (window && !window.isDestroyed()) window.webContents.send(channel, payload); };
  // The request carries the Key (manual) or names a local connection whose Key stays here; it is never logged or echoed back.
  const modelChanges = new HostModelChanges({ registry, hands, models, emit: progress => send(HOST_IPC.modelProgress, progress) });
  ipc.handle(contract.hosts.modelSources, () => models.list());
  ipc.handle(contract.hosts.setModel, request => modelChanges.run(request));
  const pairing = registry.subscribePairing(progress => send(HOST_IPC.pairingProgress, progress));
  const unsubscribe = registry.subscribe(() => send(HOST_IPC.changed, registry.list()));
  const handsChanged = hands.subscribe(() => send(RUNTIME_FIXED_RENDERER_CHANNELS.hostHandsChanged, hands.views()));
  const events = registry.subscribeEvents((hostId, event) => send(HOST_IPC.event, { hostId, event }));
  return () => { pairing(); unsubscribe(); handsChanged(); events(); ipc.dispose(); };
}
