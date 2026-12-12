import { BOARD_TASK_STATUSES } from "../space/board";
import type { SpaceParty } from "../space/message";
import { HOST_LIMITS, HostRequestError, isRecord, stringParam } from "./index";
import type {
  DeskCall, DeskCallMethod, DeskNoticeView, DeskOperation, DeskReplyParams, DeskResult, DeskTaskView,
} from "./desk";

function only(value: Record<string, unknown>, ...fields: string[]): boolean {
  return Object.keys(value).every(key => fields.includes(key));
}
function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && !value.includes("\0");
}
function status(value: unknown) {
  return BOARD_TASK_STATUSES.some(item => item === value);
}
function validParty(value: unknown): value is SpaceParty {
  if (!isRecord(value) || (value.name !== undefined && !text(value.name))) return false;
  switch (value.kind) {
    case "agent": return only(value, "kind", "agentId", "name") && text(value.agentId);
    case "external": return only(value, "kind", "source", "name") && text(value.source);
    case "coordinator": case "user": return only(value, "kind");
    default: return false;
  }
}
function task(value: unknown): value is DeskTaskView {
  return isRecord(value) && only(value, "id", "title", "detail", "assignee", "status", "note", "createdAt", "updatedAt")
    && text(value.id) && typeof value.title === "string" && typeof value.detail === "string"
    && isRecord(value.assignee) && only(value.assignee, "id", "name") && text(value.assignee.id) && text(value.assignee.name)
    && status(value.status) && (value.note === undefined || typeof value.note === "string")
    && text(value.createdAt) && text(value.updatedAt);
}
function notice(value: unknown): value is DeskNoticeView {
  return isRecord(value) && only(value, "id", "text", "author", "createdAt", "withdrawnAt")
    && text(value.id) && text(value.text) && text(value.author) && text(value.createdAt)
    && (value.withdrawnAt === undefined || text(value.withdrawnAt));
}

function validOperation(value: { method: unknown; params: unknown }): value is DeskOperation {
  const p = value.params;
  if (!isRecord(p)) return false;
  switch (value.method) {
    case "space.message":
      return only(p, "to", "text") && Array.isArray(p.to) && p.to.length > 0 && p.to.every(text) && text(p.text);
    case "space.board":
      return only(p, "section", "status", "assignee", "includeWithdrawn")
        && (p.section === undefined || p.section === "tasks" || p.section === "notices" || p.section === "all")
        && (p.status === undefined || status(p.status)) && (p.assignee === undefined || text(p.assignee))
        && (p.includeWithdrawn === undefined || typeof p.includeWithdrawn === "boolean");
    case "space.boardUpdate":
      switch (p.op) {
        case "update_task": return only(p, "op", "taskId", "status", "note") && text(p.taskId)
          && (p.status !== undefined || p.note !== undefined) && (p.status === undefined || status(p.status))
          && (p.note === undefined || typeof p.note === "string");
        case "post_notice": return only(p, "op", "text") && text(p.text);
        case "withdraw_notice": return only(p, "op", "noticeId") && text(p.noticeId);
        default: return false;
      }
    case "space.receiveFile":
      return only(p, "artifactId", "name", "size", "sha256", "description") && text(p.artifactId)
        && text(p.name) && p.name !== "." && p.name !== ".." && !/[\\/]/.test(p.name)
        && typeof p.size === "number" && Number.isSafeInteger(p.size) && p.size >= 0 && p.size <= HOST_LIMITS.fileBytes
        && text(p.sha256) && /^[a-f0-9]{64}$/i.test(p.sha256) && (p.description === undefined || typeof p.description === "string");
    default: return false;
  }
}
export function parseDeskOperation(method: unknown, params: unknown): DeskOperation {
  const operation = { method, params };
  if (!validOperation(operation)) throw new HostRequestError("Invalid desk operation");
  return operation;
}

function validResult(call: DeskCall, value: unknown): value is DeskResult<DeskCallMethod> {
  if (!isRecord(value)) return false;
  switch (call.method) {
    case "space.message":
      return only(value, "messageId", "at", "delivered") && text(value.messageId) && text(value.at)
        && Array.isArray(value.delivered) && value.delivered.every(validParty);
    case "space.board":
      return only(value, "version", "tasks", "notices") && typeof value.version === "number"
        && Number.isSafeInteger(value.version) && value.version >= 0
        && (call.params.section === "notices" ? value.tasks === undefined : Array.isArray(value.tasks) && value.tasks.every(task))
        && (call.params.section === "tasks" ? value.notices === undefined : Array.isArray(value.notices) && value.notices.every(notice));
    case "space.boardUpdate":
      switch (call.params.op) {
        case "update_task": return task(value) && value.id === call.params.taskId;
        case "withdraw_notice": return notice(value) && value.id === call.params.noticeId && text(value.withdrawnAt);
        case "post_notice": return notice(value) && value.withdrawnAt === undefined;
        default: return false;
      }
    case "space.receiveFile": return only(value, "path") && text(value.path);
  }
}

/** The caller supplies a device-scoped lookup of pending calls that still belong to the active task. */
export function parseDeskReplyParams<M extends DeskCallMethod>(
  value: unknown, pending: (callId: string) => DeskCall<M> | undefined,
): DeskReplyParams<M>;
export function parseDeskReplyParams(value: unknown, pending: (callId: string) => DeskCall | undefined): DeskReplyParams {
  if (!isRecord(value) || !only(value, "callId", "result", "error")) throw new HostRequestError("Invalid desk reply");
  const callId = stringParam(value, "callId");
  const hasResult = Object.hasOwn(value, "result");
  if (hasResult === Object.hasOwn(value, "error")) throw new HostRequestError("Desk reply requires either result or error");
  const call = pending(callId);
  if (!call || call.callId !== callId || !text(call.taskId) || !text(call.sessionId)) throw new HostRequestError("No matching desk call");
  if (hasResult) {
    if (!validResult(call, value.result)) throw new HostRequestError("Invalid result for desk call");
    return { callId, result: value.result };
  }
  if (!isRecord(value.error) || !only(value.error, "code", "message")) throw new HostRequestError("Invalid desk reply error");
  return { callId, error: { code: stringParam(value.error, "code"), message: stringParam(value.error, "message") } };
}
