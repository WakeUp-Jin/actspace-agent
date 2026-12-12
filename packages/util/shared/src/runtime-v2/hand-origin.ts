import type { HandOrigin } from "../host-protocol/hand";

function record(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Only call borrows a tool. Before resolution, server is the requested name or short id. */
export function handCallTarget(name: unknown, args: unknown) {
  if (name !== "remote_hand" || !record(args) || args.action !== "call" ||
      typeof args.server !== "string" || !args.server || typeof args.tool !== "string" || !args.tool) return;
  return { server: args.server, tool: args.tool };
}

/** The caller attaches the resolved service id to its own result, independently of the remote output. */
export function handResultOrigin(name: unknown, detail: unknown): HandOrigin | undefined {
  if (name !== "remote_hand" || !Array.isArray(detail)) return;
  const value: unknown = detail.find(item => record(item) && item.label === "origin")?.value;
  if (record(value) && typeof value.serverId === "string" && value.serverId &&
      typeof value.serverName === "string" && typeof value.tool === "string" && value.tool)
    return { serverId: value.serverId, serverName: value.serverName, tool: value.tool };
}
