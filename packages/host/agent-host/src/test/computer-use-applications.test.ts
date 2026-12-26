import { chmod, link, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ComputerUseProviderError, isComputerUseAction, type ComputerUseApplication } from "@actspace/computer-use";
import { FakeComputerUseProvider } from "@actspace/computer-use/testing";
import { homePath } from "@actspace/shared";
import type { PermissionMode } from "@actspace/shared/runtime-v2";
import { ToolRuntime, type ToolPreparedEnvironment } from "@actspace/tool-runtime";
import { HostApprovalBroker } from "../approval.js";
import { HostComputerUse } from "../computer-use.js";
import { ApplicationApprovals, ApplicationGrants } from "../computer-use-applications.js";
import { NodeArtifactStore } from "../node-ports/artifact-store.js";
import type { HostRequestContext } from "../server.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const notes = "a".repeat(64), calendar = "b".repeat(64);
const primary = { id: "1".repeat(128), title: "private title" };
const secondary = { id: "2".repeat(128), title: "other private title" };

async function setup(reopen?: string) {
  const root = reopen ?? await mkdtemp(join(tmpdir(), "actspace-approval-"));
  if (!reopen) roots.push(root);
  const context: HostRequestContext = {
    localDesktop: true, deviceId: "local-desktop", connectionId: "local",
    onClose: vi.fn(), notify: vi.fn(), afterReply: vi.fn(),
  };
  const policy = { mode: "default" as PermissionMode, allowed: true, auto: true, multi: false };
  const permissions = { accessibility: true, screenRecording: true };
  const provider = Object.assign(new FakeComputerUseProvider(), {
    permissions: vi.fn(async () => permissions),
    resolveApplication: vi.fn(async (name: string): Promise<ComputerUseApplication> => ({
      id: name === "Notes" ? notes : calendar, name, windows: policy.multi ? [primary, secondary] : [primary],
    })),
  });
  const select = vi.spyOn(provider, "select");
  const grants = new ApplicationGrants(root);
  const host = new HostComputerUse(provider, new NodeArtifactStore(root), () => true, () => true,
    new ApplicationApprovals(grants), async () => policy.allowed);
  const broker = new HostApprovalBroker();
  const runtime = new ToolRuntime();
  runtime.register({
    definition: {
      abiVersion: 2, pluginId: "actspace.computer-use", name: "computer_use", definitionVersion: 2, description: "Fixture",
      inputSchema: { type: "object", additionalProperties: false, required: ["action"], properties: {
        action: { type: "string" }, application: { type: "string" }, purpose: { type: "string" },
      } },
      effects: [{ capabilityId: "computer-use", mode: "use", resourceScope: null }],
      modes: ["agent"], concurrency: "exclusive", sensitiveArgumentPaths: [], resultSchemaVersion: 1,
    },
    permission: { extractResources: () => [], evaluate: () => ({ kind: "allow" }) },
    executor: { async execute(args, caller) {
      if (!isComputerUseAction(args) || args.action !== "screenshot") throw new Error("Invalid fixture");
      const result = await host.port.execute(caller, args);
      return { status: "completed", summary: result.ok ? "captured" : result.code, modelOutput: [{ type: "text", text: "fixture" }] };
    } },
  });
  const events: unknown[] = [];
  const autoReview = vi.fn(async () => ({ approved: policy.auto }));
  const changes = new Set<() => void>();
  const env: ToolPreparedEnvironment = {
    runScope: host.scope, workspaceRoot: root, approvalBroker: broker, approvalTimeoutMs: 2500,
    autoReview, permissionMode: () => policy.mode,
    subscribePermissionMode(listener) { changes.add(listener); return () => { changes.delete(listener); }; },
    hostCapabilities: new Set(["computer-use"]),
    capabilitySet: { ids: [], has: () => false, get: () => { throw new Error("No extra capabilities"); } },
    createArtifact: async () => { throw new Error("No artifacts"); },
    journal: { async recordDispatch() {}, async checkpointBeforeBody() {}, async commitResult() {},
      async recordPermission(type, data) { events.push({ type, data }); } },
  };
  let counter = 0;
  const turn = async (execute: (capture: (app?: string) => Promise<string>) => Promise<void>, sessionId = "one") => {
    const run = { sessionId, agentRunId: "run", taskId: "task", signal: new AbortController().signal, main: true };
    host.admit(context, sessionId)!(run.taskId);
    await host.scope.run(run, async () => {
      host.scope.request({ ...run, mode: "agent", routeId: "default", model: "vision" });
      await execute(async app => {
        const args = { action: "screenshot", ...(app ? { application: app, purpose: "整理待办" } : {}) };
        const [result] = await runtime.executeBatch([{ ...run, callId: "call" + ++counter, turnId: "t", stepId: "step",
          name: "computer_use", arguments: args }], env);
        return result!.summary;
      });
    });
  };
  async function pending() {
    await vi.waitFor(() => expect(broker.list()).toHaveLength(1), { interval: 5 });
    const { sessionId, requestId } = broker.list()[0]!;
    return { sessionId, requestId };
  }
  return { root, policy, permissions, provider, select, context, grants, host, broker, autoReview, events, turn, pending,
    setMode(mode: PermissionMode) { policy.mode = mode; for (const notify of changes) notify(); } };
}

it("saves only an explicitly accepted signed identity across sessions and restart, and asks separately for another app", async () => {
  const f = await setup();
  await f.turn(async capture => {
    const first = capture("Notes");
    const q = await f.pending();
    expect(f.host.preview(f.context, q.sessionId, q.requestId)).toEqual({ name: "Notes", purpose: "整理待办", windows: [], alreadyAllowed: false });
    expect(await f.host.control("getState", f.context, q.sessionId, async () => "vision")).toEqual({ status: "idle" });
    expect(f.provider.captures).toHaveLength(0);
    expect(() => f.broker.decide(q.sessionId, q.requestId, "once")).toThrow();
    const answer = { ...q, decision: "always" } as const;
    expect(() => f.host.decide({ ...f.context, connectionId: "other" }, answer, f.broker)).toThrow();
    expect(() => f.host.decide(f.context, { ...answer, windowIndex: 0 }, f.broker)).toThrow();
    f.host.decide(f.context, answer, f.broker);
    expect(() => f.host.decide(f.context, answer, f.broker)).toThrow();
    expect(await first).toBe("captured");
    expect(await capture()).toBe("captured");
    expect(f.select).toHaveBeenCalledOnce();
  });
  expect(f.provider.releases).toBe(1);
  const file = homePath(f.root, "computerUseApplications");
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ version: 1, applications: [notes] });
  if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect(JSON.stringify(f.events)).not.toContain(primary.title);
  expect(f.events).toMatchObject([{ type: "permission/asked" }, { type: "permission/decided" }]);
  const next = await setup(f.root);
  await next.turn(async capture => {
    expect(await capture("Notes")).toBe("captured");
    const change = capture("Calendar");
    next.host.decide(next.context, { ...await next.pending(), decision: "deny" }, next.broker);
    expect(await change).toBe("forbidden");
    expect(await capture("Calendar")).toBe("cancelled");
    expect(next.provider.captures).toHaveLength(1);
    expect(await next.grants.has(calendar)).toBe(false);
  }, "two");
  await next.grants.reset();
  expect(await new ApplicationGrants(f.root).has(notes)).toBe(false);
});

it.each(["full-access", "auto-review"] as const)("restricts %s to the current mode and never adds a permanent grant", async mode => {
  const f = await setup();
  f.setMode(mode);
  await f.turn(async capture => {
    expect(await capture("Notes")).toBe("captured");
    expect(f.autoReview).toHaveBeenCalledTimes(mode === "auto-review" ? 1 : 0);
    expect(f.broker.list()).toHaveLength(0);
    f.setMode("default");
    expect(await capture()).toBe("forbidden");
  });
  expect(await f.grants.has(notes)).toBe(false);
});

it("falls back to a local decision after automatic review, invalidating it when the permission mode changes", async () => {
  const f = await setup();
  f.policy.auto = false;
  f.setMode("auto-review");
  await f.turn(async capture => {
    const first = capture("Notes");
    const q = await f.pending();
    expect(f.autoReview).toHaveBeenCalledOnce();
    f.setMode("full-access");
    expect(await first).toBe("captured");
    expect(() => f.host.decide(f.context, { ...q, decision: "always" }, f.broker)).toThrow();
    expect(await f.grants.has(notes)).toBe(false);
  });
});

it.each(["default", "full-access", "auto-review"] as const)("requires an exact choice for multiple windows in %s and never records titles", async mode => {
  const f = await setup();
  f.setMode(mode);
  f.policy.multi = true;
  await f.turn(async capture => {
    const first = capture("Notes");
    const q = await f.pending();
    const decision = mode === "full-access" ? "choose" : "always";
    expect(f.host.preview(f.context, q.sessionId, q.requestId)?.windows).toEqual([primary.title, secondary.title]);
    expect(f.autoReview).not.toHaveBeenCalled();
    for (const windowIndex of [undefined, -1, 2, 0.1]) {
      expect(() => f.host.decide(f.context, { ...q, decision, windowIndex }, f.broker)).toThrow();
    }
    f.host.decide(f.context, { ...q, decision, windowIndex: 1 }, f.broker);
    expect(await first).toBe("captured");
    expect(f.select).toHaveBeenCalledWith(expect.objectContaining({
      mode: "background", target: { applicationId: notes, windowId: secondary.id },
    }));
    expect(await f.grants.has(notes)).toBe(mode !== "full-access");
    expect(JSON.stringify(f.events)).not.toContain("private title");
  });
});

it.each(["accessibility", "screenRecording"] as const)("refuses missing %s before even resolving a target in full access", async key => {
  const f = await setup();
  f.setMode("full-access");
  f.permissions[key] = false;
  await f.turn(async capture => {
    expect(await capture("Notes")).toBe(key === "accessibility" ? "input_denied" : "screen_denied");
    expect(f.provider.resolveApplication).not.toHaveBeenCalled();
    expect(f.select).not.toHaveBeenCalled();
  });
});

it.each(["stop", "reset", "emergency_stop"] as const)("blocks stale answers and further binding in the same run after %s", async reason => {
  const f = await setup();
  await f.grants.remember(notes);
  await f.turn(async capture => {
    expect(await capture("Notes")).toBe("captured");
    const change = capture("Calendar");
    const q = await f.pending();
    if (reason === "emergency_stop") f.provider.emit(reason);
    else if (reason === "stop") await f.host.control("stop", f.context, "one", async () => "vision");
    else { await f.host.release(); await f.grants.reset(); }
    await change;
    expect(f.broker.list()).toHaveLength(0);
    expect(() => f.host.decide(f.context, { ...q, decision: "always" }, f.broker)).toThrow();
    f.setMode("full-access");
    expect(await capture("Notes")).toBe("cancelled");
    expect(f.provider.captures).toHaveLength(1);
    expect(f.provider.releases).toBe(1);
  });
});

it.each(["target_lost", "ineligible"] as const)("never persists an answer when admission fails due to %s", async reason => {
  const f = await setup();
  await f.turn(async capture => {
    const call = capture("Notes");
    const q = await f.pending();
    if (reason === "ineligible") f.policy.allowed = false;
    else f.provider.beforeSelect = async () => { throw new ComputerUseProviderError("target_lost"); };
    f.host.decide(f.context, { ...q, decision: "always" }, f.broker);
    expect(await call).toBe(reason === "ineligible" ? "forbidden" : "target_lost");
    expect(f.provider.captures).toHaveLength(0);
    expect(await f.grants.has(notes)).toBe(false);
  });
});

it("rejects shared grant files on reopen, including files with another hard link", async () => {
  const { root, grants } = await setup();
  const file = homePath(root, "computerUseApplications");
  await grants.remember(notes);
  expect(await new ApplicationGrants(root).has(notes)).toBe(true);
  if (process.platform !== "win32") {
    await chmod(file, 0o644);
    expect(await new ApplicationGrants(root).has(notes)).toBe(false);
    await chmod(file, 0o600);
    expect(await new ApplicationGrants(root).has(notes)).toBe(true);
  }
  await link(file, join(root, "second-link.json"));
  expect(await new ApplicationGrants(root).has(notes)).toBe(false);
});

it("does not honor an invalid or partially corrupt local allowlist", async () => {
  const { root } = await setup();
  for (const content of ["{", JSON.stringify({ version: 1, applications: [notes, "bad"] })]) {
    await writeFile(homePath(root, "computerUseApplications"), content, { mode: 0o600 });
    expect(await new ApplicationGrants(root).has(notes)).toBe(false);
  }
});

it("does not bind a new target from a stale approval after the old window closes", async () => {
  const f = await setup();
  await f.grants.remember(notes);
  await f.turn(async capture => {
    expect(await capture("Notes")).toBe("captured");
    const change = capture("Calendar");
    const q = await f.pending();
    f.provider.emit("target_lost");
    f.host.decide(f.context, { ...q, decision: "always" }, f.broker);
    expect(await change).toBe("target_lost");
    expect(f.select).toHaveBeenCalledOnce();
    expect(await f.grants.has(calendar)).toBe(false);
  });
});

it.each(["allow", "deny", "substitute", "stop", "ineligible"])("separates opening a window from capture approval: %s", async scenario => {
  const f = await setup();
  const app = { id: notes, name: "Notes", windows: [], needsOpen: true as const };
  f.provider.resolveApplication.mockResolvedValueOnce(app);
  const openApplication = vi.fn(async () => ({
    id: scenario === "substitute" ? calendar : notes, name: "Notes", windows: [primary],
  }));
  Object.assign(f.provider, { openApplication });
  await f.turn(async capture => {
    const call = capture("Notes");
    const q = await f.pending();
    expect(f.host.preview(f.context, q.sessionId, q.requestId)).toMatchObject({ needsOpen: true, windows: [] });
    expect(openApplication).not.toHaveBeenCalled();
    expect(() => f.host.decide(f.context, { ...q, decision: "always" }, f.broker)).toThrow();
    if (scenario === "ineligible") f.policy.allowed = false;
    if (scenario === "stop") await f.host.control("stop", f.context, q.sessionId, async () => "vision");
    else f.host.decide(f.context, { ...q, decision: scenario === "deny" ? "deny" : "open" }, f.broker);
    if (scenario === "allow") {
      const next = await f.pending();
      expect(next.requestId).not.toBe(q.requestId);
      expect(await f.grants.has(notes)).toBe(false);
      expect(f.select).not.toHaveBeenCalled();
      f.host.decide(f.context, { ...next, decision: "always" }, f.broker);
      expect(await call).toBe("captured");
    } else {
      expect(await call).not.toBe("captured");
      expect(f.select).not.toHaveBeenCalled();
      expect(await f.grants.has(notes)).toBe(false);
    }
    expect(openApplication).toHaveBeenCalledTimes(["allow", "substitute"].includes(scenario) ? 1 : 0);
  });
});

it.each(["default", "auto-review", "full-access"] as const)("requires a handoff after reopening even with previous access in %s", async mode => {
  const f = await setup();
  f.setMode(mode);
  if (mode !== "full-access") await f.grants.remember(notes);
  f.provider.resolveApplication.mockResolvedValueOnce({ id: notes, name: "Notes", windows: [], needsOpen: true });
  Object.assign(f.provider, { openApplication: async () => ({ id: notes, name: "Notes", windows: [primary] }) });
  await f.turn(async capture => {
    const call = capture("Notes");
    f.host.decide(f.context, { ...await f.pending(), decision: "open" }, f.broker);
    const q = await f.pending();
    expect(f.host.preview(f.context, q.sessionId, q.requestId)).toMatchObject({ afterOpen: true, alreadyAllowed: true });
    expect(f.provider.captures).toHaveLength(0);
    f.host.decide(f.context, { ...q, decision: "choose" }, f.broker);
    expect(await call).toBe("captured");
    expect(f.autoReview).not.toHaveBeenCalled();
  });
  expect(await f.grants.has(notes)).toBe(mode !== "full-access");
});
