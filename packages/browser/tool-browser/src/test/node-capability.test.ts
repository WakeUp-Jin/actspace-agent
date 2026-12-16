import { describe, expect, it } from "vitest";
import type { RuntimeJsonValue } from "@actspace/shared/runtime-v2";
import type { ApprovalBroker } from "@actspace/tool-runtime";
import type { ToolCapabilitySet, ToolExecutionContext } from "@actspace/tool-runtime";
import type { ToolJournalPort, ToolPreparedEnvironment } from "@actspace/tool-runtime";
import { ToolRegistry, ToolRuntime } from "@actspace/tool-runtime";
import { createNodeBrowserCapability, type BrowserBridgeTransport } from "../node-capability.js";
import { registerBrowserTools } from "../plugin.js";
import { redactBrowserValue } from "../redaction.js";

class EmptyCapabilities implements ToolCapabilitySet {
  readonly ids = Object.freeze(["browser"]);
  has(capabilityId: string): boolean { return capabilityId === "browser"; }
  get<T>(): T { throw new Error("unused"); }
}

function context(): ToolExecutionContext {
  return {
    pluginId: "actspace.browser-tools",
    name: "browser_run",
    callId: "call-1",
    sessionId: "session-1",
    workspaceRoot: "/workspace",
    agentRunId: "run-1",
    turnId: "turn-1",
    stepId: "step-1",
    signal: new AbortController().signal,
    capabilities: new EmptyCapabilities(),
    reportProgress: () => undefined,
    createArtifact: async ({ bytes, mediaType }) => ({ artifactId: "artifact-1", mediaType, size: bytes.byteLength, sha256: "sha" }),
    defer: () => undefined,
  };
}

function fakeTransport(trace: Array<{ readonly method: string; readonly params: unknown }>): BrowserBridgeTransport {
  return {
    async request(method, params) {
      trace.push({ method, params });
      if (method.endsWith("command.preflight")) return { actionHash: "hash", approval: "short-lived-token" };
      if (method.endsWith("command.run")) return { actionHash: "hash", results: [{ category: "navigation", action: "goto", status: "completed", result: { url: "https://example.com" } }] };
      return {};
    },
    async dispose() { trace.push({ method: "dispose", params: {} }); },
  };
}

describe("v2 Browser Bridge capability", () => {
  it("checks the saved connection only on the first browser action of a turn and gates every action", async () => {
    let allowed = false;
    let probes = 0;
    const trace: { method: string; params: unknown }[] = [];
    const browser = createNodeBrowserCapability({
      ready: true, socketPath: "/unused", isAllowed: () => allowed,
      prepareTurn: async () => { probes++; allowed = true; },
      transportFactory: () => fakeTransport(trace),
    });
    const call = () => browser.command("browser_help", {}, context());
    expect(probes).toBe(0);
    expect((await call()).status).toBe("completed");
    expect((await call()).status).toBe("completed");
    allowed = false;
    expect((await call()).failure?.code).toBe("BROWSER_UNAVAILABLE");
    expect(probes).toBe(1);
    await browser.endTurn?.("session-1", "turn-1");
    expect((await browser.command("browser_help", {}, { ...context(), turnId: "turn-2" })).status).toBe("completed");
    expect(probes).toBe(2);
    await browser.dispose?.();
    expect(trace.filter(item => item.method === "dispose")).toHaveLength(2);
  });

  it("does not start a browser session after a failed or cancelled check", async () => {
    let opened = false;
    const controller = new AbortController();
    let tries = 0;
    const browser = createNodeBrowserCapability({
      ready: true, socketPath: "/unused",
      prepareTurn: async () => {
        if (tries++ === 0) throw new Error("offline");
        controller.abort();
      },
      transportFactory: () => { opened = true; return fakeTransport([]); },
    });
    const check = () => browser.command("browser_help", {}, { ...context(), signal: controller.signal });
    expect((await check()).failure?.code).toBe("BROWSER_UNAVAILABLE");
    expect((await check()).failure?.code).toBe("TOOL_ABORTED");
    expect(opened).toBe(false);
  });

  it.each([
    ["download", "cua", "download_media"],
    ["file_upload", "io", "set_file_chooser_files"],
    ["clipboard_write", "io", "clipboard_write_text"],
  ] as const)("blocks disabled %s in single actions and batches even in full-access", async (effect, category, action) => {
    const disabled = new Set([`browser_capability_${effect}`]);
    const runtime = new ToolRuntime({ registry: new ToolRegistry(undefined, { isDisabled: name => disabled.has(name) }) });
    let calls = 0;
    registerBrowserTools(runtime, { ready: true, async command() { calls++; return { status: "completed", summary: "done", modelOutput: [] }; } });
    const env: ToolPreparedEnvironment = {
      workspaceRoot: "/workspace", permissionMode: "full-access", hostCapabilities: new Set(["browser"]), capabilitySet: new EmptyCapabilities(),
      journal: { async recordDispatch() {}, async checkpointBeforeBody() {}, async commitResult() {} }, createArtifact: context().createArtifact,
    };
    const base = { sessionId: "session-1", agentRunId: "run", turnId: "turn", stepId: "step" };
    const single = { ...base, callId: "single", name: `browser_${category}`, arguments: { action, tab_id: 1 } };
    const batch = { ...base, callId: "batch", name: "browser_run", arguments: { actions: [{ category: "tabs", action: "list" }, { category, action }] } };
    for (const call of [single, batch]) {
      expect((await runtime.executeBatch([call], env))[0]).toMatchObject({ status: "denied", failure: { code: "BROWSER_CAPABILITY_DISABLED" } });
    }
    expect(calls).toBe(0);
    disabled.clear();
    disabled.add(`browser_${category}`);
    expect((await runtime.executeBatch([{ ...batch, callId: "disabled-category" }], env))[0]).toMatchObject({ status: "denied", failure: { code: "BROWSER_TOOL_DISABLED" } });
    disabled.clear();
    expect((await runtime.executeBatch([{ ...single, callId: "restored" }], env))[0]?.status).toBe("completed");
    expect(calls).toBe(1);
  });

  it("allows a known write in full-access without approval and still rejects unknown commands", async () => {
    let calls = 0;
    let approvals = 0;
    const runtime = new ToolRuntime();
    registerBrowserTools(runtime, { ready: true, async command() { calls++; return { status: "completed", summary: "done", modelOutput: [] }; } });
    const environment: ToolPreparedEnvironment = {
      workspaceRoot: "/workspace", permissionMode: "full-access", hostCapabilities: new Set(["browser"]), capabilitySet: new EmptyCapabilities(),
      approvalBroker: { async requestApproval(request) { approvals++; return { requestId: request.requestId, kind: "deny", decidedAt: new Date().toISOString() }; } },
      journal: { async recordDispatch() {}, async checkpointBeforeBody() {}, async commitResult() {} }, createArtifact: context().createArtifact,
    };
    const base = { callId: "write", sessionId: "session-1", agentRunId: "run", turnId: "turn", stepId: "step" };
    const [allowed] = await runtime.executeBatch([{ ...base, name: "browser_navigation", arguments: { action: "goto", tab_id: 1, url: "https://example.com" } }], environment);
    expect(allowed?.status).toBe("completed");
    const [unknown] = await runtime.executeBatch([{ ...base, callId: "unknown", name: "browser_navigation", arguments: { action: "unknown" } }], environment);
    expect(unknown?.status).toBe("failed");
    expect(calls).toBe(1);
    expect(approvals).toBe(0);
  });
  it("reuses one transport for calls in the same turn and closes it at the terminal event", async () => {
    const trace: string[] = [];
    const browser = createNodeBrowserCapability({ ready: true, socketPath: "/unused", transportFactory: () => ({
      async request(method) { trace.push(method); return { category: "tabs", action: "list", status: "completed", result: { tabs: [] } }; },
      async dispose() { trace.push("dispose"); },
    }) });
    await browser.command("browser_tabs", { action: "list" }, context());
    await browser.command("browser_tabs", { action: "list" }, context());
    expect(trace).toEqual(["agent_browser_bridge.command.execute", "agent_browser_bridge.command.execute"]);
    await browser.endTurn?.("session-1", "turn-1");
    expect(trace.at(-1)).toBe("dispose");
  });
  it("binds preflight and run to exact actions, Session and Turn without exposing the token", async () => {
    const trace: Array<{ readonly method: string; readonly params: unknown }> = [];
    const browser = createNodeBrowserCapability({ ready: true, socketPath: "/unused", transportFactory: () => fakeTransport(trace) });
    const args = { actions: [{ category: "navigation", action: "goto", params: { url: "https://example.com" } }], stop_on_error: true } as unknown as Readonly<Record<string, RuntimeJsonValue>>;
    const result = await browser.command("browser_run", args, context());
    await browser.endTurn?.("session-1", "turn-1");
    expect(result.status).toBe("completed");
    expect(trace).toEqual([
      { method: "agent_browser_bridge.command.preflight", params: { actions: args.actions, sessionId: "session-1", turnId: "turn-1" } },
      { method: "agent_browser_bridge.command.run", params: { actions: args.actions, stopOnError: true, approval: "short-lived-token", sessionId: "session-1", turnId: "turn-1" } },
      { method: "dispose", params: {} },
    ]);
    expect(JSON.stringify(result)).not.toContain("short-lived-token");
    expect(JSON.stringify(trace)).not.toContain("agentRunId");
  });

  it("requires operation approval before dispatch and Bridge preflight", async () => {
    const order: string[] = [];
    const browser = createNodeBrowserCapability({
      ready: true,
      socketPath: "/unused",
      transportFactory: () => ({
        async request(method) {
          order.push(method.endsWith("preflight") ? "preflight" : method.endsWith("run") ? "run" : method);
          return method.endsWith("preflight") ? { approval: "token" } : { results: [{ category: "navigation", action: "goto", status: "completed", result: { url: "https://example.com" } }] };
        },
        async dispose() { order.push("dispose"); },
      }),
    });
    const runtime = new ToolRuntime();
    registerBrowserTools(runtime, browser);
    const broker: ApprovalBroker = { async requestApproval(request) { order.push("approval"); return { requestId: request.requestId, kind: "once", decidedAt: new Date().toISOString() }; } };
    const journal: ToolJournalPort = {
      async recordDispatch() { order.push("dispatch"); },
      async checkpointBeforeBody() { order.push("checkpoint"); },
      async commitResult() { order.push("commit"); },
    };
    const environment: ToolPreparedEnvironment = {
      workspaceRoot: "/workspace",
      hostCapabilities: new Set(["browser"]),
      capabilitySet: new EmptyCapabilities(),
      approvalBroker: broker,
      journal,
      createArtifact: context().createArtifact,
    };
    const [result] = await runtime.executeBatch([{
      callId: "call-1",
      name: "browser_run",
      arguments: { actions: [{ category: "navigation", action: "goto", params: { url: "https://secret.example.com" } }] },
      sessionId: "session-1",
      agentRunId: "run-1",
      turnId: "turn-1",
      stepId: "step-1",
    }], environment);
    expect(result?.status).toBe("completed");
    expect(order).toEqual(["approval", "dispatch", "checkpoint", "preflight", "run", "commit"]);
    await browser.endTurn?.("session-1", "turn-1");
    expect(order.at(-1)).toBe("dispose");
  });

  it("does not dispatch or call the Bridge when a write action is denied", async () => {
    let bridgeCalls = 0;
    let dispatches = 0;
    const runtime = new ToolRuntime();
    registerBrowserTools(runtime, { ready: true, async command() { bridgeCalls++; return { status: "completed", summary: "unexpected", modelOutput: [] }; } });
    const [result] = await runtime.executeBatch([{
      callId: "denied-write", name: "browser_navigation", arguments: { action: "goto", tab_id: 1, url: "https://example.com" },
      sessionId: "session-1", agentRunId: "run-1", turnId: "turn-1", stepId: "step-1",
    }], {
      workspaceRoot: "/workspace", hostCapabilities: new Set(["browser"]), capabilitySet: new EmptyCapabilities(),
      approvalBroker: { async requestApproval(request) { return { requestId: request.requestId, kind: "deny", decidedAt: new Date().toISOString() }; } },
      journal: { async recordDispatch() { dispatches++; }, async checkpointBeforeBody() {}, async commitResult() {} },
      createArtifact: context().createArtifact,
    });
    expect(result?.status).toBe("failed");
    expect(dispatches).toBe(0);
    expect(bridgeCalls).toBe(0);
  });

  it("executes canonical read-only actions without approval and rejects unknown actions before the Bridge", async () => {
    let browserCalls = 0;
    let approvalCalls = 0;
    const runtime = new ToolRuntime();
    registerBrowserTools(runtime, {
      ready: true,
      async command() { browserCalls += 1; return { status: "completed", summary: "tabs listed", modelOutput: [{ type: "text", text: "tabs listed" }] }; },
    });
    const environment: ToolPreparedEnvironment = {
      workspaceRoot: "/workspace",
      hostCapabilities: new Set(["browser"]),
      capabilitySet: new EmptyCapabilities(),
      approvalBroker: { async requestApproval(request) { approvalCalls += 1; return { requestId: request.requestId, kind: "once", decidedAt: new Date().toISOString() }; } },
      journal: { async recordDispatch() {}, async checkpointBeforeBody() {}, async commitResult() {} },
      createArtifact: context().createArtifact,
    };
    const base = { callId: "call-read", sessionId: "session-1", agentRunId: "run-1", turnId: "turn-1", stepId: "step-1" } as const;
    const [readOnly] = await runtime.executeBatch([{ ...base, name: "browser_tabs", arguments: { action: "list" } }], environment);
    expect(readOnly?.status).toBe("completed");
    expect(approvalCalls).toBe(0);
    expect(browserCalls).toBe(1);

    const [unknown] = await runtime.executeBatch([{ ...base, callId: "call-unknown", name: "browser_tabs", arguments: { action: "not-a-command" } }], environment);
    expect(unknown).toMatchObject({ status: "failed", failure: { code: "INVALID_ARGUMENTS" } });
    expect(browserCalls).toBe(1);
  });

  it("preserves the eleven existing Browser tool names and forwards flattened category args", async () => {
    const trace: Array<{ readonly method: string; readonly params: unknown }> = [];
    const browser = createNodeBrowserCapability({
      ready: true,
      socketPath: "/unused",
      transportFactory: () => ({
        async request(method, params) { trace.push({ method, params }); return { category: "tabs", action: "list", status: "completed", result: { tabs: [] } }; },
        async dispose() { trace.push({ method: "dispose", params: {} }); },
      }),
    });
    const result = await browser.command("browser_tabs", { action: "list", active: true }, context());
    await browser.endTurn?.("session-1", "turn-1");
    expect(result.status).toBe("completed");
    expect(trace[0]).toEqual({ method: "agent_browser_bridge.command.execute", params: { category: "tabs", action: "list", params: { active: true } } });
  });

  it("returns a failed tool result for failed Bridge executions and redacts structured secrets", async () => {
    const browser = createNodeBrowserCapability({
      ready: true,
      socketPath: "/unused",
      transportFactory: () => ({
        async request() { return { category: "navigation", action: "goto", status: "failed", error: { code: "NAVIGATION_FAILED", message: 'request failed with {"authorization":"Bearer secret-token"}' } }; },
        async dispose() {},
      }),
    });
    const result = await browser.command("browser_navigation", { action: "goto", tab_id: 1, url: "https://example.com" }, context());
    expect(result).toMatchObject({ status: "failed", failure: { code: "NAVIGATION_FAILED" } });
    expect(JSON.stringify(result)).not.toContain("secret-token");
    expect(redactBrowserValue("https://example.com/?access_token=abc&key=def Bearer ghi")).not.toMatch(/abc|def|ghi/);
  });
});
