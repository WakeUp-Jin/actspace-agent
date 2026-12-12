import { createCoreCodecRegistry, createSessionHeader } from "@actspace/session-journal";
import { SessionHandle } from "@actspace/session-persistence";
import type { ToolCallInput, ToolExecutionResult, ToolPreparedEnvironment } from "@actspace/tool-runtime";
import type { HandHarness, HandSessions } from "../service.js";
import type { HandHostPort } from "../port.js";

export function ephemeralSession(sessionId: string): SessionHandle {
  const registry = createCoreCodecRegistry();
  return SessionHandle.createEphemeral({ registry, header: createSessionHeader({ sessionId, createdAt: "2026-12-02T00:00:00.000Z", lineage: null,
    createdWith: { profileId: "test", runtimeContractVersion: "1", manifestDigest: "test", plugins: [], codecSetDigest: registry.digest } }) });
}

export function sessionsOf(): HandSessions & { readonly all: Map<string, SessionHandle> } {
  const all = new Map<string, SessionHandle>();
  return {
    all,
    getOpen: id => all.get(id),
    resume: async id => { throw new Error(`no ${id}`); },
    create: async id => { const session = ephemeralSession(id); all.set(id, session); return session; },
  };
}

export type FakeCall = { readonly input: ToolCallInput; readonly environment: ToolPreparedEnvironment; finish(status?: ToolExecutionResult["status"]): void; readonly cancelled: { reason?: string; outcomeUnknown?: boolean } };

/**
 * A Tool Runtime that knows three tools. `bash` waits until the test finishes it (or its signal aborts, or the service cancels
 * it as outcome-unknown); the others finish at once. Every prepared call is recorded for the test to inspect.
 */
export function fakeTools(names: readonly string[] = ["read_file", "bash", "present"]) {
  const calls: FakeCall[] = [];
  const listeners = new Set<() => void>();
  const definitions = names.map(name => ({ name, pluginId: `plugin.${name}`, description: name, inputSchema: { type: "object" }, effects: [], modes: ["agent"], concurrency: "exclusive", sensitiveArgumentPaths: [] }));
  let stageResult: "body" | "ask" | "deny" = "body";
  const result = (input: ToolCallInput, status: ToolExecutionResult["status"], summary: string = status): ToolExecutionResult => ({
    callId: input.callId, pluginId: `plugin.${input.name}`, name: input.name, status, summary, modelOutput: [{ type: "text", text: summary }], detail: [], artifacts: [],
    registrationId: "r", definitionVersion: 1, definitionDigest: "d", finalizerFailures: [], dispatched: true,
  }) as ToolExecutionResult;
  const registrations = definitions.map(definition => ({ definition, registrationId: definition.name, permission: {} }));
  const tools = {
    registry: {
      capture: (name: string) => registrations.find(registration => registration.definition.name === name),
      listDefinitions: () => definitions,
      onChange: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    },
    bindAgentScope: () => ({ token: {}, dispose: () => undefined }),
    scheduler: {
      prepareBatch: (inputs: readonly ToolCallInput[], environment: ToolPreparedEnvironment) => inputs.map(input => {
        let release!: (value: ToolExecutionResult) => void;
        const done = new Promise<ToolExecutionResult>(resolve => { release = resolve; });
        const cancelled: FakeCall["cancelled"] = {};
        const call: FakeCall = { input, environment, cancelled, finish: status => release(result(input, status ?? "completed")) };
        const admit = async () => environment.confirmAdmission!({
          args: input.arguments as Record<string, string>, resources: [], summaries: [],
          decision: stageResult === "ask" ? "ask" : "allow", byGrant: false, mode: "default",
          reasons: [{ code: "outside-workspace", message: "outside", risk: "medium", reusable: true }],
          suggestions: [{ suggestionId: "sg-1", lifetime: "session", action: "file.read", access: "read", label: "read",
            audience: { pluginId: "plugin.read_file", permissionDomain: "read", policyVersion: 1 },
            selector: { kind: "exact", canonicalPath: "/srv/work/example" } }],
        });
        input.signal?.addEventListener("abort", () => release(result(input, "aborted", "Cancelled.")), { once: true });
        return {
          stage: async () => {
            if (stageResult !== "deny") { calls.push(call); await admit(); }
            if (stageResult === "deny") return { kind: "terminal", result: { ...result(input, "denied", "blocked"), failure: { code: "POLICY_DENIED", message: "blocked", retryable: false, phase: "admit" } } };
            return { kind: "body" };
          },
          execute: async () => {
            if (!await admit()) return result(input, "denied");
            calls.push(call);
            if (input.name !== "bash") return result(input, "completed");
            const outcome = await done;
            await environment.journal.commitResult(outcome);
            return outcome;
          },
          cancel: (reason: string, options?: { outcomeUnknown?: boolean }) => { cancelled.reason = reason; cancelled.outcomeUnknown = options?.outcomeUnknown; release(result(input, options?.outcomeUnknown ? "outcome-unknown" : "aborted", reason)); },
          dispose: async () => undefined,
        };
      }),
    },
  };
  const change = () => { for (const listener of [...listeners]) listener(); };
  return { tools, calls, change, definitions, setStage: (next: typeof stageResult) => { stageResult = next; } };
}

export function harnessOf(fake: ReturnType<typeof fakeTools>, sandbox = true): HandHarness {
  return { tools: fake.tools as never, sandbox: { status: async () => ({ available: sandbox }) }, writableRoots: undefined, readableFiles: undefined, release: async () => undefined };
}

export function portOf(overrides: Partial<HandHostPort> = {}): HandHostPort {
  return { workspaceRoot: "/srv/work", toolEnvironment: { workspaceRoot: "/srv/work", hostCapabilities: new Set<string>(), capabilitySet: { ids: [], has: () => false, get: () => { throw new Error("none"); } } } as never, permissionCeiling: "default", excludedTools: ["present"], ...overrides };
}
