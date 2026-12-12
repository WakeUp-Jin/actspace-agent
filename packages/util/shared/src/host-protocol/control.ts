import type { PluginListItem } from "../ipc/plugins";
import type { SettingsRevision } from "../settings";
import type { HOST_PROTOCOL, HOST_LIMITS, HostMethod } from "./index";

/** Advertise only installed capabilities. A missing method or version mismatch is not a retry signal. */
export type HostCapabilities = Readonly<Partial<Record<HostMethod, number>>>;
export type HostHelloParams = {
  /** Only services declare this. Resume must match the identity bound at pairing. */
  readonly serviceHostId?: string;
  readonly protocol: typeof HOST_PROTOCOL;
  readonly programVersion: string;
  readonly capabilities: HostCapabilities;
};
export type HostHello = HostHelloParams & {
  readonly hostId: string;
  readonly epoch: string;
  readonly state: "ready" | "draining" | "blocked";
  readonly limits: typeof HOST_LIMITS;
};

export type HostIdentity = { readonly hostId: string; readonly deviceId: string };
/** Direction describes the remote end of this authenticated connection. */
export type PeerIdentity = {
  readonly hostId: string;
  readonly pairingId: string;
  readonly direction: "initiator" | "acceptor";
};
export type PeerPolicy = {
  readonly calls: boolean;
  readonly tools: boolean;
  readonly permissionCeiling: import("../runtime-v2/permission").PermissionMode;
};
/** A device listing must never include a token or its hash. */
export type HostDevice = {
  readonly serviceHostId?: string;
  readonly id: string;
  readonly name: string;
  readonly createdAt: number;
  readonly lastUsedAt: number;
  readonly revoked: boolean;
};
export type HostExternalListener = {
  readonly enabled: boolean;
  readonly address: string;
  readonly port: number;
};
export type HostListenerSnapshot = HostExternalListener & { readonly revision: SettingsRevision };

/** Identifies a single lock acquisition, even across PID reuse. startedAt is the OS process start in Unix ms. */
export type HostLockOwner = {
  readonly dataRoot: string;
  readonly launch: "desktop" | "manual" | "systemd" | "command";
  readonly pid: number;
  readonly startedAt: number;
  readonly holderId: string;
};
/** Only local HostAdmin can request replacement. A live desktop IPC pipe vetoes it. */
export type HostReplacementRequest = {
  readonly command: "replace";
  readonly owner: HostLockOwner & { readonly launch: "desktop" | "manual" };
};
export type HostShutdownParams = { readonly reason: "quit"; readonly epoch: string };
export type HostRestartResult = { readonly accepted: true; readonly restart: "desktop" | "systemd" | "manual" };
export type HostRecoveryFailure = { readonly pluginId?: string; readonly message: string };
/** Available from the minimal composition even when business plugins failed to boot. */
export type HostRecoveryStatus = {
  readonly revision: SettingsRevision;
  readonly lastGoodRevision: SettingsRevision | null;
  readonly plugins: readonly PluginListItem[];
} & (
  | { readonly state: "blocked"; readonly failure: HostRecoveryFailure }
  | { readonly state: "ready" | "draining"; readonly failure: null }
);
export type HostDisableTarget =
  | { readonly pluginId: string; readonly bundle?: never }
  | { readonly bundle: string; readonly pluginId?: never };

/** Local Node IPC only. The startup token is never a CLI argument or a ready-message field. */
export type DesktopHostStart = { readonly kind: "start"; readonly token: string };
export type DesktopHostStartupResult =
  | { readonly kind: "failed"; readonly failure: HostRecoveryFailure }
  | {
      readonly kind: "listening";
      readonly state: "ready" | "blocked";
      readonly address: "127.0.0.1" | "::1";
      readonly port: number;
      readonly epoch: string;
      readonly owner: HostLockOwner & { readonly launch: "desktop" };
    };
