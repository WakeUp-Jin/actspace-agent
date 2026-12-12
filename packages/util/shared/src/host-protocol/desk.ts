import { HostRequestError, isRecord, stringParam } from "./index";
import type { BoardTaskStatus } from "../space/board";
import type { SpaceDeliverReceipt } from "../space/message";

export type DeskTaskView = {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly assignee: { readonly id: string; readonly name: string };
  readonly status: BoardTaskStatus;
  readonly note?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
};
export type DeskNoticeView = {
  readonly id: string;
  readonly text: string;
  readonly author: string;
  readonly createdAt: string;
  readonly withdrawnAt?: string;
};
export type DeskBoardParams = {
  readonly section?: "all" | "tasks" | "notices";
  readonly assignee?: string;
  readonly status?: BoardTaskStatus;
  readonly includeWithdrawn?: boolean;
};
export type DeskBoardResult = { readonly version: number } & (
  | { readonly tasks: readonly DeskTaskView[]; readonly notices?: readonly DeskNoticeView[] }
  | { readonly notices: readonly DeskNoticeView[]; readonly tasks?: never }
);
export type DeskBoardUpdate =
  | ({ readonly op: "update_task"; readonly taskId: string } & (
      | { readonly status: BoardTaskStatus; readonly note?: string }
      | { readonly status?: BoardTaskStatus; readonly note: string }))
  | { readonly op: "post_notice"; readonly text: string }
  | { readonly op: "withdraw_notice"; readonly noticeId: string };
export type DeskMethodMap = {
  "space.message": {
    params: { readonly to: readonly string[]; readonly text: string };
    result: SpaceDeliverReceipt;
  };
  "space.board": { params: DeskBoardParams; result: DeskBoardResult };
  "space.boardUpdate": { params: DeskBoardUpdate; result: DeskTaskView | DeskNoticeView };
  "space.receiveFile": { params: DeskReceiveFileParams; result: { readonly path: string } };
};
export type DeskCallMethod = keyof DeskMethodMap;
export type DeskParams<M extends DeskCallMethod> = DeskMethodMap[M]["params"];
export type DeskResult<M extends DeskCallMethod> = DeskMethodMap[M]["result"];
export type DeskOperation<M extends DeskCallMethod = DeskCallMethod> = {
  [K in M]: { readonly method: K; readonly params: DeskParams<K> }
}[M];
export type DeskCall<M extends DeskCallMethod = DeskCallMethod> = DeskOperation<M> & {
  readonly callId: string;
  readonly sessionId: string;
  /** The task whose return context authorized this call. */
  readonly taskId: string;
  readonly createdAt: string;
  readonly expiresAt: string;
};
/** callId selects the trusted method, task and device. The respondent cannot supply a replacement method. */
export type DeskReplyParams<M extends DeskCallMethod = DeskCallMethod> =
  | { readonly callId: string; readonly result: DeskResult<M> }
  | { readonly callId: string; readonly error: { readonly code: string; readonly message: string } };
export type DeskPendingResult = { readonly calls: readonly DeskCall[] };
/** `space.receiveFile` 的参数：服务器先把文件做成快照，电脑用 `artifacts.read` 读。 */
export type DeskReceiveFileParams = { readonly artifactId: string; readonly name: string; readonly size: number; readonly sha256: string; readonly description?: string };
export type FilesPlaceParams = { readonly uploadId: string; readonly sessionId: string; readonly name: string };
export type FilesPlaceResult = { readonly path: string };
/** `sessions.create` 的可选参数。 */
export type SessionSpaceMember = { readonly spaceId: string; readonly spaceName: string };
/** `tasks.submit` 的可选参数，每轮带。 */
export type SpaceTurnContext = { readonly system: string; readonly notices?: string };
export const DESK_CALL_TIMEOUT_MS = 60_000;

export { parseDeskReplyParams, parseDeskOperation } from "./desk-validation";

export function parseFilesPlaceParams(value: unknown): FilesPlaceParams {
  if (!isRecord(value)) throw new HostRequestError("Invalid file placement");
  const uploadId = stringParam(value, "uploadId");
  const sessionId = stringParam(value, "sessionId");
  const name = stringParam(value, "name");
  if (name === "." || name === ".." || name.includes("/") || name.includes("\\")) throw new HostRequestError("Invalid name");
  return { uploadId, sessionId, name };
}

export function parseSessionSpaceMember(value: unknown): SessionSpaceMember {
  if (!isRecord(value)) throw new HostRequestError("Invalid Space member");
  return { spaceId: stringParam(value, "spaceId"), spaceName: stringParam(value, "spaceName") };
}

/** 按 UTF-8 字节限制上下文，同时复用公共字符串校验。 */
function contextString(value: Readonly<Record<string, unknown>>, name: string, maxBytes: number): string {
  const text = stringParam(value, name, maxBytes);
  let bytes = 0;
  for (const char of text) {
    const point = char.codePointAt(0)!;
    bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    if (bytes > maxBytes) throw new HostRequestError(`Invalid ${name}`);
  }
  return text;
}

export function parseSpaceTurnContext(value: unknown): SpaceTurnContext {
  if (!isRecord(value)) throw new HostRequestError("Invalid Space turn context");
  const system = contextString(value, "system", 64 * 1024);
  return { system, ...(value.notices === undefined ? {} : { notices: contextString(value, "notices", 16 * 1024) }) };
}
