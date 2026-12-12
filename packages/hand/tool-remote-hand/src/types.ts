import type { HandToolDescriptor } from "@actspace/shared/host-protocol";

export type RemoteHandPlatform = { readonly os: string; readonly arch: string };

export type RemoteHandViewer = { readonly kind: "ordinary" } | { readonly kind: "coordinator"; readonly spaceId: string } | { readonly kind: "none" };

/** Snapshot of a service and the current pairing, supplied by the connection plugin. */
export type RemoteHandServer = {
  readonly serverId: string;
  readonly serverName: string;
  readonly pairingId: string;
  readonly shortId: string;
  /** The lender allows new requests. Existing calls can still settle when false. */
  readonly sharing: boolean;
  /** Connected right now. */
  readonly online: boolean;
  /** 「给本机会话使用」 switch. */
  readonly enabled: boolean;
  /** Only Spaces where the default member of this service is in hand mode. */
  readonly handSpaces?: readonly string[];
  readonly platform: RemoteHandPlatform;
  readonly workspaceRoot: string;
  readonly sandbox: boolean;
  /** Digest of `tools`: unchanged digest means unchanged list. */
  readonly digest: string;
  readonly tools: readonly HandToolDescriptor[];
};

export type RemoteHandMethod = "hand.evaluate" | "hand.call" | "hand.cancel" | "hand.result" | "hand.readOutput";

export type RemoteHandPorts = {
  /** Servers that have the hand capability, online or not (a server that went offline stays here with `online: false`). */
  list(): readonly RemoteHandServer[];
  /** Fires when the list, a tool list, an online state or a switch changed. Returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
  /** Calls one `hand.*` method on a server. Rejects when the server is offline or the connection drops. */
  call(pairingId: string, method: RemoteHandMethod, params: Readonly<Record<string, unknown>>): Promise<unknown>;
  readonly dispose?: () => Promise<void>;
};

/** Same shape as the other tool Host ports: `createPorts()` once per Harness; `available()` is the O(1) visibility predicate. */
export type HostPort = { readonly createPorts: () => RemoteHandPorts | Promise<RemoteHandPorts>; readonly available: () => boolean };
