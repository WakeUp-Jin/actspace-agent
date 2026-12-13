import type { HandToolDescriptor } from "@actspace/shared/host-protocol";
import type { ToolExecutionContext, ToolExecutor, ToolExecutorRegistration, ToolRuntimeContract } from "@actspace/tool-runtime";
import type { RemoteHandMethod, RemoteHandPorts, RemoteHandServer } from "../types.js";

export function tool(name: string, overrides: Partial<HandToolDescriptor> = {}): HandToolDescriptor {
  return { name, pluginId: "filesystem-read", description: `${name} tool`, inputSchema: { type: "object", properties: { path: { type: "string" } } }, effects: [{ capabilityId: "filesystem", mode: "read", resourceScope: "workspace" }], modes: ["chat", "plan", "agent"], concurrency: "read-only", sensitiveArgumentPaths: [], ...overrides };
}

export function server(overrides: Partial<RemoteHandServer> = {}): RemoteHandServer {
  return { serverId: "host-1", serverName: "Ubuntu Dev", shortId: "srv-a", pairingId: "pair-1", sharing: true, online: true, enabled: true, platform: { os: "linux", arch: "x64" }, workspaceRoot: "/srv/app", sandbox: true, digest: "d1", tools: [tool("read"), tool("bash", { concurrency: "exclusive", effects: [{ capabilityId: "process", mode: "execute", resourceScope: null }] })], ...overrides };
}

export class FakePorts implements RemoteHandPorts {
  servers: RemoteHandServer[];
  readonly listeners = new Set<() => void>();
  readonly calls: { serverId: string; method: RemoteHandMethod; params: Readonly<Record<string, unknown>> }[] = [];
  handler: (serverId: string, method: RemoteHandMethod, params: Readonly<Record<string, unknown>>) => Promise<unknown> = async () => { throw new Error("unhandled"); };
  constructor(servers: RemoteHandServer[] = [server()]) { this.servers = servers; }
  list() { return this.servers; }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  call(serverId: string, method: RemoteHandMethod, params: Readonly<Record<string, unknown>>) { this.calls.push({ serverId, method, params }); return this.handler(serverId, method, params); }
  set(servers: RemoteHandServer[]) { this.servers = servers; for (const listener of [...this.listeners]) listener(); }
  patch(serverId: string, patch: Partial<RemoteHandServer>) { this.set(this.servers.map(item => item.serverId === serverId ? { ...item, ...patch } : item)); }
}

export class FakeRuntime {
  readonly tools = new Map<string, ToolExecutorRegistration>();
  readonly register: ToolRuntimeContract["register"] = ((input: ToolExecutorRegistration) => {
    if (this.tools.has(input.definition.name)) throw new Error(`Duplicate tool name ${input.definition.name}.`);
    this.tools.set(input.definition.name, input);
    return { dispose: async () => { if (this.tools.get(input.definition.name) === input) this.tools.delete(input.definition.name); }, beginDrain: () => { this.tools.delete(input.definition.name); } };
  }) as unknown as ToolRuntimeContract["register"];
  get names() { return [...this.tools.keys()].sort(); }
  executor(name: string): ToolExecutor { return this.tools.get(name)!.executor; }
}

export function context(overrides: Partial<ToolExecutionContext> = {}): ToolExecutionContext {
  return { pluginId: "actspace.tool-remote-hand", name: "remote_hand", remoteHandViewer: () => ({ kind: "ordinary" }), callId: "call-1", sessionId: "session-1", workspaceRoot: "/local", permissionMode: "default", agentRunId: "run-1", turnId: "turn-1", stepId: "step-1", signal: new AbortController().signal, capabilities: { ids: [], has: () => false, get: () => { throw new Error("none"); } }, reportProgress: () => undefined, createArtifact: async () => { throw new Error("none"); }, defer: () => undefined, ...overrides } as ToolExecutionContext;
}

export const completed = (callId = "call-1") => ({ callId, handSessionId: "hand_1", status: "completed" as const, summary: "Read 3 lines", modelOutput: [{ type: "text" as const, text: "hello" }], detail: [{ label: "file", value: "a.txt" }], artifacts: [], failure: null, renderer: null });
