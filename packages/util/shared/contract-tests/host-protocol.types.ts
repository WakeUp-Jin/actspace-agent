// Compiled only by typecheck. A widened or lost signature must fail even when nobody calls it yet.
import type {
  ClientSettingsUpdate, HostCall, HostForwardParams, HostHello, HostMethod, HostForwardResult, HostMethodRegistration,
  HostNotification, HostParams, HostResult, HostSubscriptionKey, ServiceSettingsSnapshot,
} from "../src/host-protocol";
import type { DesktopBridgeContract, SpecOutput } from "../src/desktop-bridge";

type ExpectNever<T extends never> = T;
type Equal<X, Y> = [X, Y] extends [Y, X] ? true : false;
type Expect<T extends true> = T;
export type PageHistory = Expect<Equal<HostResult<"sessions.page">["snapshot"]["historyGeneration"], number>>;
export type ObservationHistory = Expect<Equal<HostResult<"sessions.observe">["snapshot"]["observation"]["snapshot"]["historyGeneration"], number>>;
export type ToolHistory = Expect<Equal<HostResult<"sessions.tool">["snapshot"]["historyGeneration"], number>>;
export type SideChatHistory = Expect<Equal<HostResult<"sessions.openSideChat">["session"]["snapshot"]["historyGeneration"], number>>;
export type SnapshotHistory = Expect<Equal<HostResult<"sessions.create" | "sessions.fork" | "sessions.update">["historyGeneration"], number>>;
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
export type WatchResult = Expect<Equal<HostResult<"agents.watch">,
  import("../src").SpaceCallResult<import("../src/host-protocol").HostAgentRecord[]>>>;
export type WatchProjectionFitsBridge = Expect<HostResult<"agents.watch"> extends SpecOutput<DesktopBridgeContract["agents"]["watch"]> ? true : false>;
export type ForwardedResult = Expect<Equal<
  HostForwardResult<HostForwardParams<"settings.getV4">>, ServiceSettingsSnapshot
>>;
export type HelloResult = Expect<Equal<HostResult<"host.hello">, HostHello>>;
type Children = Extract<HostResult<"sessions.panel">, { panel: "subagents" }>;
export type PanelFacts = Expect<Equal<Pick<Children, "childFacts">, {
  readonly childFacts?: Readonly<Record<string, { readonly model?: string; readonly totalTokens?: number; readonly activity?: string }>>;
}>>;
export type ForwardedChildren = Expect<Equal<Extract<HostForwardResult<HostForwardParams<"sessions.panel">>, { panel: "subagents" }>, Children>>;
declare function acceptChildFacts(facts: Children["childFacts"]): void;
// @ts-expect-error Token counts must be numbers on the wire.
acceptChildFacts({ child: { totalTokens: "10" } });

declare function call(value: HostCall): void;
declare function forward(value: HostForwardParams): void;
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
client({ expectedRevision: "r", namespace: "general", patch: { simplifyThinking: true, spaceMessageFlow: "detailed" } });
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
  Pick<HostForwardResult<HostForwardParams<"sessions.observe">>, "sourceHostId" | "sourceEpoch" | "epoch" | "cursor" | "generation">,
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

// Round 2. The adapter can read the original, but may not hand an unverified artifact to tasks.submit.
call({ method: "artifacts.read", params: { sessionId: "s", artifactId: "a", offset: 0, length: 1 } });
// @ts-expect-error a raw artifact id does not grant upload access
call({ method: "tasks.submit", params: { sessionId: "s", submissionId: "edit", content: "again", artifactId: "a" } });
call({ method: "workspaces.readTextChunk", params: { relativePath: "note.txt", offset: 0, length: 256 } });
// @ts-expect-error plain-text copy always reads a bounded range
call({ method: "workspaces.readTextChunk", params: { relativePath: "note.txt" } });
// @ts-expect-error native actions cannot resolve a different machine's artifact path
forward({ hostId: "h", method: "artifacts.resolvePath", params: { sessionId: "s", artifactId: "a" } });
// @ts-expect-error a path is not a verified session artifact id
call({ method: "artifacts.resolvePath", params: { sessionId: "s", path: "image" } });

const target = { workspaceRoot: "/project", relativePath: "notes.md" };
call({ method: "workspaces.beginMarkdownWrite", params: { ...target, size: 1572864, sha256: "digest" } });
call({ method: "workspaces.writeMarkdownChunk", params: { writeId: "w", offset: 0, data: "YQ==", sha256: "digest" } });
call({ method: "workspaces.writeMarkdownFile", params: { ...target, writeId: "w" } });
call({ method: "workspaces.writeMarkdownFile", params: { ...target, content: "a" } });
// @ts-expect-error each chunk needs its own digest
call({ method: "workspaces.writeMarkdownChunk", params: { writeId: "w", offset: 0, data: "YQ==" } });
// @ts-expect-error ambiguous content
call({ method: "workspaces.writeMarkdownFile", params: { ...target, writeId: "w", content: "a" } });
// @ts-expect-error no body
call({ method: "workspaces.writeMarkdownFile", params: target });

call({ method: "sessions.create", params: { agentId: "agt_2" } });
// @ts-expect-error viewed panels use a Space-scoped view identity
call({ method: "spaces.markViewed", params: { spaceId: "s", sessionId: "session" } });
call({ method: "agents.list", params: { scope: "imported" } });
// @ts-expect-error no undeclared roster scope
call({ method: "agents.list", params: { scope: "network" } });
export type BusySessions = Expect<Equal<import("../src").AgentDeletePreview["busySessionIds"], readonly string[] | undefined>>;
export type RosterScopes = Expect<Equal<import("../src").RosterListOptions["scope"], "all" | "global" | "published" | "imported" | undefined>>;
export type DefaultAgent = Expect<Equal<typeof import("../src").DEFAULT_AGENT_ID, "agt_main">>;
declare const stored: import("../src").AgentRecord;
// @ts-expect-error stored records cannot be published without checking availability
export const unavailableList: HostResult<"agents.list"> = { ok: true, value: [stored] };
// @ts-expect-error every record in a roster update also needs a resolved status
export const unprojected: import("../src/host-protocol").HostAgentsPush = { type: "change", change: { type: "updated", agent: stored } };
export const detected: HostResult<"engines.detect"> = { available: true, runnable: true, memberTools: ["board_read"], approvals: false };
// @ts-expect-error installation status alone cannot establish the three capabilities
export const incomplete: HostResult<"engines.detect"> = { available: true };

// @ts-expect-error a member input needs an idempotency key
call({ method: "spaces.sendMember", params: { spaceId: "s", agentId: "a", input: "go" } });
// @ts-expect-error permission writes must identify the version observed by the panel
call({ method: "spaces.setMemberPermission", params: { spaceId: "s", agentId: "a", permissionMode: "default" } });
// @ts-expect-error old event shapes are no longer public
export const legacy: import("../src/host-protocol").HostEvent = { subscriptionId: "1", cursor: 1, epoch: "e", value: { kind: "session-changed" } };
// @ts-expect-error event values must be known topics
notify({ subscriptionId: "1", generation: 2, epoch: "h", sourceHostId: "h", sourceEpoch: "h", cursor: 1, value: { kind: "invalid" } });

type Ack = "usage.cancel" | "harnessStats.cancel" | "harnessEvolution.stop"
  | "hosts.cancelPairing" | "hosts.remove" | "hosts.reconnect" | "hosts.setHandEnabled";
export type NullAcks = ExpectNever<{ [M in Ack]: Equal<HostResult<M>, null> extends true ? never : M }[Ack]>;
export type NoVoidResults = ExpectNever<{ [M in HostMethod]: undefined extends HostResult<M> ? M : never }[HostMethod]>;
// @ts-expect-error JSON-RPC must serialize the result, including an empty acknowledgement
export const missingAck: HostResult<"hosts.reconnect"> = undefined;
// @ts-expect-error returning a cancellation ack for every method violates the target-specific result
export const badProxy: <P extends HostForwardParams>(p: P) => HostForwardResult<P> = () => null;
// @ts-expect-error the bridge handler must also return the requested method's result
export const badBridgeProxy: import("../src/desktop-bridge").HostCallHandler<object> = () => null;
declare const preload: import("../src/desktop-bridge").DesktopPreloadBridge;
const settings = preload.hosts.call({ hostId: "h", method: "settings.getV4", params: {} });
export type PreloadSettings = Expect<Equal<Awaited<typeof settings>, ServiceSettingsSnapshot>>;
// @ts-expect-error a settings reply is not a device list
export const wrongBridgeReturn: Promise<HostResult<"devices.list">> = settings;

type Approval = HostResult<"approvals.list">[number];
export const handPreview: Pick<Approval, "toolName" | "origin" | "handCommand" | "handIntent"> = {
  toolName: "remote_hand", origin: { serverId: "host-2", serverName: "EV2", tool: "bash" }, handCommand: "pwd", handIntent: "确认工作目录",
};
export type IntentIsOptionalText = Expect<Equal<Approval["handIntent"], string | undefined>>;
// @ts-expect-error display intent must be text
export const invalidIntent: Approval["handIntent"] = { intent: "pwd" };
export type PreviewIsOptionalText = Expect<Equal<Approval["handCommand"], string | undefined>>;
// @ts-expect-error the display command is text, never an argument object
export const invalidPreview: Approval["handCommand"] = { command: "pwd" };

type Hand = import("../src/host-protocol").HandCallResult;
// @ts-expect-error only JSON may cross the wire in an input schema
export const badSchema: import("../src/host-protocol").HandToolDescriptor["inputSchema"] = { callback: () => null };
// @ts-expect-error no executable input
export const badArguments: HostParams<"hand.call">["arguments"] = { callback: () => null };
// @ts-expect-error no Date objects in nested JSON
export const badOutput: Hand["modelOutput"][number] = { type: "json", value: { stamp: new Date() } };
// @ts-expect-error no BigInt in detail
export const badDetail: Hand["detail"] = [{ label: "x", value: 1n }];
// @ts-expect-error no type-erased renderer properties
export const badProps: NonNullable<Hand["renderer"]>["props"] = { fn: () => false };
