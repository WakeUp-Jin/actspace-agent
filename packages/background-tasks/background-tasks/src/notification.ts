import { resolveText } from "./texts.js";
import type { BackgroundTaskKind, BackgroundTaskRecord } from "./types.js";

/** What a notification names besides id and kind: the Bash log, or a subagent's description and transcript. */
export type NotifiedTask = Pick<BackgroundTaskRecord, "taskId" | "kind"> & { readonly outputPath?: string; readonly description?: string; readonly transcriptPath?: string };
type Terminal = { readonly status: string; readonly summary: string; readonly body: string; readonly note?: string };

/**
 * The model-facing completion message of a background task. Bash carries an output tail and its log path;
 * a subagent carries its transcript and closing message (agent-subagent-runtime.md「留痕与通知」).
 */
export function renderTaskNotification(task: NotifiedTask, terminal: Terminal, getText?: import("@actspace/shared").ContextTextGetter): string {
  const agent = task.kind === "agent";
  return [
    "<task_notification>",
    `<task_id>${escapeXml(task.taskId)}</task_id>`,
    `<kind>${task.kind}</kind>`,
    ...(agent && task.description !== undefined ? [`<description>${escapeXml(task.description)}</description>`] : []),
    `<status>${escapeXml(terminal.status)}</status>`,
    `<summary>${escapeXml(terminal.summary)}</summary>`,
    ...(task.outputPath ? [`<output_path>${escapeXml(task.outputPath)}</output_path>`] : []),
    ...(task.transcriptPath ? [`<transcript>${escapeXml(task.transcriptPath)}</transcript>`] : []),
    ...(agent ? closing(terminal, getText) : terminal.body ? ["<output_tail>", escapeXml(terminal.body), "</output_tail>"] : []),
    "</task_notification>",
  ].join("\n");
}

/** A subagent's closing message is kept as written; a lost or stopped one may have none. */
function closing(terminal: Terminal, getText?: import("@actspace/shared").ContextTextGetter): string[] {
  if (terminal.note) return [`<note>${escapeXml(terminal.note)}</note>`];
  if (terminal.status === "lost" || terminal.status === "stopped") return terminal.body ? ["<closing_message>", terminal.body, "</closing_message>"] : [];
  return ["<closing_message>", terminal.body || resolveText("message/background-task/no-closing-message", {}, getText), "</closing_message>"];
}

export function renderOutputMatchNotification(task: Pick<BackgroundTaskRecord, "taskId" | "kind">, summary: string, line: string, getText?: import("@actspace/shared").ContextTextGetter): string {
  return renderTaskNotification(task, { status: "output_match", summary, body: line }, getText);
}

export function renderLostNotification(task: NotifiedTask & { readonly description: string }, getText?: import("@actspace/shared").ContextTextGetter): string {
  return renderTaskNotification(task, { status: "lost", summary: lostSummary(task, getText), body: "" }, getText);
}

function lostSummary(task: { readonly taskId: string; readonly kind: BackgroundTaskKind; readonly description: string }, getText?: import("@actspace/shared").ContextTextGetter): string {
  return task.kind === "agent"
    ? resolveText("message/background-task/lost-agent", { taskId: task.taskId, description: task.description }, getText)
    : resolveText("message/background-task/lost-command", { kind: task.kind, description: task.description }, getText);
}

/** What the model reads at its next step after the user stopped a task from the app. */
export function userStoppedSummary(task: { readonly taskId: string; readonly kind: BackgroundTaskKind; readonly description: string }, getText?: import("@actspace/shared").ContextTextGetter): string {
  return task.kind === "agent"
    ? resolveText("message/background-task/user-stopped-agent", { taskId: task.taskId, description: task.description }, getText)
    : resolveText("message/background-task/user-stopped-command", { kind: task.kind, description: task.description }, getText);
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
