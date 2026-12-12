import type { EventCodec, SessionEventCandidateV1 } from "@actspace/session-journal";
import { remoteSubmissionCodec, snapshotSessionJson } from "@actspace/session-journal";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { HarnessIdentity, RunOutcome } from "./contracts.js";

export const TASK_OWNER = "actspace.agent-service";
export const TASK_EVENT = `plugin/${TASK_OWNER}/task`;
export const RUN_EVENT = `plugin/${TASK_OWNER}/run`;
export const QUEUE_EVENT = `plugin/${TASK_OWNER}/queue`;
// A new required fact keeps historical designate/finish/recover replay unchanged.
export const QUEUE_RETURN_EVENT = `plugin/${TASK_OWNER}/queue-return`;
type Owned = { readonly sessionId: string };
export type TaskEvent = Owned & (
  | { readonly op: "accept"; readonly configuration?: RuntimeJsonValue; readonly taskId: string; readonly submissionId: string; readonly content: RuntimeJsonValue; readonly continuationOf: string | null }
  | { readonly op: "restart"; readonly taskId: string; readonly submissionId: string; readonly continuationOf: string; readonly runId: string; readonly messageId: string; readonly attempt: number; readonly observe: boolean }
  | { readonly op: "stop"; readonly taskId: string; readonly runId: string }
  | { readonly op: "designate"; readonly taskId: string; readonly runId: string | null }
  | { readonly op: "cancel"; readonly taskId: string }
  | { readonly op: "operation-start"; readonly taskId: string }
  | { readonly op: "operation-finish"; readonly taskId: string; readonly outcome: RunOutcome; readonly result?: RuntimeJsonValue }
  | { readonly op: "claim"; readonly taskId: string; readonly runId: string }
);
export type RunEvent = Owned & (
  | { readonly op: "start"; readonly runId: string; readonly taskId: string; readonly harness: HarnessIdentity; readonly configuration: RuntimeJsonValue }
  | { readonly op: "finish"; readonly runId: string; readonly outcome: RunOutcome; readonly result: RuntimeJsonValue }
);
export type QueueEvent = Owned & (
  | { readonly op: "pause" | "resume" | "recover" }
  | { readonly op: "move"; readonly taskId: string; readonly beforeTaskId: string }
);
export type QueueReturnEvent = Owned & {
  readonly op: "return-steering";
  readonly runId: string;
  readonly taskIds: readonly string[];
  readonly placement: "front";
};
export type SchedulingEvent = TaskEvent | RunEvent | QueueEvent | QueueReturnEvent;

/** Pure codec entry: no behavior, filesystem, Host or Loop activation. */
export const taskCodecs: readonly EventCodec[] = [remoteSubmissionCodec, ...[TASK_EVENT, RUN_EVENT, QUEUE_EVENT, QUEUE_RETURN_EVENT].map(type => ({
  type, ownerPluginId: TASK_OWNER, currentVersion: 1, criticality: "required" as const,
  validate: (value: RuntimeJsonValue) => validateSchedulingEvent(type, value),
}))];

export function eventCandidate(type: string, data: SchedulingEvent): SessionEventCandidateV1 {
  validateSchedulingEvent(type, data);
  return { type, eventVersion: 1, source: { ownerPluginId: TASK_OWNER }, data: snapshotSessionJson(data) as RuntimeJsonValue, surface: null };
}

export function validateSchedulingEvent(type: string, value: unknown): asserts value is SchedulingEvent {
  if (!record(value)) invalid();
  text(value.sessionId);
  const op = value.op;
  let keys: string[];
  if (type === TASK_EVENT) {
    text(value.taskId);
    if (op === "accept") {
      text(value.submissionId);
      if (value.continuationOf !== null) text(value.continuationOf);
      snapshotSessionJson(value.content);
      if (value.configuration !== undefined && !record(value.configuration)) invalid();
      keys = ["taskId", "submissionId", "content", "continuationOf", "configuration"];
    } else if (op === "restart") {
      text(value.runId); text(value.continuationOf); text(value.messageId);
      if (value.submissionId !== `restart:${value.runId}` || value.messageId !== `notice:${value.runId}`
        || typeof value.observe !== "boolean" || typeof value.attempt !== "number"
        || !Number.isInteger(value.attempt) || value.attempt < 1 || value.attempt > 3) invalid();
      keys = ["taskId", "submissionId", "continuationOf", "runId", "messageId", "attempt", "observe"];
    } else if (op === "stop") {
      text(value.runId);
      keys = ["taskId", "runId"];
    } else if (op === "designate" || op === "claim") {
      if (op === "claim" || value.runId !== null) text(value.runId);
      keys = ["taskId", "runId"];
    } else if (op === "cancel" || op === "operation-start") keys = ["taskId"];
    else if (op === "operation-finish") { if (!["completed", "failed", "cancelled"].includes(String(value.outcome))) invalid(); if (value.result !== undefined) snapshotSessionJson(value.result); keys = ["taskId", "outcome", "result"]; }
    else invalid();
  } else if (type === RUN_EVENT) {
    text(value.runId);
    if (op === "start") {
      text(value.taskId);
      if (!record(value.harness)) invalid();
      text(value.harness.harnessId); text(value.harness.generationId);
      if (!Number.isSafeInteger(value.harness.revision) || (value.harness.revision as number) < 1) invalid();
      if (Object.keys(value.harness).some(key => !["harnessId", "generationId", "revision", "commit"].includes(key))) invalid();
      if (value.harness.commit !== undefined) text(value.harness.commit);
      snapshotSessionJson(value.configuration);
      keys = ["runId", "taskId", "harness", "configuration"];
    } else if (op === "finish") {
      if (!["completed", "failed", "cancelled", "interrupted"].includes(String(value.outcome))) invalid();
      snapshotSessionJson(value.result);
      keys = ["runId", "outcome", "result"];
    } else invalid();
  } else if (type === QUEUE_EVENT) {
    if (op === "move") { text(value.taskId); text(value.beforeTaskId); keys = ["taskId", "beforeTaskId"]; }
    else if (op === "pause" || op === "resume" || op === "recover") keys = [];
    else invalid();
  } else if (type === QUEUE_RETURN_EVENT) {
    if (op !== "return-steering" || value.placement !== "front") invalid();
    text(value.runId);
    if (!Array.isArray(value.taskIds) || !value.taskIds.length) invalid();
    value.taskIds.forEach(text);
    if (new Set(value.taskIds).size !== value.taskIds.length) invalid();
    keys = ["runId", "taskIds", "placement"];
  } else invalid();
  const allowed = new Set(["op", "sessionId", ...keys]);
  if (Object.keys(value).some(key => !allowed.has(key))) invalid();
}
function record(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
function text(value: unknown): asserts value is string { if (typeof value !== "string" || !value.length) invalid(); }
function invalid(): never { throw new Error("Invalid agent-service scheduling event"); }
