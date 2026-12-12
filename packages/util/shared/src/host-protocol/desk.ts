import { HostRequestError, isRecord, stringParam } from "./index";

export type DeskCallMethod = "space.message" | "space.board" | "space.boardUpdate" | "space.receiveFile";
export type DeskCall = {
  readonly callId: string;
  /** 发起调用的远程会话。 */
  readonly sessionId: string;
  /** Task whose saved return context authorized this call, never the most recent submission. */
  readonly taskId: string;
  readonly method: DeskCallMethod;
  readonly params: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly expiresAt: string;
};
export type DeskReplyParams =
  | { readonly callId: string; readonly result: unknown }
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

export function parseDeskReplyParams(value: unknown): DeskReplyParams {
  if (!isRecord(value)) throw new HostRequestError("Invalid desk reply");
  const callId = stringParam(value, "callId");
  const hasResult = Object.hasOwn(value, "result");
  const hasError = Object.hasOwn(value, "error");
  if (hasResult === hasError) throw new HostRequestError("Desk reply requires either result or error");
  if (hasResult) return { callId, result: value.result };
  if (!isRecord(value.error)) throw new HostRequestError("Invalid desk reply error");
  return { callId, error: { code: stringParam(value.error, "code"), message: stringParam(value.error, "message") } };
}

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
