import { createHash, randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import {
  HAND_EVALUATION_TTL_MS as TTL, type HandCallParams, type HandEvaluateParams, type HandEvaluateResult,
} from "@actspace/shared/host-protocol";
import { ToolRuntime, type ToolArtifactOwner, type ToolPermissionDecision } from "@actspace/tool-runtime";
import { evaluateAction } from "../evaluation.js";
import { HandService } from "../service.js";
import { portOf, sessionsOf } from "./fixtures.js";

const input = {
  sessionId: "session-a", callId: "call-a", toolName: "demo", arguments: { private: "fixture" }, permissionMode: "default",
} satisfies HandEvaluateParams;

function submit(value: HandEvaluateResult, request: HandEvaluateParams = input): HandCallParams {
  if (value.decision === "deny") throw new Error(value.message);
  const { evaluationId, digest } = value;
  return {
    ...request, turnId: "turn-a", stepId: "step-a", evaluationId,
    decision: value.decision === "allow" ? { kind: "unneeded", digest } : { kind: "manual", digest, askedAt: Date.now(), decidedAt: Date.now() },
  };
}

function fixture() {
  const tools = new ToolRuntime({ requireAgentScope: true });
  const sessions = sessionsOf();
  const port = portOf({ excludedTools: ["remote_hand"] });
  const rule = {
    decision: { kind: "ask", reason: "inspect", risk: "medium" } as ToolPermissionDecision,
    path: "/srv/work/example", label: "demo", policyVersion: 1, output: "small", storageAvailable: true,
  };
  const execute = vi.fn(async () => ({ status: "completed" as const, summary: "done", modelOutput: [{ type: "text" as const, text: rule.output }] }));
  function register(name = "demo", script?: { language: "python"; source?: string; path?: string }) {
    return tools.register({
      definition: {
        abiVersion: 2, pluginId: "test.demo", definitionVersion: 1, name, description: "test", modes: ["agent"],
        effects: [], resultSchemaVersion: 1, concurrency: "exclusive", sensitiveArgumentPaths: ["/private", "/command"],
        inputSchema: { type: "object", properties: { private: { type: "string" }, command: { type: "string" }, intent: { type: "string" }, n: { type: "integer", default: 3 } }, additionalProperties: false },
      },
      permission: {
        get grantAudience() { return { pluginId: "test.demo", permissionDomain: "demo", policyVersion: rule.policyVersion }; },
        extractResources: () => script ? [{
          kind: "process", access: "execute", commandDigest: "digest", cwd: "/srv/work", dynamic: false, script,
        }] : [{ kind: "file", canonicalPath: rule.path, access: "read", targetKind: "file" }],
        evaluate: () => rule.decision,
        suggestGrants: () => [{ action: "file.read", access: "read", label: rule.label, selector: { kind: "exact", canonicalPath: rule.path } }],
      },
      executor: { execute },
    });
  }
  const original = register();
  register("other");
  register("remote_hand");
  const artifacts = new Map<string, { owner: ToolArtifactOwner; mediaType: string; bytes: Uint8Array }>();
  Object.assign(port.toolEnvironment, {
    trustedGrantAudiences: new Set(["test.demo\u0000demo\u00001"]),
    createArtifact: async (data: { bytes: Uint8Array; mediaType: string; owner: ToolArtifactOwner }) => {
      if (!rule.storageAvailable) throw new Error("storage offline");
      const artifactId = randomUUID();
      artifacts.set(artifactId, data);
      return { artifactId, size: data.bytes.length, mediaType: data.mediaType, sha256: createHash("sha256").update(data.bytes).digest("hex") };
    },
  });
  const read = async (sessionId: string, id: string, offset: number, length: number) => {
    const stored = artifacts.get(id);
    if (!stored || stored.owner.sessionId !== sessionId) throw new Error("Wrong session");
    return { ...stored, bytes: stored.bytes.subarray(offset, offset + length), size: stored.bytes.length };
  };
  const start = () => new HandService({ port, sessions, acquire: async () => ({
    tools, writableRoots: undefined, readableFiles: undefined, sandbox: undefined, release: async () => {},
  }) });
  const service = start();
  const events = () => sessions.all.get(service.handSessionId("pair", input.sessionId))!.journal.events;
  return { tools, rule, register, original, execute, port, service, start, read, artifacts, events, sessions };
}

it("normalizes before approval and execution, redacts both preview and journal, and refuses a second hop", async () => {
  const { service, execute, events } = fixture();
  expect(await service.evaluate("pair", { ...input, arguments: { n: "wrong" } })).toMatchObject({
    decision: "deny", code: "INVALID_ARGUMENTS", message: "Invalid tool argument at $/n: Expected integer.",
  });
  expect(await service.evaluate("pair", { ...input, toolName: "remote_hand" })).toMatchObject({
    decision: "deny", code: "TOOL_NOT_FOUND", message: expect.stringContaining("demo, other"),
  });
  const value = await service.evaluate("pair", input);
  expect(value).toMatchObject({ decision: "ask", arguments: { private: "[REDACTED]", n: 3 }, workspaceRoot: "/srv/work" });
  const params = submit(value);
  expect(await service.call("pair", params)).toMatchObject({ status: "completed" });
  expect(execute).toHaveBeenCalledWith({ private: "fixture", n: 3 }, expect.anything());
  expect(events().filter(event => event.type === "tool/call").map(event => event.data)).toMatchObject([{ args: { private: "[REDACTED]", n: 3 } }]);
  expect(events().filter(event => event.type.startsWith("tool")).map(event => event.type)).toEqual(["tool/call", "tool-workflow/run-start", "tool/result"]);
});

it.each(["args", "name", "resource", "workspace", "rule", "version", "mode", "ceiling", "host", "replace", "reconnect"])(
  "invalidates the prior answer when changing %s", async change => {
    const { service, rule, port, original, register, execute, events } = fixture();
    const ceiling = Object.assign(() => port.permissionCeiling, { localHostId: "local", remoteHostId: "remote" });
    const value = await service.evaluate("pair", input, ceiling);
    const params = submit(value);
    switch (change) {
      case "args": Object.assign(params, { arguments: { private: "changed" } }); break;
      case "name": Object.assign(params, { toolName: "other" }); break;
      case "resource": rule.path += "-changed"; break;
      case "workspace": Object.assign(port, { workspaceRoot: "/srv/work/example" }); break;
      case "rule": rule.decision = { kind: "ask", reason: "changed", risk: "high" }; break;
      case "version": rule.policyVersion++; break;
      case "mode": Object.assign(params, { permissionMode: "full-access" }); break;
      case "ceiling": Object.assign(port, { permissionCeiling: "full-access" }); break;
      case "host": ceiling.remoteHostId = "another"; break;
      default:
        if (change === "reconnect") service.deviceDisconnected("pair");
        await original.dispose();
        register();
        if (change === "reconnect") service.deviceConnected("pair");
    }
    const result = await service.call("pair", params, ceiling);
    if (!("recheck" in result) || result.recheck.decision !== "ask") throw new Error(JSON.stringify(result));
    expect(result.recheck.digest).not.toEqual(params.decision.digest);
    expect(result.recheck.evaluationId).not.toEqual(params.evaluationId);
    expect(await service.call("pair", params, ceiling)).toMatchObject({ recheck: { code: "HAND_STALE" } });
    expect(await service.result("pair", input)).toEqual({ found: false });
    expect(execute).not.toHaveBeenCalled();
    expect(events().filter(event => event.type === "tool/call")).toHaveLength(0);
    expect(await service.call("pair", submit(result.recheck, params), ceiling)).toMatchObject({ status: "completed" });
    expect(execute).toHaveBeenCalledTimes(1);
  },
);

it("refuses a same-definition replacement even while the host flushes the dispatch checkpoint", async () => {
  const { service, original, register, execute, sessions } = fixture();
  const params = submit(await service.evaluate("pair", input));
  const session = sessions.all.get(service.handSessionId("pair", input.sessionId))!;
  vi.spyOn(session, "flush").mockImplementationOnce(async () => {
    original.beginDrain();
    register();
  });
  expect(await service.call("pair", params)).toMatchObject({ status: "denied", failure: { code: "AGENT_MODE_DENIED" } });
  expect(execute).not.toHaveBeenCalled();
});

it("matches the latest ticket, pairing, session and call, rejecting changed policy and timeouts without dispatch", async () => {
  const { service, execute, rule } = fixture();
  const old = submit(await service.evaluate("pair", input));
  const current = submit(await service.evaluate("pair", input));
  for (const [device, params] of [["pair", old], ["new-pair", current], ["pair", { ...current, sessionId: "another" }], ["pair", { ...current, callId: "other" }]] as const) {
    expect(await service.call(device, params)).toMatchObject({ recheck: { decision: "deny", code: "HAND_STALE" } });
  }
  const expired = { kind: "manual" as const, digest: current.decision.digest, askedAt: 1, decidedAt: TTL + 1 };
  expect(await service.call("pair", { ...current, decision: expired })).toMatchObject({ recheck: { code: "APPROVAL_TIMEOUT" } });
  rule.decision = { kind: "deny", code: "BLOCKED", reason: "blocked" };
  expect(await service.call("pair", current)).toEqual({ recheck: { decision: "deny", code: "BLOCKED", message: "blocked" } });
  expect(execute).not.toHaveBeenCalled();
});

it.each(["session", "global", "unrelated pairing"])("renews a timely manual answer under pressure from %s", async pressure => {
  vi.useFakeTimers();
  const { service, execute } = fixture();
  try {
    const request = { ...input, permissionMode: "auto-review" as const };
    const issued = await service.evaluate("pair", request);
    if (issued.decision !== "ask") throw new Error("Expected ask");
    const askedAt = Date.now() + 29_000;
    vi.setSystemTime(askedAt);
    const fill = async (pair: string, count: number) => {
      for (let i = 0; i < count; i++) {
        const result = await service.evaluate(pair, { ...request, callId: String(i) });
        if (result.decision !== "ask") throw new Error("Could not fill " + pair);
      }
    };
    if (pressure !== "unrelated pairing") await fill("pair", 1999);
    if (pressure !== "session") await fill("other", 2000);
    vi.setSystemTime(issued.expiresAt + 10_000);
    const applicant = pressure === "session" ? "pair" : pressure === "global" ? "third" : "other";
    const extra = await service.evaluate(applicant, { ...request, callId: "more" });
    if (extra.decision === "ask") await service.cancel(applicant, { sessionId: request.sessionId, callId: "more" });
    const params: HandCallParams = {
      ...submit(issued, request),
      decision: { kind: "manual", askedAt, decidedAt: Date.now(), digest: issued.digest },
    };
    const result = await service.call("pair", params);
    expect(result).toMatchObject({ recheck: { decision: "ask", digest: issued.digest } });
    expect(extra).toMatchObject({ decision: "deny", code: "HAND_BUSY" });
    if (!("recheck" in result) || result.recheck.decision !== "ask") throw new Error("Expected renewal");
    expect(result.recheck.evaluationId).not.toBe(issued.evaluationId);
    expect(await service.call("pair", params)).toMatchObject({ recheck: { code: "HAND_STALE" } });
    expect(execute).not.toHaveBeenCalled();
    const renewed = { ...params, evaluationId: result.recheck.evaluationId };
    const results = await Promise.all([service.call("pair", renewed), service.call("pair", renewed)]);
    expect(results).toMatchObject([{ status: "completed" }, { status: "completed" }]);
    expect(execute).toHaveBeenCalledOnce();
  } finally { service.dispose(); vi.useRealTimers(); }
});

it("keeps an outstanding approval through other sessions' capacity pressure, and only executes once", async () => {
  vi.useFakeTimers();
  try {
    const { service, execute, rule } = fixture();
    const held = submit(await service.evaluate("pair", input));
    const other = { ...input, sessionId: "other" };
    for (let i = 0; i < 1999; i++) {
      const value = await service.evaluate("pair", { ...other, callId: String(i) });
      if (value.decision !== "ask") throw new Error("Could not fill the other session");
    }
    expect(await service.evaluate("pair", other)).toMatchObject({ decision: "deny", code: "HAND_BUSY" });
    const toCancel = { ...other, callId: "0" };
    const replacement = await service.evaluate("pair", toCancel);
    expect(replacement.decision).toBe("ask");
    expect(await service.cancel("pair", toCancel)).toEqual({ cancelled: true });
    expect(await service.evaluate("pair", other)).toMatchObject({ decision: "ask" });
    const extra = { ...input, sessionId: "extra" };
    expect(await service.evaluate("pair", extra)).toMatchObject({ code: "HAND_BUSY" });
    for (let i = 0; i < 2000; i++) {
      const value = await service.evaluate("second", { ...extra, callId: String(i) });
      if (value.decision !== "ask") throw new Error("Could not fill the service");
    }
    expect(await service.evaluate("third", extra)).toMatchObject({ decision: "deny", code: "HAND_BUSY" });
    const results = await Promise.all([service.call("pair", held), service.call("pair", held)]);
    expect(results).toMatchObject([{ status: "completed" }, { status: "completed" }]);
    expect(execute).toHaveBeenCalledOnce();
    expect(await service.evaluate("pair", extra)).toMatchObject({ decision: "ask" });
    // Only an allow can be reclaimed as soon as its number expires.
    const original = rule.decision;
    rule.decision = { kind: "allow" };
    expect(await service.evaluate("pair", other)).toMatchObject({ decision: "allow" });
    rule.decision = original;
    const start = Date.now();
    const next = { ...other, callId: "after-expiry" };
    vi.setSystemTime(start + TTL - 1);
    expect(await service.evaluate("pair", next)).toMatchObject({ code: "HAND_BUSY" });
    vi.setSystemTime(start + TTL);
    expect(await service.evaluate("pair", next)).toMatchObject({ decision: "ask" });
    expect(await service.cancel("pair", other)).toEqual({ cancelled: false });
    expect(await service.call("pair", submit(replacement, toCancel))).toMatchObject({ recheck: { code: "HAND_STALE" } });
    vi.setSystemTime(start + 2 * TTL - 1);
    expect(await service.evaluate("pair", other)).toMatchObject({ code: "HAND_BUSY" });
    vi.setSystemTime(start + 2 * TTL);
    expect(await service.evaluate("pair", other)).toMatchObject({ decision: "ask" });
    expect(await service.cancel("pair", next)).toEqual({ cancelled: true });
    expect(execute).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

it("reserves the pairing quota before concurrent admissions and returns a cancelled slot only once", async () => {
  const { service } = fixture();
  try {
    const request = (i: number) => ({ ...input, sessionId: "s" + i % 4, callId: String(i) });
    for (let i = 0; i < 1999; i++) {
      const value = await service.evaluate("P", request(i));
      if (value.decision !== "ask") throw new Error("premature denial");
    }
    const race = () => Promise.all(Array.from({ length: 12 }, (_, i) => service.evaluate("P", request(2000 + i))));
    const results = await race();
    expect(results.filter(x => x.decision === "deny" && x.code === "HAND_BUSY")).toHaveLength(11);
    const index = results.findIndex(x => x.decision === "ask");
    expect(index).toBeGreaterThanOrEqual(0);
    service.deviceDisconnected("P");
    expect(await service.evaluate("Q", request(0))).toMatchObject({ decision: "ask" });
    expect(await service.evaluate("R", request(0))).toMatchObject({ decision: "ask" });
    expect(await service.cancel("P", request(2000 + index))).toEqual({ cancelled: true });
    expect(await service.cancel("P", request(2000 + index))).toEqual({ cancelled: false });
    expect((await race()).filter(x => x.decision === "ask")).toHaveLength(1);
  } finally { service.dispose(); }
});

it("binds the raw dictionary keys while masking collisions for review and both journal events", async () => {
  const { tools, service, events } = fixture();
  const execute = vi.fn(async (args: HandEvaluateParams["arguments"]) => ({
    status: "completed" as const, summary: "ok", modelOutput: [{ type: "json" as const, value: args }],
  }));
  tools.register({
    definition: { ...tools.registry.capture("demo")!.definition, name: "report",
      inputSchema: { type: "object", properties: { files: { type: "object" } } } },
    permission: { extractResources: () => [], evaluate: () => ({ kind: "ask", reason: "review", risk: "medium" }) },
    executor: { execute },
  });
  const request = (key: string) => ({ ...input, toolName: "report", arguments: { files: { [key]: "one", "token-ijklmnop": "two" } } });
  const first = request("token-abcdefgh");
  const next = request("token-qrstuvwx");
  const a = await service.evaluate("pair", first);
  const b = await service.evaluate("pair", next);
  if (a.decision !== "ask" || b.decision !== "ask") throw new Error("Expected two approvals");
  expect(a.digest).not.toBe(b.digest);
  expect(a.arguments).toEqual(b.arguments);
  expect(b.arguments).toEqual({ files: { "[REDACTED]": "one", "[REDACTED] (2)": "two" } });
  expect(await service.call("pair", submit(a, first))).toMatchObject({ recheck: { code: "HAND_STALE" } });
  const result = await service.call("pair", submit(b, next));
  expect(result).toMatchObject({ status: "completed", modelOutput: [{ type: "json", value: b.arguments }] });
  expect(execute).toHaveBeenCalledOnce();
  expect(execute).toHaveBeenCalledWith(next.arguments, expect.anything());
  expect(events().find(e => e.type === "tool/call")?.data).toMatchObject({ args: b.arguments });
  expect(events().find(e => e.type === "tool/result")?.data).toMatchObject({ modelOutput: [{ value: b.arguments }] });
  expect(JSON.stringify(events())).not.toContain("token-");
});

it("redacts approval reasons and denial messages without changing admission identity", async () => {
  const { service, rule, register, execute } = fixture();
  register("bash");
  const request = { ...input, toolName: "bash", arguments: { command: "pwd" } };
  rule.decision = { kind: "ask", reason: "check token-abcdefgh", risk: "medium" };
  const first = await service.evaluate("pair", request);
  expect(first).toMatchObject({ decision: "ask", reasons: [{ message: "check [REDACTED]" }] });
  expect(JSON.stringify(first)).not.toContain("token-abcdefgh");
  rule.decision = { kind: "ask", reason: "check token-ijklmnop", risk: "medium" };
  const again = await service.call("pair", submit(first, request));
  expect(again).toMatchObject({ recheck: { decision: "ask", reasons: [{ message: "check [REDACTED]" }] } });
  expect(execute).not.toHaveBeenCalled();
  rule.decision = { kind: "deny", code: "DENIED", reason: "stop token-abcdefgh" };
  expect(await service.evaluate("pair", request)).toMatchObject({ decision: "deny", message: "stop [REDACTED]" });
});

it("masks scripts, file paths and grant labels and withholds grants with a hidden scope", () => {
  const { tools } = fixture();
  const registration = tools.registry.capture("demo")!;
  const secret = "token-abcdefgh";
  const evaluate = (path: string) => evaluateAction(input, {
    decision: "ask", mode: "default", byGrant: false, args: {}, reasons: [], resources: [],
    summaries: [
      { kind: "process", access: "execute", cwd: "/" + secret, commandDigest: "digest", dynamic: true,
        script: { language: "python", source: "print('" + secret + "')", path: secret + ".py" } },
      { kind: "file", access: "read", targetKind: "file", path },
    ],
    suggestions: [{ suggestionId: "original", lifetime: "session", action: "file.read", access: "read",
      selector: { kind: "exact", canonicalPath: path }, label: "read " + secret,
      audience: { pluginId: "test.demo", permissionDomain: "demo", policyVersion: 1 } }],
  }, registration.definition, {
    deviceId: "pair", registrationId: registration.registrationId, sandbox: false, workspaceRoot: "/srv/work",
    ceiling: "default", capabilities: [], grants: [],
  });
  const visible = evaluate("/example");
  expect(JSON.stringify(visible)).not.toContain(secret);
  expect(visible).toMatchObject({
    resources: [{ cwd: "/[REDACTED]", script: { source: "print('[REDACTED]')", path: "[REDACTED].py" } }, { path: "/example" }],
    grantSuggestions: [{ label: "read [REDACTED]", selector: { canonicalPath: "/example" } }],
  });
  const hidden = evaluate("/" + secret);
  expect(JSON.stringify(hidden)).not.toContain(secret);
  expect(hidden).toMatchObject({ grantSuggestions: [], supportedLifetimes: ["once"] });
});

it.each(["source", "path"] as const)("masks the lender's reason and script %s without changing local approvals", async field => {
  const { service, tools, rule, register, port, execute, events } = fixture();
  const marker = "token-abcdefgh";
  const script = { language: "python" as const, [field]: marker };
  register("bash", script);
  rule.decision = { kind: "ask", reason: "check " + marker, risk: "medium" };
  const request = { ...input, toolName: "bash", arguments: { command: "python " + marker } };
  const preview = await service.evaluate("pair", request);
  if (preview.decision !== "ask") throw new Error("Expected approval");
  expect(await service.call("pair", submit(preview, request))).toMatchObject({ status: "completed" });
  const asked = events().find(event => event.type === "permission/asked")?.data;
  expect(asked).toMatchObject({ reasons: preview.reasons, resources: preview.resources });
  expect(JSON.stringify(asked)).not.toContain(marker);
  expect(execute).toHaveBeenCalledWith({ ...request.arguments, n: 3 }, expect.anything());

  const scope = tools.bindAgentScope("local", "main", () => new Set(["bash"]));
  const local: unknown[] = [];
  try {
    await tools.executeBatch([{ ...request, sessionId: "local", name: "bash", agentId: "main",
      turnId: "turn", stepId: "step", agentRunId: "run" }], {
      ...port.toolEnvironment, agentScopeToken: scope.token, permissionMode: () => "default",
      approvalBroker: { requestApproval: async q => ({ kind: "once", requestId: q.requestId, decidedAt: new Date().toISOString() }) },
      journal: {
        recordDispatch: async () => {}, checkpointBeforeBody: async () => {}, commitResult: async () => {},
        recordPermission: async (type, data) => { if (type === "permission/asked") local.push(data); },
      },
    });
    expect(local).toMatchObject([{ reasons: [{ message: "check " + marker }], resources: [{ script }] }]);
  } finally { scope.dispose(); }
});

it.each([true, false])("records only visible lender grants and retains local suggestion IDs (hidden=%s)", async hidden => {
  const { service, rule, events } = fixture();
  rule.decision = { kind: "allow" };
  rule.path = hidden ? "/outside/token-abcdefgh" : "/outside/ordinary";
  rule.label = "read token-abcdefgh";
  const preview = await service.evaluate("pair", input);
  if (preview.decision !== "ask") throw new Error("Expected approval");
  const suggestion = preview.grantSuggestions[0];
  const result = await service.call("pair", {
    ...submit(preview), ...(suggestion ? { sessionGrant: { suggestionId: suggestion.suggestionId } } : {}),
  });
  expect(result).toMatchObject({ status: "completed" });
  const asked = events().find(event => event.type === "permission/asked")?.data;
  expect(asked).toMatchObject({
    supportedLifetimes: hidden ? ["once"] : ["once", "session"],
    grantSuggestions: hidden ? [] : [{ label: "read [REDACTED]", selector: { canonicalPath: rule.path } }],
  });
  expect(JSON.stringify(asked)).not.toContain("token-abcdefgh");
  if (suggestion) {
    const decision = events().find(event => event.type === "permission/decided")?.data;
    if (!decision || typeof decision !== "object" || !("suggestionId" in decision)) throw new Error("Missing grant decision");
    expect(decision).toMatchObject({ kind: "session", suggestionId: expect.any(String) });
    expect(asked).toMatchObject({ grantSuggestions: [{ suggestionId: decision.suggestionId }] });
    expect(decision.suggestionId).not.toBe(suggestion.suggestionId);
  }
  expect((await service.evaluate("pair", { ...input, callId: "next" })).decision).toBe(hidden ? "ask" : "allow");
});

it.each(["bash", "pwsh"])("bounds the redacted %s intent before review without changing the executed action", async toolName => {
  const { service, register, execute, rule, events } = fixture();
  register(toolName);
  const intent = "verify token-abcdefgh " + "😀".repeat(300);
  const request = { ...input, toolName, arguments: { command: "pwd", intent } };
  const ask = await service.evaluate("pair", request);
  if (ask.decision !== "ask") throw new Error("Missing review");
  const text = String(ask.arguments.intent);
  expect(text).toMatch(/^verify \[REDACTED\] 😀+…\[truncated\]$/u);
  expect(text.length).toBeLessThanOrEqual(512);
  expect(text.length).toBeGreaterThanOrEqual(511);
  expect(await service.call("pair", submit(ask, request))).toMatchObject({ status: "completed" });
  expect(execute).toHaveBeenCalledWith({ command: "pwd", intent, n: 3 }, expect.anything());
  expect(JSON.stringify(events())).not.toMatch(/handIntent|token-abcdefgh/);
  rule.decision = { kind: "allow" };
  const allowed = await service.evaluate("pair", { ...request, callId: "allowed" });
  expect(allowed).toMatchObject({ decision: "allow" });
  expect(allowed).not.toHaveProperty("arguments.intent");
});

it.each(["bash", "pwsh"])("returns a redacted, bounded %s command only for review and keeps it out of the hand journal", async toolName => {
  const { service, register, execute, rule, events } = fixture();
  register(toolName);
  const command = "echo token-abcdefgh " + "😀".repeat(3000);
  const request = { ...input, toolName, arguments: { command } };
  const ask = await service.evaluate("pair", request);
  if (ask.decision !== "ask") throw new Error("Missing review");
  const text = String(ask.arguments.command);
  expect(text).toMatch(/^echo \[REDACTED\] 😀+…\[truncated\]$/u);
  expect(text.length).toBeLessThanOrEqual(4096);
  expect(text.length).toBeGreaterThanOrEqual(4095);
  expect(await service.call("pair", submit(ask, request))).toMatchObject({ status: "completed" });
  expect(execute).toHaveBeenCalledWith({ command, n: 3 }, expect.anything());
  expect(events().find(event => event.type === "tool/call")?.data).toMatchObject({ args: { command: "[REDACTED]" } });
  expect(JSON.stringify(events())).not.toContain("echo ");
  rule.decision = { kind: "allow" };
  expect(await service.evaluate("pair", { ...request, callId: "allow" })).toMatchObject({ decision: "allow", arguments: { command: "[REDACTED]" } });
});

it("renews only the expired number, preserving the timely answer and session grant for this caller only", async () => {
  vi.useFakeTimers();
  try {
    const { service, rule, execute, events } = fixture();
    rule.path = "/srv/outside";
    rule.decision = { kind: "allow" };
    const value = await service.evaluate("pair", input);
    if (value.decision !== "ask") throw new Error("Expected ask");
    const suggestionId = value.grantSuggestions[0]!.suggestionId;
    const askedAt = Date.now() + 30_000;
    vi.setSystemTime(value.expiresAt + 10_000);
    const params: HandCallParams = {
      ...submit(value), sessionGrant: { suggestionId },
      decision: { kind: "manual", askedAt, decidedAt: Date.now(), digest: value.digest },
    };
    const response = await service.call("pair", params);
    if (!("recheck" in response) || response.recheck.decision !== "ask") throw new Error("Expected renewal");
    expect(response.recheck).toMatchObject({ digest: value.digest, grantSuggestions: [{ suggestionId }] });
    expect(response.recheck.evaluationId).not.toBe(value.evaluationId);
    expect(execute).not.toHaveBeenCalled();
    expect(await service.call("pair", { ...params, evaluationId: response.recheck.evaluationId })).toMatchObject({ status: "completed", approvalMode: "session" });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(events().filter(event => event.type === "permission/grant-added")).toHaveLength(1);
    const next = { ...input, callId: "call-b" };
    expect(await service.evaluate("pair", next)).toMatchObject({ decision: "allow" });
    expect(await service.evaluate("pair", { ...next, sessionId: "other" })).toMatchObject({ decision: "ask" });
  } finally { vi.useRealTimers(); }
});

it.each([true, false])("only advertises a saved output, storage available = %s", async storageAvailable => {
  const { service, rule, start, read, execute, artifacts } = fixture();
  rule.storageAvailable = storageAvailable;
  rule.output = "a😀调用".repeat(30_000);
  rule.decision = { kind: "allow" };
  const params = submit(await service.evaluate("pair", input));
  const result = await service.call("pair", params);
  if ("recheck" in result) throw new Error("Unexpected recheck");
  expect(result.status).toBe("completed");
  expect(result.modelOutput[0]).toMatchObject({ type: "text", text: expect.stringContaining("a😀调用") });
  if (!storageAvailable) {
    expect(result.outputId).toBeUndefined();
    expect(artifacts.size).toBe(0);
    return;
  }
  service.dispose();
  const reboot = start();
  expect(await reboot.result("pair", input)).toEqual({ found: false });
  expect(await reboot.call("pair", params)).toMatchObject({ recheck: { code: "HAND_STALE" } });
  expect(execute).toHaveBeenCalledTimes(1);
  const id = result.outputId!;
  expect(id).toMatch(/^out_/);
  const request = { id, sessionId: input.sessionId, length: 2 };
  expect(await reboot.readOutput("pair", request, read)).toEqual({ text: "a", offset: 0, nextOffset: 1, eof: false });
  expect(await reboot.readOutput("pair", { ...request, offset: 1 }, read)).toMatchObject({ text: "😀", nextOffset: 5 });
  expect(await reboot.readOutput("pair", { ...request, offset: Buffer.byteLength(rule.output) - 3, length: 3 }, read)).toMatchObject({ text: "用", eof: true });
  await expect(reboot.readOutput("other", request, read)).rejects.toThrow("Wrong session");
  await expect(reboot.readOutput("pair", { ...request, sessionId: "other" }, read)).rejects.toThrow("Wrong session");
  await expect(reboot.readOutput("pair", { ...request, id: `${id}x` }, read)).rejects.toThrow("not available");
  await expect(reboot.readOutput("pair", { ...request, length: 65537 }, read)).rejects.toThrow("range");
});
