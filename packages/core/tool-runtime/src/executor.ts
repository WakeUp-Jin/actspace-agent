import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { ApprovalBroker } from "@actspace/approval";
import type { ToolFailure } from "./errors.js";

import type { ToolResource } from "./permission/types.js";
import type { PermissionMode } from "@actspace/shared/runtime-v2";
import type { HandOrigin, HandEvaluateResult, HandCallParams } from "@actspace/shared/host-protocol";

export type ToolArtifactRef = {
  readonly artifactId: string;
  readonly mediaType: string;
  readonly size: number;
  readonly sha256: string;
};

export type SessionArtifactResolver = (sessionId: string, artifactId: string, expectedImage?: import("@actspace/session-journal").ToolImageRecord) => Promise<{ readonly path: string; readonly mediaType: string }>;

export type ToolArtifactOwner = {
  readonly purpose?: "full-output";
  readonly sessionId: string;
  readonly callId: string;
  readonly pluginId: string;
  readonly name: string;
};

export type ToolModelOutputBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "json"; readonly value: RuntimeJsonValue }
  | { readonly type: "artifact"; readonly artifact: ToolArtifactRef; readonly label?: string };

export type ToolDetailBlock = {
  readonly label: string;
  readonly value: RuntimeJsonValue;
};

export type ToolRendererCandidate = {
  readonly id: string;
  readonly schemaVersion: number;
  readonly props: RuntimeJsonValue;
};

export type ToolBodyResult = {
  readonly status: "completed" | "failed";
  readonly modelOutput: readonly ToolModelOutputBlock[];
  readonly summary: string;
  readonly detail?: readonly ToolDetailBlock[];
  readonly artifacts?: readonly ToolArtifactRef[];
  readonly renderer?: ToolRendererCandidate;
  readonly failure?: Omit<ToolFailure, "phase">;
};

export interface ToolCapabilitySet {
  readonly ids: readonly string[];
  has(capabilityId: string): boolean;
  get<T>(capabilityId: string): T;
}

export type ToolProgressUpdate = {
  readonly message: string;
  readonly completed?: number;
  readonly total?: number;
  /** Optional live file-change counters used by write/edit previews. */
  readonly additions?: number;
  readonly deletions?: number;
};

export type HandReview = {
  readonly origin: HandOrigin;
  readonly evaluation: Extract<HandEvaluateResult, { decision: "ask" }>;
  readonly mode: PermissionMode;
};
export type HandApproval = Pick<HandCallParams, "decision" | "sessionGrant"> | ToolFailure | "mode-changed";
export type ToolExecutionContext = {
  readonly pluginId: string;
  readonly name: string;
  readonly callId: string;
  readonly sessionId: string;
  readonly workspaceRoot: string;
  readonly contextGeneration?: number;
  readonly permissionMode?: PermissionMode;
  /** Read again before dispatch, after approval or reconnect. */
  readonly remoteHandViewer?: () => { kind: "ordinary" } | { kind: "coordinator"; spaceId: string } | { kind: "none" };
  readonly currentPermissionMode?: () => PermissionMode;
  readonly reviewHand?: (review: HandReview) => Promise<HandApproval>;
  readonly admittedResources?: readonly ToolResource[];
  readonly agentRunId: string;
  readonly turnId: string;
  readonly stepId: string;
  readonly signal: AbortSignal;
  readonly capabilities: ToolCapabilitySet;
  readonly reportProgress: (update: ToolProgressUpdate) => void;
  /** Nested management approvals use the same Run budget pause as normal tool approvals. */
  readonly requestApproval?: ApprovalBroker["requestApproval"];
  readonly notifyAgent?: (content: RuntimeJsonValue) => Promise<void>;
  /** false in subagent Sessions: the tool must finish in the foreground instead of moving to the background. */
  readonly backgroundAllowed?: boolean;
  readonly createArtifact: (input: { readonly bytes: Uint8Array; readonly mediaType: string }) => Promise<ToolArtifactRef>;
  readonly defer: (finalizer: () => Promise<void>) => void;
};

export type ToolExecutor = {
  readonly concurrencySafe?: boolean;
  execute(args: Readonly<Record<string, RuntimeJsonValue>>, context: ToolExecutionContext): Promise<ToolBodyResult>;
};
