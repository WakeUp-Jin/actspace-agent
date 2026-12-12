import type {
  AgentLiveEvent, ApprovalDecision, ApprovalRequest, RuntimeSessionObservation, RuntimeSessionUpdate, TaskSnapshot,
} from "../runtime-v2";
import type { DesktopBridgeContract } from "../desktop-bridge/contract";
import type { SpecPayload } from "../desktop-bridge/types";
import type { DeskCall } from "./desk";
import type { HandToolsChangedEvent } from "./hand";
import type { HostModelApplyProgress } from "./model";
import type { HostHello } from "./control";
import type { ServiceSettingsChanged } from "./settings";
import type { SpeechClip } from "./transfer";

/** The client library receives unparsed JSON. Publishers use HostNotification, not this ingress type. */
export type HostEvent = {
  readonly subscriptionId: string;
  readonly epoch: string;
  readonly cursor: number;
  readonly value: unknown;
} & (
  | { readonly sourceHostId?: never; readonly sourceEpoch?: never; readonly generation?: never }
  | HostObservationPosition
);

/** One downstream connection can have multiple subscriptions to the same upstream. */
export type HostSubscriptionKey = {
  readonly connectionId: string;
  readonly subscriptionId: string;
  readonly generation: number;
};
/**
 * epoch identifies the entry service. cursor belongs to (sourceHostId, sourceEpoch);
 * gaps are legal. Replace generation on either reconnect, including reuse of an ID.
 * A direct subscription uses the local hostId/epoch as its source.
 */
export type HostObservationPosition = Omit<HostSubscriptionKey, "connectionId"> & {
  readonly epoch: string;
  readonly sourceHostId: string;
  readonly sourceEpoch: string;
  readonly cursor: number;
};
export type HostObservation<T> = HostObservationPosition & { readonly snapshot: T };
/** Unique direct subscription id. A forwarded unobserve must also name its generation. */
export type HostUnobserveParams = { readonly subscriptionId: string };
export type HostObserveSnapshot = {
  readonly approvals: readonly ApprovalRequest[];
  readonly state: HostHello["state"];
  readonly running: readonly string[];
};
export type SessionObserveSnapshot = {
  readonly observation: RuntimeSessionObservation;
  readonly tasks: TaskSnapshot;
  readonly approvals: readonly ApprovalRequest[];
  /** Replay sessions.output through this revision before releasing buffered deltas. */
  readonly output: { readonly runId: string; readonly revision: number } | null;
};

export type HostActivityEvent = { readonly kind: "activity"; readonly sessionId: string; readonly running: boolean };
export type DeskCallsEvent = { readonly kind: "desk-calls"; readonly calls: readonly DeskCall[] };
export type HostApprovalsEvent = {
  readonly kind: "approvals";
  readonly sessionId: string;
  readonly requests: readonly ApprovalRequest[];
  readonly settled?: { readonly request: ApprovalRequest; readonly decision: ApprovalDecision };
};
export type HostToolProgress = {
  readonly kind: "tool-progress";
  readonly sessionId: string;
  readonly agentRunId: string;
  readonly turnId: string;
  readonly stepId: string;
  readonly callId: string;
  readonly pluginId: string;
  readonly name: string;
  readonly message: string;
  readonly completed?: number;
  readonly total?: number;
};
export type SessionTopicEvent =
  | { readonly kind: "live"; readonly event: AgentLiveEvent | HostToolProgress }
  | { readonly kind: "tasks"; readonly snapshot: TaskSnapshot }
  | { readonly kind: "projection"; readonly update: RuntimeSessionUpdate }
  | HostApprovalsEvent
  | { readonly kind: "session-changed" }
  | HostResyncEvent;

export const HOST_BRIDGE_EVENTS = [
  "agentsChanged", "spacesChanged", "spaceChanged", "settingsChanged", "reviewChanged",
  "harnessEvolutionChanged", "englishLearningStateChanged", "hostsChanged", "hostPairingProgress",
  "hostModelProgress", "hostHandsChanged", "hostEvent", "hostUploadProgress",
] as const satisfies readonly (keyof DesktopBridgeContract["events"])[];
export type HostBridgeEventKind = typeof HOST_BRIDGE_EVENTS[number];
type DirectBridgeEvent = {
  [K in Exclude<HostBridgeEventKind, "hostEvent">]: {
    readonly kind: K;
    readonly payload: K extends "settingsChanged" ? ServiceSettingsChanged
      : K extends "hostModelProgress" ? HostModelApplyProgress
      : SpecPayload<DesktopBridgeContract["events"][K]>;
  }
}[Exclude<HostBridgeEventKind, "hostEvent">];

export type HostResyncEvent = { readonly kind: "resync-required"; readonly reason: "overflow" | "reconnected" };

type DirectHostEvent =
  | HostActivityEvent | HandToolsChangedEvent | DeskCallsEvent | HostApprovalsEvent | DirectBridgeEvent
  | { readonly kind: "state"; readonly state: HostHello["state"] }
  | { readonly kind: "sessions-changed" }
  | { readonly kind: "speechReady"; readonly payload: SpeechClip }
  | HostResyncEvent;

/** The forwarded event has its own position, independent of the host-topic subscription carrying it. */
export type ForwardedHostEvent = HostObservationPosition & { readonly value: DirectHostEvent | SessionTopicEvent };
export type HostForwardedEnvelope = { readonly hostId: string; readonly event: ForwardedHostEvent };
export type HostTopicEvent = DirectHostEvent | { readonly kind: "hostEvent"; readonly payload: HostForwardedEnvelope };
export type HostNotification = HostObservationPosition & { readonly value: HostTopicEvent | SessionTopicEvent };
