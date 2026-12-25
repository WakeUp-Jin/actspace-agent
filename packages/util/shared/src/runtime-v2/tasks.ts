import type { RuntimeJsonValue } from "./host-dto";
export type TaskState = "pending" | "claimed" | "completed" | "failed" | "cancelled" | "interrupted";
export type RunOutcome = "completed" | "failed" | "cancelled" | "interrupted";
export type HarnessIdentity = { readonly harnessId: string; readonly generationId: string; readonly revision: number; readonly commit?: string };
export type TaskRecord = {
  readonly taskId: string;
  readonly submissionId: string;
  readonly content: RuntimeJsonValue;
  /** Durable result of a scheduling operation; ordinary Run results live on RunRecord. */
  readonly result?: RuntimeJsonValue;
  readonly acceptedSeq: number;
  /** Selection at submission, so one claim can carry several different steered inputs. */
  readonly selectedSkillIds?: readonly string[];
  readonly state: TaskState;
  readonly targetRunId: string | null;
  readonly runId: string | null;
  readonly continuationOf: string | null;
};
export type RunRecord = {
  readonly runId: string;
  readonly taskId: string;
  readonly harness: HarnessIdentity;
  readonly configuration: RuntimeJsonValue;
  readonly state: "running" | RunOutcome;
  readonly result: RuntimeJsonValue;
};
export type TaskSnapshot = {
  readonly sessionId: string;
  /** Revisions are only comparable within the same Journal history. Omitted for the original history. */
  readonly historyGeneration?: number;
  readonly revision: number;
  readonly paused: boolean;
  readonly tasks: readonly TaskRecord[];
  readonly queue: readonly string[];
  readonly runs: readonly RunRecord[];
};
export function isOlderTaskSnapshot(next: TaskSnapshot, current: TaskSnapshot): boolean {
  const history = next.historyGeneration ?? 0;
  const previous = current.historyGeneration ?? 0;
  return history < previous || (history === previous && next.revision < current.revision);
}
/** A reconnect may miss both the terminal event and the rewind. An unconfirmed local send is never an old run. */
export function wasRunRemovedByRewind(runId: string, previous: TaskSnapshot | null | undefined, next: TaskSnapshot): boolean {
  return !!previous && (next.historyGeneration ?? 0) > (previous.historyGeneration ?? 0) &&
    previous.runs.some(run => run.runId === runId) && !next.runs.some(run => run.runId === runId);
}
export type TaskReceipt = {
  readonly task: TaskRecord;
  readonly revision: number;
  /** null for explicitly ephemeral sessions; never claim disk durability for them. */
  readonly durableSeq: number | null;
};

/** Persist this resolved selection on a user choice. null in session/model-set clears it. */
export type SessionModelSelection = {
  readonly connectionId: string;
  readonly model: string;
  readonly thinkingEnabled: boolean;
  /** Omitted follows the model. "default" suppresses a model-level Fast preference. */
  readonly speed?: import("../model-config").ModelSpeed;
  readonly reasoningEffort?: import("../model-config").ModelReasoningEffort;
};

export type TaskConfiguration = {
  readonly durationMs?: number;
  readonly deadline?: number;
  /** Omitted preserves the override. null follows the Agent again. */
  readonly model?: string | null;
  readonly connectionId?: string;
  readonly thinkingEnabled?: boolean;
  readonly speed?: import("../model-config").ModelSpeed;
  readonly reasoningEffort?: import("../model-config").ModelReasoningEffort;
  readonly selectedSkillIds?: readonly string[];
};
export type TaskCommand = { readonly sessionId: string } & (
  | { readonly op: "snapshot" }
  | { readonly op: "configure"; readonly configuration: TaskConfiguration }
  | { readonly op: "designate"; readonly taskId: string; readonly runId: string | null; readonly revision: number }
  | { readonly op: "cancel"; readonly taskId: string; readonly revision: number }
  | { readonly op: "move"; readonly taskId: string; readonly beforeTaskId: string; readonly revision: number }
  | { readonly op: "resume"; readonly revision: number }
  | { readonly op: "stop"; readonly runId: string }
);
export type TaskCommandResult = { readonly snapshot: TaskSnapshot; readonly error?: string };
export type SubmitTaskInput = {
  readonly sessionId: string; readonly submissionId: string; readonly userInput: string; readonly attachments?: import("../session").ComposerAttachment[]; readonly fileReferences?: import("../composer-content").FileReference[]; readonly responseAnnotations?: import("../composer-content").ResponseAnnotationReference[];
  /** Start over from this Turn: drop it and everything after it, then accept this prompt in its place. */
  readonly rewind?: TaskRewind;
  /** The Run id the client already shows this prompt under; the Host starts the task with it. */
  readonly agentRunId?: string;
};
export type RewindModelConfiguration = Pick<SessionModelSelection, "model" | "thinkingEnabled" | "speed" | "reasoningEffort">;
/** The edited Turn and the Journal revision visible when the editor opened. A missing generation means the original history only. */
export type TaskRewind = {
  /** Local editor only. Applied together with task acceptance, never before a refusal. */
  readonly configuration?: RewindModelConfiguration;
  readonly runId: string;
  readonly expectedThroughSeq: number;
  readonly expectedHistoryGeneration?: number;
};
/** Rewind refusals the client shows with its own wording (agent-edit-resend-rewind.md §3.7). */
export const REWIND_ERROR_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  SESSION_BUSY: "正在运行或有排队消息，结束后再编辑。",
  REWIND_CONFLICT: "这段对话有了新内容，看过最新内容后再编辑。",
  REWIND_TURN_NOT_FOUND: "这条提问不能再编辑。",
  REWIND_INHERITED: "这条提问不能再编辑。",
  REWIND_UNAVAILABLE: "这条提问不能再编辑。",
});
/** The client-facing message of a rewind refusal, or undefined for any other failure. */
export function rewindErrorMessage(error: unknown): string | undefined {
  const code = error && typeof error === "object" && "code" in error ? (error as { code?: unknown }).code : undefined;
  const fromMessage = error instanceof Error ? error.message : undefined;
  const key = typeof code === "string" && code in REWIND_ERROR_MESSAGES ? code : fromMessage && fromMessage in REWIND_ERROR_MESSAGES ? fromMessage : undefined;
  return key ? REWIND_ERROR_MESSAGES[key] : undefined;
}
export type TaskContentEnvelope = { readonly kind: "composer-task"; readonly original: RuntimeJsonValue; readonly prepared: RuntimeJsonValue };

/** A rejected preparation is distinct from an unacknowledged network submission. */
export type TaskSubmissionFailure = { readonly status: "submission-failed"; readonly acknowledgement: "rejected" | "unknown"; readonly message: string; readonly attachmentIssue?: import("../chat-attachments").ChatAttachmentIssue; readonly referenceIssue?: import("../composer-content").ComposerReferenceIssue };
export type TaskSubmissionResult = TaskReceipt | TaskSubmissionFailure;

/** One command interpretation for local, remote, queue and supplement admission. */
export function taskOperation(content: RuntimeJsonValue): "compact" | undefined {
  let text: unknown = content;
  if (content && typeof content === "object" && !Array.isArray(content) && "kind" in content && content.kind === "composer-task") {
    const original = "original" in content ? content.original : null;
    text = original && typeof original === "object" && !Array.isArray(original) && "userInput" in original ? original.userInput : undefined;
  }
  return typeof text === "string" && text.trim() === "/compact" ? "compact" : undefined;
}

/** Host-submitted task that opens a Run only to deliver pending background notifications. */
export const BACKGROUND_WAKE_KIND = "background-wake";
export type BackgroundWakeContent = { readonly kind: typeof BACKGROUND_WAKE_KIND };

export function isBackgroundWake(content: RuntimeJsonValue | undefined): boolean {
  return !!content && typeof content === "object" && !Array.isArray(content) && "kind" in content && content.kind === BACKGROUND_WAKE_KIND;
}

/** A background Bash command as the right-panel 「后台任务」 shows it. Background Agents live in the 子 Agent panel. */
export type BackgroundBashTaskView = {
  /** Older Bash records predate the interpreter discriminator. */
  readonly interpreter?: "bash" | "pwsh";
  readonly taskId: string;
  /** Tool call that started it; the chat's Bash row carries the same id. */
  readonly callId: string;
  readonly description: string;
  readonly command: string;
  readonly cwd: string;
  readonly sandboxed: boolean;
  readonly status: "running" | "completed" | "failed" | "stopped" | "lost";
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly exitCode?: number | null;
};
export type BackgroundTaskListInput = { readonly sessionId: string };
export type BackgroundTaskInput = { readonly sessionId: string; readonly taskId: string };
/** `text` is the redacted tail of the output; earlier output is replaced by a one-line marker. */
export type BackgroundTaskOutputView = { readonly task: BackgroundBashTaskView; readonly text: string };
