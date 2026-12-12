// Compiled only by typecheck. A widened or lost signature must fail even when nobody calls it yet.
import type {
  ClientSettingsUpdate, HostCall, HostForwardParams, HostHello, HostMethod, HostMethodRegistration,
  HostNotification, HostParams, HostResult, HostSubscriptionKey, ServiceSettingsSnapshot,
} from "../src/host-protocol";
import type { DesktopBridgeContract, SpecOutput } from "../src/desktop-bridge";

type ExpectNever<T extends never> = T;
type Equal<X, Y> = [X, Y] extends [Y, X] ? true : false;
type Expect<T extends true> = T;
type Untyped<T> = [T] extends [never] ? true : unknown extends T ? true : false;
type BadParams<P> = Untyped<P> extends true ? true
  : P extends readonly unknown[] ? true
  : P extends object ? string extends keyof P ? unknown extends P[string] ? true : false : false
  : true;

export type AllNamed = ExpectNever<{
  [M in HostMethod]: true extends BadParams<HostParams<M>> ? M : never
}[HostMethod]>;
export type AllHaveResults = ExpectNever<{
  [M in HostMethod]: Untyped<HostResult<M>> extends true ? M : never
}[HostMethod]>;
export type WatchResult = Expect<Equal<HostResult<"agents.watch">, SpecOutput<DesktopBridgeContract["agents"]["watch"]>>>;
export type ForwardedResult = Expect<Equal<
  HostResult<"hosts.call", HostForwardParams<"settings.getV4">>, ServiceSettingsSnapshot
>>;
export type HelloResult = Expect<Equal<HostResult<"host.hello">, HostHello>>;

declare function call(value: HostCall): void;
declare function forward(value: HostParams<"hosts.call">): void;
declare function client(value: ClientSettingsUpdate): void;
declare function notify(value: HostNotification): void;
declare function track(value: HostSubscriptionKey): void;

call({ method: "agents.get", params: { agentId: "main" } });
call({ method: "agents.watch", params: { enabled: false } });
call({ method: "skills.install", params: { path: "/workspace/skill" } });
call({ method: "agents.list", params: {} });
call({ method: "sessions.create", params: { agentId: "main" } });
call({ method: "tasks.command", params: { sessionId: "s", op: "configure", configuration: { model: null } } });
call({ method: "recovery.disable", params: { expectedRevision: "r", pluginId: "p" } });
call({ method: "subscriptions.deleteChannel", params: { channelId: "c", expectedRevision: "r" } });
call({ method: "settings.updateV4", params: { expectedRevision: "r", namespace: "tools", patch: { customPluginsDisabled: true } } });
client({ expectedRevision: "r", namespace: "general", patch: { simplifyThinking: true } });
forward({ hostId: "h", method: "agents.get", params: { agentId: "a" } });
forward({ hostId: "h", method: "sessions.unobserve", params: { subscriptionId: "s", generation: 2 } });
track({ connectionId: "desktop", subscriptionId: "1", generation: 2 });
notify({ subscriptionId: "1", generation: 2, epoch: "mac", sourceHostId: "h", sourceEpoch: "remote", cursor: 5, value: { kind: "session-changed" } });

// @ts-expect-error retired operation
call({ method: "host.setModel", params: {} });
// @ts-expect-error hello must also negotiate program version and capabilities
call({ method: "host.hello", params: { protocol: "actspace-host/2" } });
// @ts-expect-error scalar must be named
call({ method: "agents.watch", params: true });
// @ts-expect-error wrong id
call({ method: "agents.get", params: { spaceId: "s" } });
// @ts-expect-error no fields on empty input
call({ method: "settings.getV4", params: { version: 4 } });
// @ts-expect-error one recovery target
call({ method: "recovery.disable", params: { expectedRevision: "r", pluginId: "p", bundle: "b" } });
// @ts-expect-error cannot write configuration without a revision
call({ method: "subscriptions.deleteChannel", params: { channelId: "c" } });
// @ts-expect-error service cannot write client preferences
call({ method: "settings.updateV4", params: { expectedRevision: "r", namespace: "general", patch: { simplifyThinking: true } } });
// @ts-expect-error client cannot write tool switches
client({ expectedRevision: "r", namespace: "tools", patch: { customPluginsDisabled: true } });
// @ts-expect-error no recursive proxy
forward({ hostId: "h", method: "hosts.call", params: {} });
// @ts-expect-error forwarded params must match the target
forward({ hostId: "h", method: "agents.get", params: { spaceId: "s" } });
// @ts-expect-error deleting the wrong generation would cancel a newer subscription
forward({ hostId: "h", method: "sessions.unobserve", params: { subscriptionId: "s" } });
// @ts-expect-error a server-side key also needs a connection
track({ subscriptionId: "1", generation: 1 });
// @ts-expect-error entry epoch alone cannot identify the source
notify({ subscriptionId: "1", generation: 2, epoch: "mac", cursor: 5, value: { kind: "session-changed" } });
// @ts-expect-error the registered handler must implement the declared result
export const wrongHandler: HostMethodRegistration<"agents.get", object>["handle"] = () => "wrong";

export type BridgeResultIsTyped = Expect<Equal<Untyped<SpecOutput<DesktopBridgeContract["hosts"]["call"]>>, false>>;
export type ProxySnapshotHasOrigin = Expect<Equal<
  Pick<HostResult<"hosts.call", HostForwardParams<"sessions.observe">>, "sourceHostId" | "sourceEpoch" | "epoch" | "cursor" | "generation">,
  { sourceHostId: string; sourceEpoch: string; epoch: string; cursor: number; generation: number }
>>;

declare function saveChoice(data: import("../src/runtime-v2").CoreEventDataMap["session/model-set"]): void;
saveChoice({ selection: { connectionId: "c", model: "m", thinkingEnabled: false } });
saveChoice({ selection: null });
// @ts-expect-error the stored selection needs its resolved connection, even if the request only gave a model key
saveChoice({ selection: { model: "m", thinkingEnabled: false } });
call({ method: "agents.list", params: { scope: "published" } });
call({ method: "englishLearning.readSpeech", params: { clipId: "clip", offset: 0, length: 1024 } });
call({ method: "englishLearning.finishSpeech", params: { clipId: "clip", outcome: "played" } });
// @ts-expect-error no unbounded speech reads
call({ method: "englishLearning.readSpeech", params: { clipId: "clip" } });
// @ts-expect-error lock replacement can only go through the local admin channel
call({ method: "host.shutdown", params: { reason: "replace", epoch: "e" } });
// @ts-expect-error the connection change does not request a server restart
export const obsoleteStage: HostResult<"modelConnections.applyRemote">["stage"] = "restart";
// @ts-expect-error recovery methods must be authenticated
export const unauthenticated: HostMethodRegistration<"recovery.rollback", object>["callers"] = ["anonymous"];
// @ts-expect-error the return channel is task-scoped
export const unscopedDeskCall: import("../src/host-protocol").DeskCall = { callId: "c", sessionId: "s", method: "space.board", params: {}, createdAt: "", expiresAt: "" };
