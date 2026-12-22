import type * as S from "../index";
import type * as R from "../runtime-v2";
import type { DirectBridgeMembers } from "../desktop-bridge/contract";
import type { InvokeSpec, SpecInput, SpecOutput } from "../desktop-bridge/types";
import type * as Agents from "./agents";
import type * as Calls from "./calls";
import { validMode } from "./calls";
import type * as Control from "./control";
import type * as Events from "./events";
import type * as Hand from "./hand";
import type { HostModelApplyProgress } from "./model";
import type * as Panels from "./panels";
import type * as Session from "./session";
import type * as Settings from "./settings";
import type * as Transfer from "./transfer";

/** Wire-only contracts: no Node, Electron, transport objects or credentials in projections. */
export const HOST_PROTOCOL = "actspace-host/2" as const;
export const HOST_LIMITS = Object.freeze({ frameBytes: 1024 * 1024, chunkBytes: 256 * 1024, fileBytes: 20 * 1024 * 1024, sessionImageBytes: 25 * 1024 * 1024, copyTextBytes: 2 * 1024 * 1024, messageBytes: 50 * 1024 * 1024, messageFiles: 10, concurrentRequests: 32 });
export type SessionRef = { readonly hostId: string; readonly sessionId: string };
export function sessionRefKey(ref: SessionRef): string { return JSON.stringify([ref.hostId, ref.sessionId]); }
export type HostConnectionState = "connecting" | "connected" | "offline" | "revoked" | "incompatible";
export type HostErrorKind = "UNAUTHENTICATED" | "REVOKED" | "INCOMPATIBLE_PROTOCOL" | "CONFLICT" | "MAINTENANCE" | "NOT_FOUND" | "LIMIT_EXCEEDED" | "RECOVERY_BLOCKED" | "MISSING_CAPABILITY" | "FORBIDDEN";
/** The Host knows upload order. Only the submitting client knows the draft's attachment ids. */
export type AttachmentRejection =
  | { readonly code: Exclude<S.ChatAttachmentIssue["code"], "total_text_too_large">; readonly index: number }
  | { readonly code: "total_text_too_large"; readonly counts: readonly number[] };

export function attachmentRejection(value: unknown): AttachmentRejection | undefined {
  if (!isRecord(value)) return undefined;
  const { code, index, counts } = value;
  if (code === "total_text_too_large") {
    if (Array.isArray(counts) && counts.length > 0 && counts.length <= HOST_LIMITS.messageFiles &&
        counts.every(n => Number.isSafeInteger(n) && n >= 0 && n <= HOST_LIMITS.fileBytes)) return { code, counts };
    return undefined;
  }
  if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0 || index >= HOST_LIMITS.messageFiles) return undefined;
  switch (code) {
    case "unsupported_format": case "not_file": case "unreadable": case "invalid_utf8":
    case "binary_content": case "text_too_large": case "image_too_large": return { code, index };
    default: return undefined;
  }
}
export class HostError extends Error {
  constructor(readonly kind: HostErrorKind, message: string, readonly retryable = false, readonly attachment?: AttachmentRejection) { super(message); this.name = "HostError"; }
}
/**
 * The request cannot be run as sent: malformed JSON-RPC (-32600), an unknown method (-32601) or invalid
 * parameters (-32602). The message is written for the caller and goes back on the wire. Any other error
 * is a Host failure: the caller gets a fixed message and the detail stays on the Host.
 */
export class HostRequestError extends Error {
  constructor(message: string, readonly code: -32600 | -32601 | -32602 = -32602) { super(message); this.name = "HostRequestError"; }
}
export type RpcId = string | number | null;
export interface HostRequest { readonly targetHostId?: string; readonly forwarded?: true; readonly jsonrpc: "2.0"; readonly id: RpcId; readonly method: HostMethod; readonly params: Readonly<Record<string, unknown>> }
export function isRecord(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
export function hasHistoryGeneration(value: unknown): value is { readonly historyGeneration: number } {
  return isRecord(value) && typeof value.historyGeneration === "number" && Number.isSafeInteger(value.historyGeneration) && value.historyGeneration >= 0;
}
export function validSessionHistoryResult(method: HostMethod, result: unknown): boolean {
  switch (method) {
    case "sessions.create": case "sessions.fork": case "sessions.update": return hasHistoryGeneration(result);
    case "sessions.page": case "sessions.tool": return isRecord(result) && hasHistoryGeneration(result.snapshot);
    case "sessions.openSideChat": return isRecord(result) && isRecord(result.session) && hasHistoryGeneration(result.session.snapshot);
    case "sessions.observe": return isRecord(result) && isRecord(result.snapshot) && isRecord(result.snapshot.observation)
      && hasHistoryGeneration(result.snapshot.observation.snapshot);
    default: return true;
  }
}
export type SpacePanelMethod = "spaces.sendMember" | "spaces.stopMember" | "spaces.setMemberPermission" | "spaces.markViewed";
export function isSpacePanelInput<M extends SpacePanelMethod>(method: M, p: unknown): p is HostParams<M> {
  const id = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 256 && !v.includes("\0");
  if (!isRecord(p) || !id(p.spaceId)) return false;
  const only = (...names: string[]) => Object.keys(p).every(key => names.includes(key));
  if (method === "spaces.markViewed") return only("spaceId", "viewId") && id(p.viewId);
  if (!id(p.agentId)) return false;
  switch (method) {
    case "spaces.sendMember": return only("spaceId","agentId","input","requestId") && id(p.requestId)
      && typeof p.input === "string" && p.input.length <= 4096 && !p.input.includes("\0") && !!p.input.trim();
    case "spaces.stopMember": return only("spaceId","agentId","callId") && (p.callId === undefined || id(p.callId));
    case "spaces.setMemberPermission": return only("spaceId","agentId","permissionMode","version")
      && validMode(p.permissionMode) && Number.isSafeInteger(p.version) && Number(p.version) >= 0;
    default: return false;
  }
}
export function parseHostRequest(value: unknown): HostRequest {
  if (!isRecord(value) || value.jsonrpc !== "2.0" || !(value.id === null || typeof value.id === "string" || (typeof value.id === "number" && Number.isSafeInteger(value.id))) || typeof value.method !== "string") throw new HostRequestError("Invalid JSON-RPC request", -32600);
  if (!isHostMethod(value.method)) throw new HostRequestError("Unknown Host method", -32601);
  if (value.params !== undefined && !isRecord(value.params)) throw new HostRequestError("Host methods require named parameters");
  if ((value.forwarded !== undefined && value.forwarded !== true)
    || (value.targetHostId !== undefined && value.forwarded !== undefined)
    || ((value.targetHostId !== undefined || value.forwarded) && !isHostForwardMethod(value.method)))
    throw new HostRequestError("Invalid forwarding target");
  return { jsonrpc: "2.0", id: value.id, method: value.method, params: value.params ?? {},
    ...(value.targetHostId !== undefined ? { targetHostId: stringParam(value, "targetHostId", 256) } : {}),
    ...(value.forwarded ? { forwarded: true } : {}) };
}
export function stringParam(params: Readonly<Record<string, unknown>>, name: string, max = 4096): string {
  const value = params[name];
  if (typeof value !== "string" || !value.length || value.length > max || value.includes("\0")) throw new HostRequestError(`Invalid ${name}`);
  return value;
}
export function integerParam(params: Readonly<Record<string, unknown>>, name: string, max: number): number {
  const value = params[name];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > max) throw new HostRequestError(`Invalid ${name}`);
  return value;
}
export * from "./connections";
export * from "./events";
export * from "./hand";
export * from "./model";
export * from "./panels";
export * from "./pairing";
export * from "./agents";
export * from "./control";
export * from "./calls";
export * from "./session";
export * from "./settings";
export * from "./transfer";

/** The catalog defines the vocabulary. Only global plugins can register installed handlers. */
export type HostNoParams = Readonly<Record<string, never>>;
type Policy = {
  readonly scope: "service" | "session";
  readonly access: "read" | "write" | "command" | "forward";
  readonly revision: boolean;
};
const read = { scope: "service", access: "read", revision: false } as const;
const write = { scope: "service", access: "write", revision: false } as const;
const config = { ...write, revision: true } as const;
const sessionRead = { ...read, scope: "session" } as const;
const sessionWrite = { ...write, scope: "session" } as const;
const parentRead = { ...sessionRead, sessionField: "parentSessionId" } as const;
const parentWrite = { ...sessionWrite, sessionField: "parentSessionId" } as const;

declare const signature: unique symbol;
type Signature<P, R> = { readonly params: P; readonly result: R };
function rpc<P extends object, R>(policy: Policy): Policy & {
  readonly kind: "rpc";
  readonly [signature]?: Signature<P, R>;
} {
  return Object.freeze({ kind: "rpc", ...policy });
}

/** The identically named invoke supplies the types. field names a scalar's wire wrapper. */
function bridge<const T extends Policy, const K extends string | undefined = undefined>(policy: T, field?: K) {
  return Object.freeze({ kind: "bridge" as const, ...policy, field });
}

type Empty = HostNoParams;
type Sid = Session.HostSessionParams;
type Path = Transfer.HostPath;
type Version = Settings.ExpectedRevision;
type Identity = Control.HostIdentity;
type Observation<T> = Events.HostObservation<T>;

/** One key per method. A config write also requires the current service revision. */
export const HOST_METHOD_SPECS = Object.freeze({
  "host.hello": rpc<Control.HostHelloParams, Control.HostHello>(read),
  "auth.pair": rpc<{ code: string; name: string }, Identity & { token: string }>(write),
  "auth.resume": rpc<{ token: string }, Identity>(read),
  "auth.local": rpc<{ token: string }, Identity>(read),
  "host.describe": rpc<Empty, Hand.HostDescribeResult>(read),
  "host.observe": rpc<Empty, Observation<Events.HostObserveSnapshot>>(read),
  "host.unobserve": rpc<Events.HostUnobserveParams, null>(read),
  "host.shutdown": rpc<Control.HostShutdownParams, { accepted: true }>(write),
  "host.restart": rpc<{ epoch: string }, Control.HostRestartResult>(write),
  "recovery.status": rpc<Empty, Control.HostRecoveryStatus>(read),
  "recovery.disable": rpc<Version & Control.HostDisableTarget, Control.HostRecoveryStatus>(config),
  "recovery.rollback": rpc<Version, Control.HostRecoveryStatus>(config),
  "devices.pairCode": rpc<Empty, { code: string; expiresAt: number }>(write),
  "devices.list": rpc<Empty, readonly Control.HostDevice[]>(read),
  "devices.revoke": rpc<{ deviceId: string }, null>(write),
  "settings.getListener": rpc<Empty, Control.HostListenerSnapshot>(read),
  "settings.updateListener": rpc<Version & Partial<Control.HostExternalListener>, Control.HostListenerSnapshot>(config),

  "sessions.list": rpc<Empty, readonly R.RuntimeSessionListItem[]>(read),
  "sessions.browse": rpc<Omit<S.SessionListPageInput, "hostId">, S.SessionListPage>(read),
  "sessions.create": rpc<Session.HostSessionCreateParams, Session.HostSessionSnapshot>(write),
  "sessions.fork": rpc<Session.HostSessionForkParams, Session.HostSessionSnapshot>(sessionWrite),
  "sessions.update": rpc<Session.HostSessionUpdateParams, Session.HostSessionSnapshot>(sessionWrite),
  "sessions.revokeGrant": rpc<Sid & { grantId: string }, { ok: true }>(sessionWrite),
  "sessions.page": rpc<R.RuntimeSessionProjectionInput, Session.HostSessionPage>(sessionRead),
  "sessions.tool": rpc<Sid & { callId: string }, Session.HostToolDetail>(sessionRead),
  "sessions.observe": rpc<Sid, Observation<Events.SessionObserveSnapshot>>(sessionRead),
  "sessions.unobserve": rpc<Events.HostUnobserveParams, null>(read),
  "sessions.output": rpc<Sid & { runId: string; afterRevision: number }, R.LiveOutputPage>(sessionRead),
  "sessions.panel": rpc<Panels.SessionPanelParams, Panels.SessionPanelResult>(sessionRead),
  "sessions.archiveMany": bridge(write),
  "sessions.setWorkspace": bridge(sessionWrite),
  "sessions.openSideChat": bridge(parentWrite),
  "sessions.listSideChats": bridge(parentRead),
  "sessions.getPreview": bridge(sessionRead),
  "sessions.interruptSubagent": bridge(sessionWrite),
  "sessions.subagentRecordPath": rpc<Sid & { agentId: string }, Path>(sessionRead),
  "sessions.describeContextPanel": bridge(sessionRead),
  "sessions.listContextPaths": bridge(sessionRead),
  "sessions.listContextEntries": bridge(sessionRead),
  "sessions.readContextEntry": bridge(sessionRead),

  "tasks.submit": rpc<Session.HostTaskSubmitParams, R.TaskReceipt>(sessionWrite),
  "tasks.lookup": rpc<Sid & { submissionId: string }, { task: R.TaskRecord | null; revision: number }>(sessionRead),
  "tasks.command": rpc<Session.HostTaskCommand, R.TaskCommandResult>({ ...sessionWrite, access: "command" }),
  "tasks.readBackgroundOutput": bridge(sessionRead),
  "tasks.stopBackground": bridge(sessionWrite),
  "approvals.list": rpc<{ sessionId?: string }, readonly R.ApprovalRequest[]>(read),
  "approvals.decide": rpc<Session.HostApprovalDecideParams, Calls.ApprovalReceipt | null>(write),

  "files.reference": rpc<Sid & Path, Transfer.HostArtifactInfo>(sessionWrite),
  "uploads.begin": rpc<Sid & Transfer.HostFileInfo, Transfer.HostUpload>(sessionWrite),
  "uploads.status": rpc<Transfer.HostUploadParams, Transfer.HostUpload>(sessionRead),
  "uploads.write": rpc<Transfer.HostUploadWriteParams, Transfer.HostUpload>(sessionWrite),
  "uploads.finish": rpc<Transfer.HostUploadParams, Transfer.HostUpload>(sessionWrite),
  "uploads.abort": rpc<Transfer.HostUploadParams, null>(sessionWrite),
  "artifacts.resolvePath": rpc<Transfer.HostArtifactParams, Path>(sessionRead),
  "artifacts.describe": rpc<Transfer.HostArtifactParams, Transfer.HostArtifactInfo>(sessionRead),
  "artifacts.read": rpc<Transfer.HostArtifactParams & Transfer.HostReadRange, Transfer.HostChunk>(sessionRead),
  "payloads.read": rpc<{ payloadId: string; part: number }, Transfer.HostPayloadPart>(read),

  "hand.tools": rpc<Empty, Hand.HandToolsResult>(read),
  "hand.evaluate": rpc<Hand.HandEvaluateParams, Hand.HandEvaluateResult>(read),
  "hand.call": rpc<Hand.HandCallParams, Hand.HandCallResponse>(write),
  "hand.readOutput": rpc<Hand.HandReadOutputParams, Hand.HandReadOutputResult>(read),
  "hand.cancel": rpc<Hand.HandCancelParams, Hand.HandCancelResult>(write),
  "hand.result": rpc<Hand.HandResultParams, Hand.HandResultResponse>(read),

  "workspaces.list": bridge(read),
  "workspaces.register": rpc<{ workspaceRoot: string }, { workspaceRoot: string }>(write),
  "workspaces.resolvePath": rpc<S.WorkspaceIdInput | Pick<S.WorkspaceOpenInput, "workspaceRoot" | "relativePath">, Path>(read),
  "workspaces.setVisibility": bridge(write),
  "workspaces.getGitContext": bridge(read),
  "workspaces.createFolder": bridge(write),
  "workspaces.listMarkdownFiles": bridge(read),
  "workspaces.readFile": bridge(read),
  "workspaces.statFile": bridge(read),
  "workspaces.readTextChunk": rpc<Transfer.HostTextChunkParams, Transfer.HostChunk>(read),
  "workspaces.beginMarkdownWrite": rpc<Transfer.HostMarkdownBegin, Transfer.HostMarkdownProgress>(write),
  "workspaces.writeMarkdownChunk": rpc<Transfer.HostMarkdownChunk, Transfer.HostMarkdownProgress>(write),
  "workspaces.abortMarkdownWrite": rpc<Transfer.HostMarkdownWriteId, null>(write),
  "workspaces.writeMarkdownFile": rpc<Transfer.HostMarkdownSave, S.WorkspaceWriteMarkdownFileResult>(write),
  "workspaces.getEnvironment": bridge(read),
  "workspaces.createBranch": bridge(write),
  "workspaces.switchBranch": bridge(write),
  "workspaces.commit": bridge(write),
  "workspaces.push": bridge(write),
  "workspaces.commitAndPush": bridge(write),
  "review.getSnapshot": bridge(read),
  "review.refreshSnapshot": bridge(write),
  "review.getFileDiffs": bridge(read),
  "review.getFileContents": bridge(read),
  "review.listBranches": bridge(read),
  "review.listCommits": bridge(read),

  "usage.getStatus": bridge(read),
  "usage.cancel": bridge(write),
  "usage.getActivity": bridge(read),
  "harnessStats.query": bridge(read),
  "harnessStats.getStatus": bridge(read),
  "harnessStats.cancel": bridge(write),
  "harnessEvolution.overview": bridge(read),
  "harnessEvolution.listEdits": bridge(read),
  "harnessEvolution.getEdit": bridge(read, "editId"),
  "harnessEvolution.decide": bridge(write),
  "harnessEvolution.retry": bridge(write, "editId"),
  "harnessEvolution.history": bridge(read),
  "harnessEvolution.runNow": bridge(write),
  "harnessEvolution.stop": bridge(write),
  "harnessEvolution.lastRunSession": bridge(read),
  "harnessEvolution.getSettings": bridge(read),
  "harnessEvolution.setSettings": bridge(config),
  "harnessEvolution.checkEnvironment": bridge(read),
  "harnessEvolution.installHarbor": bridge(write),
  "harnessEvolution.connectEvaluationProvider": bridge(write),
  "harnessEvolution.disconnectEvaluationProvider": bridge(write),

  "agents.list": rpc<S.RosterListOptions, S.SpaceCallResult<Agents.HostAgentRecord[]>>(read),
  "agents.get": bridge(read, "agentId"),
  "agents.detail": bridge(read, "agentId"),
  "agents.create": bridge(write),
  "agents.update": bridge(config),
  "agents.promote": bridge(write),
  "agents.previewDelete": bridge(read, "agentId"),
  "agents.delete": bridge(write, "agentId"),
  "agents.watch": bridge(read, "enabled"),
  "engines.detect": rpc<{ engine: S.AgentEngine }, Agents.HostEngineDetection>(read),
  "engines.models": bridge(read),
  "spaces.list": bridge(read),
  "spaces.get": bridge(read, "spaceId"),
  "spaces.create": bridge(write),
  "spaces.update": bridge(write),
  "spaces.addMember": bridge(write),
  "spaces.setServerMode": bridge(write),
  "spaces.sendMember": bridge(write),
  "spaces.stopMember": bridge(write),
  "spaces.setMemberPermission": bridge(write),
  "spaces.removeMember": bridge(write),
  "spaces.previewArchive": bridge(read, "spaceId"),
  "spaces.archive": bridge(write, "spaceId"),
  "spaces.restore": bridge(write, "spaceId"),
  "spaces.previewDelete": bridge(read, "spaceId"),
  "spaces.delete": bridge(write, "spaceId"),
  "spaces.messages": bridge(read),
  "spaces.library": bridge(read, "spaceId"),
  "spaces.stats": bridge(read, "spaceId"),
  "spaces.libraryFilePath": rpc<S.SpaceLibraryFileRequest, S.SpaceCallResult<Path>>(read),
  "spaces.markViewed": bridge(write),
  "spaces.dismissKeep": bridge(write),
  "spaces.board": bridge(read, "spaceId"),
  "spaces.watchList": bridge(read, "enabled"),
  "spaces.observe": bridge(read, "spaceId"),
  "spaces.unobserve": bridge(read, "spaceId"),

  "subscriptions.list": bridge(read, "spaceId"),
  "subscriptions.create": bridge(config),
  "subscriptions.update": bridge(config),
  "subscriptions.delete": bridge(config),
  "subscriptions.test": bridge(read),
  "subscriptions.sources": bridge(read),
  "subscriptions.listChannels": bridge(read),
  "subscriptions.saveChannel": bridge(config),
  "subscriptions.deleteChannel": bridge(config, "channelId"),
  "subscriptions.routeTargets": bridge(read),
  "subscriptions.listProposals": bridge(read, "spaceId"),
  "subscriptions.decideProposal": bridge(config),
  "subscriptions.retryReply": bridge(write),

  "settings.get": rpc<Empty, Settings.ServiceAppSettings>(read),
  "settings.update": rpc<S.SettingsUpdateInput & Version, Settings.ServiceAppSettings>(config),
  "settings.getV4": rpc<Empty, Settings.ServiceSettingsSnapshot>(read),
  "settings.updateV4": rpc<Settings.ServiceSettingsUpdate, Settings.ServiceSettingsUpdateResult>(config),
  "settings.readSystemPrompt": bridge(read),
  "settings.writeSystemPrompt": bridge(config),
  "settings.updateImageGeneration": bridge(config),
  "settings.getSearchUsage": bridge(read),
  "providers.setKey": bridge(config),
  "providers.clearKey": bridge(config),
  "models.listUsable": bridge(read),
  "modelConnections.list": bridge(read),
  "modelConnections.probe": bridge(read),
  "modelConnections.create": bridge(config),
  "modelConnections.update": bridge(config),
  "modelConnections.remove": bridge(config),
  "modelConnections.addModels": bridge(config),
  "modelConnections.updateModel": bridge(config),
  "modelConnections.removeModel": bridge(config),
  "modelConnections.preview": bridge(read),
  "modelConnections.updatePurposes": bridge(config),
  "modelConnections.getBalance": bridge(read),
  "modelConnections.applyRemote": rpc<S.HostSetModelRequest & Version, HostModelApplyProgress>(config),

  "englishLearning.getState": bridge(read),
  "englishLearning.setTarget": bridge(write),
  "englishLearning.stopSpeech": bridge(write),
  "englishLearning.previewSpeech": bridge(write),
  "englishLearning.readSpeech": rpc<{ clipId: string } & Transfer.HostReadRange, Transfer.HostChunk>(read),
  "englishLearning.finishSpeech": rpc<Transfer.SpeechPlaybackResult, S.EnglishLearningState>(write),
  "browserBridge.getStatus": bridge(read),
  "browserBridge.connect": bridge(write),
  "browserBridge.selectSourceExtension": rpc<Path, S.BrowserBridgeActionResult>(write),
  "browserBridge.switchToBundledExtension": bridge(write),
  "browserBridge.prepareUpdate": bridge(write),
  "browserBridge.disconnect": bridge(write),
  "browserBridge.selectInstance": bridge(write, "instanceId"),
  "browserBridge.extensionDirectory": rpc<Empty, Path>(read),
  "browserBridge.installFromRepo": bridge(write),
  "browserBridge.installNativeHost": bridge(write),
  "computerUse.permissions": bridge(write),
  "computerUse.resetApplications": bridge(write),
  "computerUse.applicationRequest": bridge(sessionRead),
  "computerUse.decideApplication": bridge(sessionWrite),
  "computerUse.getState": bridge(sessionRead),
  "computerUse.select": bridge(sessionWrite),
  "computerUse.pause": bridge(sessionWrite),
  "computerUse.resume": bridge(sessionWrite),
  "computerUse.stop": bridge(sessionWrite),
  "plugins.list": bridge(read),
  "plugins.getBundles": bridge(read),
  "plugins.setBundleEnabled": bridge(config),
  "pythonRuntime.getStatus": bridge(read),
  "pythonRuntime.installExtension": bridge(write),
  "skills.list": bridge(read),
  "skills.install": rpc<Path, S.SkillInstallResult>(write),
  "skills.uninstall": bridge(write),

  "hosts.list": bridge(read),
  "hosts.cancelPairing": bridge(write),
  "hosts.remove": bridge(config, "connectionId"),
  "hosts.reconnect": bridge(write, "connectionId"),
  "peer.request": rpc<Calls.PeerRequest, Calls.PeerResponse>(write),
  "peer.ready": rpc<Empty, null>(write),
  "peers.policy": rpc<{ pairingId: string }, Control.PeerPolicy>(read),
  "peers.setPolicy": rpc<Version & { pairingId: string; policy: Control.PeerPolicy }, Control.PeerPolicy>(config),
  "hosts.handList": bridge(read),
  "hosts.setHandEnabled": bridge(config),
  "hosts.addByCode": bridge(config),
  "hosts.sshHosts": bridge(read),
  "hosts.modelSources": bridge(read),
});

type Catalog = typeof HOST_METHOD_SPECS;
export type HostMethod = keyof Catalog;
export const HOST_METHODS: readonly HostMethod[] = Object.freeze(Object.keys(HOST_METHOD_SPECS) as HostMethod[]);

/** O(1) in both catalog size and session length. This only checks the name, not availability. */
export function isHostMethod(value: unknown): value is HostMethod {
  return typeof value === "string" && Object.hasOwn(HOST_METHOD_SPECS, value);
}

type InvokeAt<M> = M extends `${infer D extends keyof DirectBridgeMembers}.${infer K}`
  ? K extends keyof DirectBridgeMembers[D] ? DirectBridgeMembers[D][K] : never
  : never;
type WithRevision<P, T extends Policy> = T["revision"] extends true ? P & Version : P;
type Named<I, F> = [I] extends [void] ? Empty
  : F extends string ? { [K in F]: I }
  : [I] extends [object] ? I : never;

/** Preserve the renderer signatures. JSON-RPC requires a result field even for an empty acknowledgement. */
type BridgeResult<M, R> = [R] extends [void] ? null
  : M extends "sessions.openSideChat" ? R & { session: { readonly snapshot: Session.HostSessionSnapshot } }
  : M extends "agents.get" ? S.SpaceCallResult<Agents.HostAgentRecord | null>
  : M extends "agents.detail" ? S.SpaceCallResult<Agents.HostAgentDetail | null>
  : M extends "agents.watch" ? S.SpaceCallResult<Agents.HostAgentRecord[]>
  : R;
type DirectMethod = HostMethod;
type DirectContract<M extends DirectMethod, T extends Catalog[M] = Catalog[M]> =
  T extends { kind: "rpc" } ? T extends { [signature]?: infer Contract } ? Contract : never
  : T extends { kind: "bridge"; field?: infer F } ? InvokeAt<M> extends InvokeSpec<unknown, unknown>
    ? Signature<
        WithRevision<Named<SpecInput<InvokeAt<M>>, F>, T>,
        BridgeResult<M, SpecOutput<InvokeAt<M>>>
      >
    : never
  : never;
type DirectMethods = { [M in DirectMethod]: DirectContract<M> };

/** A user request can cross one service boundary. Connections, control and private callbacks stay local. */
const LOCAL_DOMAINS = ["computerUse", "peer", "peers", "hosts", "auth", "recovery", "devices"] as const;
const LOCAL_METHODS = [
  "settings.getListener", "settings.updateListener", "artifacts.resolvePath", "host.hello", "host.shutdown", "host.restart", "payloads.read", "modelConnections.applyRemote",
] as const satisfies readonly HostMethod[];
export type HostForwardMethod = Exclude<DirectMethod,
  | `${typeof LOCAL_DOMAINS[number]}.${string}` | typeof LOCAL_METHODS[number]
>;
/** Constant-sized policy check independent of any session data. */
export function isHostForwardMethod(value: unknown): value is HostForwardMethod {
  return isHostMethod(value) && !LOCAL_DOMAINS.some(domain => value.startsWith(`${domain}.`))
    && !LOCAL_METHODS.some(method => method === value);
}
export type HostForwardParams<M extends HostForwardMethod = HostForwardMethod> = {
  [K in M]: { readonly hostId: string; readonly method: K; readonly params:
    K extends "sessions.unobserve" | "host.unobserve"
      ? Events.HostUnobserveParams & { readonly generation: number }
      : DirectMethods[K]["params"] }
}[M];
export type HostForwardResult<M extends HostForwardMethod | HostForwardParams = HostForwardMethod> =
  M extends { method: infer K extends HostForwardMethod } ? DirectMethods[K]["result"]
    : M extends HostForwardMethod ? HostResult<M> : never;
export type HostMethodMap = DirectMethods;
export type HostParams<M extends HostMethod> = HostMethodMap[M]["params"];
export type HostResult<M extends HostMethod, _P extends HostParams<M> = HostParams<M>> = HostMethodMap[M]["result"];
/** Validated calls keep the method discriminant paired with its parameters. */
export type HostCall<M extends HostMethod = HostMethod> = {
  [K in M]: { readonly method: K; readonly params: HostParams<K> }
}[M];

/** One global registration per method. The host supplies context, authorization and session leases. */
export type HostMethodRegistration<M extends HostMethod, Context> = {
  readonly method: M;
  readonly capability: M;
  readonly version: number;
  readonly policy: Catalog[M];
  readonly callers: M extends "host.hello" | `auth.${string}` ? readonly ["anonymous"] : readonly ["device"];
  readonly parse: (params: HostRequest["params"]) => HostParams<M>;
  readonly handle: <P extends HostParams<M>>(params: P, context: Context) => HostResult<M, P> | Promise<HostResult<M, P>>;
};
