import type { HandToolDescriptor } from "@actspace/shared/host-protocol";

export type RemoteHandPlatform = { readonly os: string; readonly arch: string };

/** One connected server as the proxy tools see it. The desktop main process builds it from its Host connection directory. */
export type RemoteHandServer = {
  readonly serverId: string;
  readonly serverName: string;
  /** Fixed at pairing; the tool name prefix. */
  readonly prefix: string;
  /** Connected right now. */
  readonly online: boolean;
  /** 「给本机会话使用」 switch. Off: no proxy tools. */
  readonly enabled: boolean;
  /**
   * Spaces in which this server is a member in hand mode (server Agent design 12). Its tools are registered when this is
   * non-empty even with the switch off, and only that Space's coordinator sees them then.
   */
  readonly handSpaces?: readonly string[];
  readonly platform: RemoteHandPlatform;
  readonly workspaceRoot: string;
  readonly sandbox: boolean;
  /** Digest of `tools`: unchanged digest means unchanged list. */
  readonly digest: string;
  readonly tools: readonly HandToolDescriptor[];
};

export type RemoteHandMethod = "hand.evaluate" | "hand.call" | "hand.cancel" | "hand.result";

export type RemoteHandPorts = {
  /** Servers that have the hand capability, online or not (a server that went offline stays here with `online: false`). */
  list(): readonly RemoteHandServer[];
  /** Fires when the list, a tool list, an online state or a switch changed. Returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
  /** Calls one `hand.*` method on a server. Rejects when the server is offline or the connection drops. */
  call(serverId: string, method: RemoteHandMethod, params: Readonly<Record<string, unknown>>): Promise<unknown>;
  readonly dispose?: () => Promise<void>;
};

/** Same shape as the other tool Host ports: `createPorts()` once per Harness; `available()` is the O(1) visibility predicate. */
export type HostPort = { readonly createPorts: () => RemoteHandPorts | Promise<RemoteHandPorts>; readonly available: () => boolean };
