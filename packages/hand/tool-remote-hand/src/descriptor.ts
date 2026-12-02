import { createHash } from "node:crypto";
import type { HandOrigin, HandToolDescriptor } from "@actspace/shared/host-protocol";
import type { ToolDefinition } from "@actspace/tool-runtime";
import { REMOTE_HAND_PLUGIN_ID } from "./manifest.js";
import { proxyToolName } from "./naming.js";
import type { RemoteHandServer } from "./types.js";

/** Stable JSON: object keys sorted, so the same data always gives the same digest. */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().filter(key => record[key] !== undefined).map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}
export function sha256(text: string): string { return createHash("sha256").update(text).digest("hex"); }

export function originOf(server: Pick<RemoteHandServer, "serverId" | "serverName">, tool: string): HandOrigin {
  return { serverId: server.serverId, serverName: server.serverName, tool };
}

/** The description the model reads: where the tool runs, then the server's own text. */
export function proxyDescription(server: RemoteHandServer, tool: HandToolDescriptor): string {
  const where = `Runs on server ${server.serverName} (${server.platform.os} ${server.platform.arch}), workspace ${server.workspaceRoot || "unknown"}${server.sandbox ? "" : ", no command sandbox"}, not on this machine.`;
  return `${where} ${tool.description}`.trim();
}

/** Parameter schema, effects, concurrency and modes are the server's own, copied as they are. */
export function proxyDefinition(server: RemoteHandServer, tool: HandToolDescriptor, name = proxyToolName(server.prefix, tool.name)): ToolDefinition {
  return {
    abiVersion: 2, pluginId: REMOTE_HAND_PLUGIN_ID, name, definitionVersion: 1,
    description: proxyDescription(server, tool),
    inputSchema: tool.inputSchema,
    effects: tool.effects.map(effect => ({ capabilityId: effect.capabilityId, mode: effect.mode, resourceScope: effect.resourceScope })),
    modes: [...tool.modes], concurrency: tool.concurrency, sensitiveArgumentPaths: [...tool.sensitiveArgumentPaths], resultSchemaVersion: 1,
  };
}

/** Changes whenever the definition the model sees changes, so a refresh re-registers only what differs. */
export function proxySignature(server: RemoteHandServer, tool: HandToolDescriptor): string {
  return sha256(canonical({ definition: proxyDefinition(server, tool), serverName: server.serverName }));
}
