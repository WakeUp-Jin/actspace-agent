import { afterEach, expect, it, vi } from "vitest";
import { HOST_IPC } from "@actspace/shared/host-protocol";
import { RUNTIME_FIXED_RENDERER_CHANNELS } from "@actspace/shared/runtime-v2";
import { listSshHosts } from "../remote-hosts/ssh-config";
import { registerRemoteHostIpc } from "../remote-hosts/ipc";
import { trustedWindow } from "./ipc-sender-fixture";

const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => any>() }));
vi.mock("electron", () => ({ ipcMain: { handle: (channel: string, handler: (...args: any[]) => any) => handlers.set(channel, handler), removeHandler: (channel: string) => handlers.delete(channel) } }));
vi.mock("../remote-hosts/ssh-config", () => ({ listSshHosts: vi.fn(async () => [{ alias: "EV", hostName: "example.org" }]) }));
afterEach(() => handlers.clear());

it("applies the shared Host guards before forwarding to the registry", async () => {
  const { window, event } = trustedWindow();
  const registry = { subscribePairing: vi.fn(() => () => undefined), cancelPairing: vi.fn(async () => undefined), list: vi.fn(() => []), add: vi.fn(), remove: vi.fn(), reconnect: vi.fn(), call: vi.fn(async () => ({ ok: true })), subscribe: vi.fn(() => () => undefined), subscribeEvents: vi.fn(() => () => undefined), addByCode: vi.fn(async () => ({ id: "c1" })), setHandEnabled: vi.fn(async () => undefined) };
  const hands = { views: vi.fn(() => [{ connectionId: "c1" }]), subscribe: vi.fn(() => () => undefined) };
  const activate = vi.fn(async () => undefined);
  const dispose = registerRemoteHostIpc(registry as never, hands as never, { list: vi.fn(() => []), resolve: vi.fn(() => null) } as never, () => window as never, activate);

  await expect(handlers.get(HOST_IPC.call)!(event, { hostId: "h", method: "auth.pair", params: {} })).rejects.toThrow(`Invalid Host operation (${HOST_IPC.call})`);
  expect(handlers.has("host-connections:add")).toBe(false);
  await expect(handlers.get(HOST_IPC.activate)!(event, 1)).rejects.toThrow("Invalid Session identity");
  expect(registry.call).not.toHaveBeenCalled();
  expect(registry.add).not.toHaveBeenCalled();

  await expect(handlers.get(HOST_IPC.call)!(event, { hostId: "h", method: "host.describe", params: {} })).resolves.toEqual({ ok: true });
  expect(registry.call).toHaveBeenCalledWith("h", "host.describe", {});
  await handlers.get(HOST_IPC.activate)!(event, null);
  expect(activate).toHaveBeenCalledWith(null);
  await expect(handlers.get(HOST_IPC.list)!({ sender: {}, senderFrame: {} })).rejects.toThrow("Untrusted Host IPC sender");

  await expect(handlers.get(RUNTIME_FIXED_RENDERER_CHANNELS.addHostByCode)!(event, { code: 1 })).rejects.toThrow();
  await expect(handlers.get(RUNTIME_FIXED_RENDERER_CHANNELS.addHostByCode)!(event, { code: "actspace://h:1/K7QD-M2XP" })).resolves.toEqual({ id: "c1" });
  expect(registry.addByCode).toHaveBeenCalledWith("actspace://h:1/K7QD-M2XP", undefined, undefined, undefined);
  await handlers.get(RUNTIME_FIXED_RENDERER_CHANNELS.addHostByCode)!(event, { code: "actspace://10.0.0.5:1/K7QD-M2XP", requestId: "p1", address: "203.0.113.9" });
  expect(registry.addByCode).toHaveBeenLastCalledWith("actspace://10.0.0.5:1/K7QD-M2XP", "p1", "203.0.113.9", undefined);
  await handlers.get(RUNTIME_FIXED_RENDERER_CHANNELS.addHostByCode)!(event, { code: "x", sshAlias: "EV" });
  expect(registry.addByCode).toHaveBeenLastCalledWith("x", undefined, undefined, "EV");
  await handlers.get(RUNTIME_FIXED_RENDERER_CHANNELS.addHostByCode)!(event, { code: "x", sshAlias: "" });
  expect(registry.addByCode).toHaveBeenLastCalledWith("x", undefined, undefined, undefined);
  await expect(handlers.get(RUNTIME_FIXED_RENDERER_CHANNELS.addHostByCode)!(event, { code: "x", sshAlias: 1 })).rejects.toThrow("Invalid connection code");
  await expect(handlers.get(RUNTIME_FIXED_RENDERER_CHANNELS.sshHosts)!(event, {})).rejects.toThrow();
  expect(listSshHosts).not.toHaveBeenCalled();
  await expect(handlers.get(RUNTIME_FIXED_RENDERER_CHANNELS.sshHosts)!(event, undefined)).resolves.toEqual([{ alias: "EV", hostName: "example.org" }]);
  expect(listSshHosts).toHaveBeenCalledOnce();
  await expect(handlers.get(RUNTIME_FIXED_RENDERER_CHANNELS.setHostHandEnabled)!(event, { connectionId: "c1", enabled: "yes" })).rejects.toThrow();
  await handlers.get(RUNTIME_FIXED_RENDERER_CHANNELS.setHostHandEnabled)!(event, { connectionId: "c1", enabled: false });
  expect(registry.setHandEnabled).toHaveBeenCalledWith("c1", false);
  await expect(handlers.get(RUNTIME_FIXED_RENDERER_CHANNELS.listHostHands)!(event, undefined)).resolves.toEqual([{ connectionId: "c1" }]);

  await expect(handlers.get(HOST_IPC.cancelPairing)!(event, { requestId: 1 })).rejects.toThrow();
  await handlers.get(HOST_IPC.cancelPairing)!(event, { requestId: "pair-1" });
  expect(registry.cancelPairing).toHaveBeenCalledWith("pair-1");
  dispose();
  expect(handlers.size).toBe(0);
});
