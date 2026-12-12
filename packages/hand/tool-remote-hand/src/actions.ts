import type { HandReadOutputResult } from "@actspace/shared/host-protocol";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { ToolBodyResult, ToolDefinition, ToolExecutionContext, ToolRuntimeContract } from "@actspace/tool-runtime";
import { availableTools, executeRemoteCall, failed, messageOf } from "./execute.js";
import { REMOTE_HAND_PLUGIN_ID, REMOTE_HAND_TOOL } from "./manifest.js";
import type { RemoteHandPorts, RemoteHandServer, RemoteHandViewer } from "./types.js";

const definition: ToolDefinition = {
  abiVersion: 2, pluginId: REMOTE_HAND_PLUGIN_ID, name: REMOTE_HAND_TOOL, definitionVersion: 1, resultSchemaVersion: 1,
  description: "Run tools on another machine. Paths belong to that machine. If unsure, list servers first, then list tools with server. Use a unique name or shortId. An exact shortId takes precedence over a name. Call with server, tool and args. Read saved output with server, id and optional byte offset and length.",
  inputSchema: {
    type: "object", required: ["action"], additionalProperties: false,
    properties: {
      action: { type: "string", enum: ["list", "call", "read_output"] },
      server: { type: "string", minLength: 1 },
      tool: { type: "string", minLength: 1 },
      args: { type: "object" },
      id: { type: "string", minLength: 1, maxLength: 1024 },
      offset: { type: "integer", minimum: 0, description: "Tool index for list, byte offset for read_output." },
      limit: { type: "integer", minimum: 1, maximum: 50, description: "Tools per page (default 10)." },
      length: { type: "integer", minimum: 1, maximum: 65536, description: "Output byte limit (default 16384). If the first UTF-8 character does not fit, read_output returns that whole character. Resume at nextOffset." },
    },
  },
  // One definition can dispatch even an exclusive, mutating command. Restrict the whole entry accordingly.
  modes: ["agent"], effects: [], concurrency: "exclusive", sensitiveArgumentPaths: ["/args"],
};

export function registerRemoteHand(runtime: Pick<ToolRuntimeContract, "register">, ports: RemoteHandPorts) {
  return runtime.register({ definition, executor: { execute: (args, context) => execute(args, context, ports) } });
}

const success = (summary: string, value: RuntimeJsonValue): ToolBodyResult =>
  ({ status: "completed", summary, modelOutput: [{ type: "json", value }] });

function allowed(server: RemoteHandServer, viewer?: RemoteHandViewer, settling = false) {
  if (!(server.sharing || settling)) return false;
  return viewer?.kind === "ordinary" ? server.enabled : viewer?.kind === "coordinator" && server.handSpaces?.includes(viewer.spaceId);
}

function isArguments(value: RuntimeJsonValue | undefined): value is Readonly<Record<string, RuntimeJsonValue>> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Work is proportional to the connection directory and selected service's catalog, independent of Session history.
async function execute(input: Readonly<Record<string, RuntimeJsonValue>>, context: ToolExecutionContext, ports: RemoteHandPorts): Promise<ToolBodyResult> {
  const { action, server, tool, args, id, offset = 0, limit = 10, length = 16384 } = input;
  const keys = action === "list" ? server === undefined ? [] : ["server", "offset", "limit"]
    : action === "call" ? ["server", "tool", "args"] : ["server", "id", "offset", "length"];
  const wrong = Object.keys(input).find(key => key !== "action" && !keys.includes(key));
  if (wrong) return failed("INVALID_ARGUMENTS", `Unexpected parameter: ${wrong}.`);
  const viewer = context.remoteHandViewer?.();
  if (!viewer || viewer.kind === "none" || context.backgroundAllowed === false) return failed("FORBIDDEN", "This session cannot borrow tools.");
  const servers = ports.list().filter(item => allowed(item, viewer));
  if (action === "list" && server === undefined) {
    return success("Services", servers.map(({ serverName: name, shortId, platform, online }) => ({ name, shortId, platform, online })));
  }
  if (typeof server !== "string" || !server.trim()) return failed("INVALID_ARGUMENTS", "Specify server.");
  const exact = servers.filter(item => item.shortId === server);
  const matches = exact.length ? exact : servers.filter(item => item.serverName === server);
  if (matches.length > 1) return failed("AMBIGUOUS_SERVER", `Multiple services named ${server}. Use shortId: ${matches.map(item => item.shortId).join(", ")}.`);
  const target = matches[0];
  if (!target) return failed("SERVER_UNAVAILABLE", `Cannot borrow from ${server}. List available services.`);
  if (action === "call") {
    if (typeof tool !== "string" || !tool.trim() || !isArguments(args)) return failed("INVALID_ARGUMENTS", "Specify tool and an args object.");
    const current = (settling = false) => ports.list().find(item =>
      item.pairingId === target.pairingId && item.serverId === target.serverId && allowed(item, context.remoteHandViewer?.(), settling));
    return executeRemoteCall(args, context, { ports, target, tool, current });
  }
  if (!target.online) return failed("SERVER_OFFLINE", `Server ${server} is offline.`, true);
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) return failed("INVALID_ARGUMENTS", "Invalid offset.");
  if (action === "list") {
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 50) return failed("INVALID_ARGUMENTS", "Invalid limit.");
    const catalog = availableTools(target);
    const tools = catalog.slice(offset, offset + limit).map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
    return success(`Tools on ${server}`, {
      workspaceRoot: target.workspaceRoot, tools, offset, total: catalog.length,
      nextOffset: offset + tools.length < catalog.length ? offset + tools.length : null,
    });
  }
  if (action !== "read_output" || typeof id !== "string" || !id || typeof length !== "number" || !Number.isInteger(length) || length < 1 || length > 65536) {
    return failed("INVALID_ARGUMENTS", "Expected read_output with id and optional length (1–65536).");
  }
  try {
    const page = await ports.call(target.pairingId, "hand.readOutput", { sessionId: context.sessionId, id, offset, length }) as HandReadOutputResult;
    return success(`Output from ${server}`, page);
  } catch (error) { return failed("REMOTE_ERROR", messageOf(error)); }
}
