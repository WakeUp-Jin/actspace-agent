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
  const eligible = vi.fn(async () => policy.allowed);
  const host = new HostComputerUse(provider, new NodeArtifactStore(root), () => true, () => true,
    new ApplicationApprovals(grants), eligible);
  const broker = new HostApprovalBroker();
  const runtime = new ToolRuntime();
  let frameId = "";
  runtime.register({
    definition: {
      abiVersion: 2, pluginId: "actspace.computer-use", name: "computer_use", definitionVersion: 2, description: "Fixture",
      inputSchema: { type: "object", additionalProperties: false, required: ["action"], properties: {
        x: { type: "number" }, y: { type: "number" }, frameId: { type: "string" }, requestDirect: { type: "boolean" },
        action: { type: "string" }, application: { type: "string" }, bringToFront: { type: "boolean" }, purpose: { type: "string" },
      } },
      effects: [{ capabilityId: "computer-use", mode: "use", resourceScope: null }],
      modes: ["agent"], concurrency: "exclusive", sensitiveArgumentPaths: [], resultSchemaVersion: 1,
    },
    permission: { extractResources: () => [], evaluate: () => ({ kind: "allow" }) },
    executor: { async execute(args, caller) {
      if (!isComputerUseAction(args) || (args.action !== "screenshot" && args.action !== "click")) throw new Error("Invalid fixture");
      const result = await host.port.execute(caller, args);
      if (result.ok) frameId = result.frame.frameId;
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
  const turn = async (execute: (capture: (app?: string, bringToFront?: boolean) => Promise<string>, click: (direct?: boolean) => Promise<string>) => Promise<void>, sessionId = "one") => {
    const run = { sessionId, agentRunId: "run", taskId: "task", signal: new AbortController().signal, main: true };
    host.admit(context, sessionId)!(run.taskId);
    await host.scope.run(run, async () => {
      host.scope.request({ ...run, mode: "agent", routeId: "default", model: "vision" });
      const invoke = async (args: Record<string, string | boolean | number>) => {
        const [result] = await runtime.executeBatch([{ ...run, callId: "call" + ++counter, turnId: "t", stepId: "step",
          name: "computer_use", arguments: args }], env);
        return result!.summary;
      };
      await execute((app, bringToFront) => invoke({ action: "screenshot", ...(bringToFront ? { bringToFront } : {}), ...(app ? { application: app, purpose: "整理待办" } : {}) }),
        direct => invoke({ action: "click", x: 8, y: 9, frameId, ...(direct ? { requestDirect: true } : {}) }));
    });
  };
  async function pending() {
    await vi.waitFor(() => expect(broker.list()).toHaveLength(1), { interval: 5 });
    const { sessionId, requestId } = broker.list()[0]!;
    return { sessionId, requestId };
  }
  return { root, policy, eligible, permissions, provider, select, context, grants, host, broker, autoReview, events, turn, pending,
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

it.each(["allow", "deny", "substitute", "stop", "ineligible"])("combines opening and persistent control, remembering only after verified binding: %s", async scenario => {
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
    expect(f.host.preview(f.context, q.sessionId, q.requestId)).toMatchObject({ needsOpen: true, openAndControl: true, windows: [] });
    expect(() => f.host.decide(f.context, { ...q, decision: "open" }, f.broker)).toThrow();
    expect(openApplication).not.toHaveBeenCalled();
    expect(() => f.host.decide(f.context, { ...q, decision: "choose" }, f.broker)).toThrow();
    if (scenario === "ineligible") f.policy.allowed = false;
    if (scenario === "stop") await f.host.control("stop", f.context, q.sessionId, async () => "vision");
    else f.host.decide(f.context, { ...q, decision: scenario === "deny" ? "deny" : "always" }, f.broker);
    if (scenario === "allow") {
      expect(await call).toBe("captured");
      expect(f.broker.list()).toHaveLength(0);
      expect(await f.grants.has(notes)).toBe(true);
    } else {
      expect(await call).not.toBe("captured");
      expect(f.select).not.toHaveBeenCalled();
      expect(await f.grants.has(notes)).toBe(false);
    }
    expect(openApplication).toHaveBeenCalledTimes(["allow", "substitute"].includes(scenario) ? 1 : 0);
  });
});

it.each(["default", "auto-review", "full-access"] as const)("reopens without a prompt with previous access in %s", async mode => {
  const f = await setup();
  f.setMode(mode);
  if (mode !== "full-access") await f.grants.remember(notes);
  f.provider.resolveApplication.mockResolvedValueOnce({ id: notes, name: "Notes", windows: [], needsOpen: true });
  Object.assign(f.provider, { openApplication: async () => ({ id: notes, name: "Notes", windows: [primary] }) });
  await f.turn(async capture => {
    expect(await capture("Notes")).toBe("captured");
    expect(f.broker.list()).toHaveLength(0);
    expect(f.provider.captures).toHaveLength(1);
    expect(f.autoReview).not.toHaveBeenCalled();
  });
  expect(await f.grants.has(notes)).toBe(mode !== "full-access");
});

it("only asks for the window after a combined approval and reuses the grant on a cold restart", async () => {
  const f = await setup();
  const closed = { id: notes, name: "Notes", windows: [], needsOpen: true as const };
  f.provider.resolveApplication.mockResolvedValueOnce(closed);
  Object.assign(f.provider, { openApplication: async () => ({ id: notes, name: "Notes", windows: [primary, secondary] }) });
  await f.turn(async capture => {
    const result = capture("Notes");
    f.host.decide(f.context, { ...await f.pending(), decision: "always" }, f.broker);
    const q = await f.pending();
    expect(f.host.preview(f.context, q.sessionId, q.requestId)).toMatchObject({ alreadyAllowed: true });
    expect(await f.grants.has(notes)).toBe(false);
    f.host.decide(f.context, { ...q, decision: "choose", windowIndex: 1 }, f.broker);
    expect(await result).toBe("captured");
    expect(await f.grants.has(notes)).toBe(true);
  });
  const next = await setup(f.root);
  next.provider.resolveApplication.mockResolvedValueOnce(closed);
  Object.assign(next.provider, { openApplication: async () => ({ id: notes, name: "Notes", windows: [primary] }) });
  await next.turn(async capture => {
    expect(await capture("Notes")).toBe("captured");
    expect(next.events).toHaveLength(0);
  }, "second");
});

it("does not launch on a stale full-access decision", async () => {
  const f = await setup();
  f.setMode("full-access");
  f.provider.resolveApplication.mockResolvedValueOnce({ id: notes, name: "Notes", windows: [], needsOpen: true });
  const openApplication = vi.fn();
  Object.assign(f.provider, { openApplication });
  f.eligible.mockResolvedValueOnce(true).mockImplementationOnce(async () => {
    f.setMode("default");
    return true;
  });
  await f.turn(async capture => {
    expect(await capture("Notes")).not.toBe("captured");
  });
  expect(openApplication).not.toHaveBeenCalled();
  expect(await f.grants.has(notes)).toBe(false);
});

it("reobserves the same window when the first capture is covered and the model repeats the app name", async () => {
  const f = await setup();
  await f.grants.remember(calendar);
  f.provider.beforeCapture = vi.fn().mockRejectedValueOnce(new ComputerUseProviderError("occluded", "not_sent"));
  await f.turn(async capture => {
    const first = await capture("酷狗音乐");
    const second = await capture("酷狗音乐");
    expect([first, second]).toEqual(["feedback_unavailable", "captured"]);
    expect(f.provider.resolveApplication).toHaveBeenCalledOnce();
    expect(f.select).toHaveBeenCalledOnce();
    expect(f.provider.inputs).toEqual([]);
    expect(f.broker.list()).toEqual([]);
  });
  expect(f.provider.releases).toBe(1);
});

it("retains a covered first observation past the next named capture and releases it at turn end", async () => {
  const f = await setup();
  await f.grants.remember(calendar);
  const normal = f.provider.image;
  const covered = { ...normal, occluded: true as const };
  f.provider.image = covered;
  await f.turn(async capture => {
    expect(await capture("酷狗音乐")).toBe("captured");
    f.provider.image = normal;
    expect(await capture("酷狗音乐")).toBe("captured");
    expect(f.select).toHaveBeenCalledOnce();
    expect(f.provider.captures).toEqual([0, 0]);
    expect(f.provider.inputs).toHaveLength(0);
    expect(f.provider.releases).toBe(0);
  });
  expect(f.provider.releases).toBe(1);
  expect(await f.host.control("getState", f.context, "one", async () => "vision")).toMatchObject({ status: "idle" });
});

it("keeps the approved window when the model repeats the app name across a takeover", async () => {
  const f = await setup();
  await f.grants.remember(notes);
  let resume!: () => void;
  f.select.mockImplementation(async options => {
    resume = options.onResume!;
    const target = await FakeComputerUseProvider.prototype.select.call(f.provider, options);
    return { ...target, resume: vi.fn() };
  });
  await f.turn(async capture => {
    expect(await capture("Notes")).toBe("captured");
    f.provider.emit("target_in_use");
    expect(await capture("Calendar")).toBe("paused");
    const waiting = capture("Notes");
    resume();
    expect(await waiting).toBe("captured");
    expect(f.provider.captures).toEqual([0, 0]);
    expect(f.provider.resolveApplication).toHaveBeenCalledOnce();
    expect(f.select).toHaveBeenCalledOnce();
    expect(f.broker.list()).toHaveLength(0);
  });
});

async function directFixture() {
  const f = await setup();
  const select = FakeComputerUseProvider.prototype.select.bind(f.provider);
  const commit = vi.fn(async (_choice: "guide" | "direct-once") => {});
  f.select.mockImplementation(async options => ({
    ...await select(options), title: "Notes", resume() {}, prepareDirect: async () => ({ canGuide: true, commit }),
  }));
  f.policy.mode = "full-access";
  return { ...f, commit };
}

it.each(["direct-once", "guide", "deny"] as const)("routes %s to the initiating desktop, including full access", async decision => {
  const f = await directFixture();
  await f.turn(async (capture, click) => {
    expect(await capture("Notes")).toBe("captured");
    expect(await click()).toBe("captured");
    const result = click(true);
    const q = await f.pending();
    expect(f.host.preview(f.context, q.sessionId, q.requestId)).toMatchObject({
      name: "Notes", purpose: "整理待办", direct: { action: "click", canGuide: true }, windows: [],
    });
    expect(f.commit).not.toHaveBeenCalled();
    expect(() => f.broker.decide(q.sessionId, q.requestId, "once")).toThrow();
    const answer = { ...q, decision };
    expect(() => f.host.decide({ ...f.context, connectionId: "other" }, answer, f.broker)).toThrow();
    expect(() => f.host.decide(f.context, { ...answer, decision: "always" }, f.broker)).toThrow();
    expect(() => f.host.decide(f.context, { ...answer, decision: "choose" }, f.broker)).toThrow();
    expect(() => f.host.decide(f.context, { ...answer, windowIndex: 0 }, f.broker)).toThrow();
    f.host.decide(f.context, answer, f.broker);
    expect(() => f.host.decide(f.context, answer, f.broker)).toThrow();
    if (decision === "deny") {
      expect(await result).not.toBe("captured");
      expect(f.commit).not.toHaveBeenCalled();
    } else {
      expect(await result).toBe("captured");
      expect(f.commit).toHaveBeenCalledExactlyOnceWith(decision);
      expect(await click(true)).toBe("forbidden");
    }
    expect(f.provider.inputs).toHaveLength(1);
    expect(await f.grants.has(notes)).toBe(false);
  });
});

it.each(["stop", "pause", "policy"] as const)("withdraws pending system input on %s and ignores late approvals", async change => {
  const f = await directFixture();
  await f.grants.remember(notes);
  f.policy.mode = "auto-review";
  await f.turn(async (capture, click) => {
    await capture("Notes");
    await click();
    const result = click(true);
    const q = await f.pending();
    if (change === "policy") f.setMode("default");
    else await f.host.control(change, f.context, q.sessionId, async () => "vision");
    await vi.waitFor(() => expect(f.broker.list()).toHaveLength(0));
    expect(() => f.host.decide(f.context, { ...q, decision: "direct-once" }, f.broker)).toThrow();
    if (change === "pause") {
      expect(await f.host.control("getState", f.context, q.sessionId, async () => "vision")).toMatchObject({ status: "paused" });
      await f.host.control("resume", f.context, q.sessionId, async () => "vision");
      expect(await result).toBe("captured");
    } else await result;
    expect(f.commit).not.toHaveBeenCalled();
    expect(f.autoReview).not.toHaveBeenCalled();
  });
});

it("expires the direct question after 30 seconds, without falling back to a persistent app grant", async () => {
  const f = await directFixture();
  const expired = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const timers = vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => ms === 30_000 ? expired.signal : timeout(ms));
  try {
    await f.turn(async (capture, click) => {
      await capture("Notes");
      await click();
      const result = click(true);
      const q = await f.pending();
      expect(timers).toHaveBeenCalledWith(30_000);
      expired.abort();
      expect(f.host.preview(f.context, q.sessionId, q.requestId)).toBeNull();
      expect(() => f.host.decide(f.context, { ...q, decision: "direct-once" }, f.broker)).toThrow();
      expect(await result).toBe("cancelled");
      expect(f.broker.list()).toHaveLength(0);
      expect(f.commit).not.toHaveBeenCalled();
      expect(await f.grants.has(notes)).toBe(false);
    });
  } finally { timers.mockRestore(); }
});

it("presents a named window once and reuses the independent binding after switching away", async () => {
  const f = await setup();
  await f.grants.remember(notes);
  await f.turn(async capture => {
    expect(await capture("Notes", true)).toBe("captured");
    expect(await capture("Notes", true)).toBe("captured");
    expect(await capture("Notes")).toBe("captured");
    expect(f.select).toHaveBeenCalledOnce();
    expect(f.select).toHaveBeenCalledWith(expect.objectContaining({
      bringToFront: true, sessionFeedback: true, mode: "background",
    }));
    expect(f.provider.resolveApplication).toHaveBeenCalledOnce();
    f.provider.resolveApplication.mockResolvedValueOnce({ id: notes, name: "Notes", windows: [secondary, primary] });
    expect(await capture("com.apple.Notes", true)).toBe("captured");
    expect(f.select).toHaveBeenCalledOnce();
    expect(f.provider.inputs).toHaveLength(0);
  });
});

it("uses the presentation hint only for opening if the app needs a window", async () => {
  const f = await setup();
  await f.grants.remember(notes);
  f.provider.resolveApplication.mockResolvedValueOnce({ id: notes, name: "Notes", windows: [], needsOpen: true });
  const openApplication = vi.fn(async () => ({ id: notes, name: "Notes", windows: [primary] }));
  Object.assign(f.provider, { openApplication });
  await f.turn(async capture => {
    expect(await capture("Notes", true)).toBe("captured");
    expect(await capture("Notes", true)).toBe("captured");
    expect(openApplication).toHaveBeenCalledOnce();
    expect(openApplication).toHaveBeenCalledWith("Notes", notes, expect.any(AbortSignal), true);
    expect(f.select.mock.calls[0]?.[0].bringToFront).toBeUndefined();
  });
});
