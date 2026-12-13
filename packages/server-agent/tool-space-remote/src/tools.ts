import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { MemberOperation } from "@actspace/shared/host-protocol";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { ToolBodyResult, ToolExecutorRegistration } from "@actspace/tool-runtime";
import { SEND_FILE_RESULTS, SERVER_WORKER_TOOL_DEFINITIONS, type SpaceToolDefinition } from "@actspace/tool-space/definitions";
import { isSpaceMemberSession } from "./gate.js";
import { TOOL_SPACE_REMOTE_PLUGIN_ID } from "./manifest.js";
import type { SPACE_REMOTE_SESSIONS_VIEW, SpaceRemoteHostPort } from "./port.js";
import type { ServiceOf } from "@actspace/cordis-adapter";

type Args = Readonly<Record<string, RuntimeJsonValue>>;
type Sessions = ServiceOf<typeof SPACE_REMOTE_SESSIONS_VIEW>;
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
  const kind = error instanceof Error && "kind" in error && typeof error.kind === "string" ? error.kind : undefined;
  if (kind === "MAINTENANCE" && error instanceof Error) {
    if (/disconnected|changed/.test(error.message)) return failure("OFFLINE", SEND_FILE_RESULTS.computerOffline);
    if (/acknowledgement unknown/.test(error.message)) return failure("TIMEOUT", SEND_FILE_RESULTS.computerTimeout);
  }
  const code = error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code : kind ?? "SPACE_TOOL_FAILED";
  if (code === "OFFLINE") return failure(code, SEND_FILE_RESULTS.computerOffline);
  if (code === "TIMEOUT") return failure(code, SEND_FILE_RESULTS.computerTimeout);
  return failure(code, error instanceof Error ? error.message : String(error));
}
type Run = (args: Args, context: { ref: Omit<MemberOperation, "method" | "payload">; readonly sessionId: string; readonly workspaceRoot: string; readonly signal: AbortSignal }) => Promise<ToolBodyResult>;

export function createSpaceRemoteTools(sessions: Sessions, port: SpaceRemoteHostPort): ToolExecutorRegistration[] {
  const forward = (name: string, method: "member.message" | "board.read" | "board.update"): Run => async (args, context) => {
    if (method === "member.message") { text(args.text, "text"); if (!Array.isArray(args.to) || args.to.length === 0 || args.to.some(item => typeof item !== "string")) throw new ToolInputError("参数 to 必须是成员名字的数组。"); }
    if (method === "board.update") text(args.op, "op");
    const online = port.online(context.ref.binding.pairingId);
    if (method !== "member.message" && !online) return failure("OFFLINE", SEND_FILE_RESULTS.computerOffline);
    const result = await port.call({ ...context.ref, method, payload: args });
    const queued = method === "member.message" && (!online || (result && typeof result === "object" && "queued" in result && result.queued === true));
    return done(name, queued ? "对方不在线，已排队" : result);
  };
  const sendFile: Run = async (args, context) => {
    const path = text(args.path, "path");
    if (args.description !== undefined && typeof args.description !== "string") throw new ToolInputError("参数 description 必须是文字。");
    // 先问电脑在不在，免得白做一份快照。
    if (!port.online(context.ref.binding.pairingId)) return failure("OFFLINE", SEND_FILE_RESULTS.computerOffline);
    const snapshot = await port.snapshot({ sessionId: context.sessionId, workspaceRoot: context.workspaceRoot, path });
    const result = await port.call({
      ...context.ref, method: "file.send",
      payload: { artifactId: snapshot.id, name: snapshot.name, size: snapshot.size, sha256: snapshot.sha256, ...(args.description === undefined ? {} : { description: args.description }) },
    });
    if (!result || typeof result !== "object" || !("path" in result) || typeof result.path !== "string")
      return failure("INVALID_RECEIPT", "没有收到文件交付收据。");
    const library = result.path;
    // 模型文字不变；字节数放进结果详情，卡片标题「· 2 KB」从 `result.size` 读。
    return done("send_file", `${SEND_FILE_RESULTS.sentToComputer} ${library}`, [
      { label: "result", value: { size: snapshot.size, path: library } },
    ]);
  };
  const runs: Readonly<Record<string, Run>> = {
    message_agents: forward("message_agents", "member.message"),
    board_read: forward("board_read", "board.read"),
    board_update: forward("board_update", "board.update"),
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
          const { sessionId, agentRunId } = context;
          const space = sessions.getOpen(sessionId)?.header.space;
          const route = sessions.memberCall(sessionId, agentRunId);
          if (!route || !isSpaceMemberSession(space) || !isDeepStrictEqual(space?.binding, route.binding))
            return failure("NOT_MEMBER", NOT_MEMBER_MESSAGE);
          const { callId, binding } = route;
          const requestId = createHash("sha256").update(JSON.stringify([sessionId, callId, agentRunId, context.callId])).digest("hex");
          return await runs[definition.name]!(args, { ...context, ref: { sessionId, callId, binding, requestId } });
        } catch (error) {
          if (error instanceof ToolInputError) return failure("INVALID_ARGUMENT", error.message);
          return describeCallFailure(error);
        }
      },
    },
  }));
}
