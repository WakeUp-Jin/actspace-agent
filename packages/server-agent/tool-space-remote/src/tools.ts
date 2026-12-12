import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { ToolBodyResult, ToolExecutorRegistration } from "@actspace/tool-runtime";
import { SEND_FILE_RESULTS, SERVER_WORKER_TOOL_DEFINITIONS, type SpaceToolDefinition } from "@actspace/tool-space/definitions";
import { isSpaceMemberSession } from "./gate.js";
import { TOOL_SPACE_REMOTE_PLUGIN_ID } from "./manifest.js";
import type { SPACE_REMOTE_SESSIONS_VIEW, SpaceRemoteHostPort } from "./port.js";
import type { ServiceOf } from "@actspace/cordis-adapter";

type Args = Readonly<Record<string, RuntimeJsonValue>>;
type Sessions = ServiceOf<typeof SPACE_REMOTE_SESSIONS_VIEW>;
const MIB = 1024 * 1024;
/** 一次电脑调用的基本等待是 60 秒；发文件按大小放宽，每 MiB 多等 5 秒。 */
export const SEND_FILE_BASE_TIMEOUT_MS = 60_000;
export const SEND_FILE_TIMEOUT_PER_MIB_MS = 5_000;
export const NOT_MEMBER_MESSAGE = "这条会话不是 Space 成员会话，不能用 Space 的工具。";

class ToolInputError extends Error {}
const text = (value: RuntimeJsonValue | undefined, name: string): string => {
  if (typeof value !== "string" || value.trim() === "") throw new ToolInputError(`参数 ${name} 必须是非空文字。`);
  return value;
};
function failure(code: string, message: string): ToolBodyResult {
  return { status: "failed", summary: message, modelOutput: [{ type: "text", text: message }], failure: { code, message, retryable: false } };
}
function done(name: string, value: unknown, detail?: ToolBodyResult["detail"]): ToolBodyResult {
  return { status: "completed", summary: name, modelOutput: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value ?? null) }], ...(detail ? { detail } : {}) };
}
/** 电脑调用的失败怎么回给模型：不在线和超时用固定句子，别的原样转电脑给的原因。 */
export function describeCallFailure(error: unknown): ToolBodyResult {
  const code = typeof (error as { code?: unknown } | null)?.code === "string" ? (error as { code: string }).code : "SPACE_TOOL_FAILED";
  if (code === "OFFLINE") return failure(code, SEND_FILE_RESULTS.computerOffline);
  if (code === "TIMEOUT") return failure(code, SEND_FILE_RESULTS.computerTimeout);
  return failure(code, error instanceof Error ? error.message : String(error));
}
/** 电脑回的库路径：字符串，或带 `path` 的对象。 */
function libraryPath(result: unknown): string | undefined {
  if (typeof result === "string") return result;
  const path = (result as { path?: unknown } | null)?.path;
  return typeof path === "string" ? path : undefined;
}

type Run = (args: Args, context: { readonly taskId: string; readonly sessionId: string; readonly workspaceRoot: string; readonly signal: AbortSignal }) => Promise<ToolBodyResult>;

export function createSpaceRemoteTools(sessions: Sessions, port: SpaceRemoteHostPort): ToolExecutorRegistration[] {
  const forward = (name: string, method: "space.message" | "space.board" | "space.boardUpdate"): Run => async (args, context) => {
    if (method === "space.message") { text(args.text, "text"); if (!Array.isArray(args.to) || args.to.length === 0 || args.to.some(item => typeof item !== "string")) throw new ToolInputError("参数 to 必须是成员名字的数组。"); }
    if (method === "space.boardUpdate") text(args.op, "op");
    return done(name, await port.call({ taskId: context.taskId, sessionId: context.sessionId, method, params: args, signal: context.signal }));
  };
  const sendFile: Run = async (args, context) => {
    const path = text(args.path, "path");
    if (args.description !== undefined && typeof args.description !== "string") throw new ToolInputError("参数 description 必须是文字。");
    // 先问电脑在不在，免得白做一份快照。
    if (!port.online(context.sessionId)) return failure("OFFLINE", SEND_FILE_RESULTS.computerOffline);
    const snapshot = await port.snapshot({ sessionId: context.sessionId, workspaceRoot: context.workspaceRoot, path });
    const result = await port.call({
      taskId: context.taskId, sessionId: context.sessionId, method: "space.receiveFile", signal: context.signal,
      params: { artifactId: snapshot.id, name: snapshot.name, size: snapshot.size, sha256: snapshot.sha256, ...(args.description === undefined ? {} : { description: args.description }) },
      timeoutMs: SEND_FILE_BASE_TIMEOUT_MS + Math.ceil(snapshot.size / MIB) * SEND_FILE_TIMEOUT_PER_MIB_MS,
    });
    const library = libraryPath(result);
    // 模型文字不变；字节数放进结果详情，卡片标题「· 2 KB」从 `result.size` 读。
    return done("send_file", library === undefined ? SEND_FILE_RESULTS.sentToComputer : `${SEND_FILE_RESULTS.sentToComputer} ${library}`, [{ label: "result", value: { size: snapshot.size, ...(library === undefined ? {} : { path: library }) } }]);
  };
  const runs: Readonly<Record<string, Run>> = {
    message_agents: forward("message_agents", "space.message"),
    board_read: forward("board_read", "space.board"),
    board_update: forward("board_update", "space.boardUpdate"),
    send_file: sendFile,
  };
  return SERVER_WORKER_TOOL_DEFINITIONS.map((definition: SpaceToolDefinition): ToolExecutorRegistration => ({
    definition: {
      abiVersion: 2, pluginId: TOOL_SPACE_REMOTE_PLUGIN_ID, name: definition.name, definitionVersion: 1, description: definition.description,
      // perf-allow: 每个会话建工具时一次，工具定义很小。
      inputSchema: structuredClone(definition.inputSchema) as unknown as Record<string, unknown>,
      effects: [], modes: ["plan", "agent"], concurrency: definition.readOnly ? "read-only" : "exclusive", sensitiveArgumentPaths: [], resultSchemaVersion: 1,
    },
    executor: {
      concurrencySafe: definition.readOnly,
      execute: async (args, context): Promise<ToolBodyResult> => {
        try {
          // 判断只看会话文件头的 `space`，不信模型传来的东西。
          const route = port.route(context.sessionId);
          if (!route || !isSpaceMemberSession(sessions.getOpen(context.sessionId)?.header.space, route)) return failure("NOT_MEMBER", NOT_MEMBER_MESSAGE);
          return await runs[definition.name]!(args as Args, { ...context, taskId: route.taskId });
        } catch (error) {
          if (error instanceof ToolInputError) return failure("INVALID_ARGUMENT", error.message);
          return describeCallFailure(error);
        }
      },
    },
  }));
}
