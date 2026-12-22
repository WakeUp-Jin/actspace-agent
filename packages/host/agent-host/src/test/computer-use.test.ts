import { expect, it, vi } from "vitest";
import { FakeComputerUseProvider } from "@actspace/computer-use/testing";
import type { ModelInputKind } from "@actspace/shared";
import { fixtureRpc } from "./rpc-fixture.js";
import { fixture } from "../node-ports/test/model-settings.js";
import { HostMethodRegistry, type HostRpcOptions } from "../rpc.js";
import { HostArtifacts } from "../artifacts.js";
import { HostUploads } from "../uploads.js";
import { createHostComputerUse, HostComputerUse } from "../computer-use.js";
import { trustedDesktop, type HostRequestContext } from "../server.js";
import { NodeArtifactStore } from "../node-ports/artifact-store.js";

function setup() {
  let enabled = true;
  const provider = new FakeComputerUseProvider();
  const store = new NodeArtifactStore("");
  const host = new HostComputerUse(provider, store, () => enabled, model => model === "vision");
  const close = new Set<() => void>();
  const context: HostRequestContext = {
    localDesktop: true, deviceId: "local-desktop", connectionId: "a",
    onClose: listener => { close.add(listener); }, notify: vi.fn(), afterReply: vi.fn(),
  };
  const signal = new AbortController();
  const run = { sessionId: "s", agentRunId: "r", taskId: "task", main: true, signal: signal.signal };
  const request = { ...run, mode: "agent", model: "vision", routeId: "default" };
  const caller = { ...run, callId: "c" };
  return { context, host, run, request, caller, provider, signal, close, disable: () => { enabled = false; } };
}

it("rejects untrusted, borrowed, forwarded and peer claims even with the desktop's public identifiers", async () => {
  const { host, context, run, request, caller } = setup();
  for (const other of [{ ...context, localDesktop: undefined }, { ...context, deviceId: "pair" }, { ...context, forwarded: true as const },
    { ...context, targetHostId: "other" }, { ...context, peer: { hostId: "h", pairingId: "a", direction: "initiator" as const } }]) {
    expect(trustedDesktop(other)).toBe(false);
    expect(host.admit(other, run.sessionId)).toBeUndefined();
  }
  await host.run(run, async () => {
    host.request(request);
    expect(host.port.check(caller, "list_frames")).toBe("forbidden");
  });
  host.admit(context, "s")!("task");
  await host.run({ ...run, main: false }, async () => {
    host.request(request);
    expect(host.port.check(caller, "screenshot")).toBe("forbidden");
  });
});

it("gives the runtime only its run and invocation callbacks, without the authority to mint task claims or control windows", () => {
  const { host } = setup();
  expect(Object.keys(host.scope).sort()).toEqual(["invoke", "request", "run", "supplement", "visible"]);
  expect(Object.isFrozen(host.scope)).toBe(true);
});

it("binds one new local task, rechecks model, identity and settings, and rejects replay", async () => {
  const { host, context, run, request, caller, disable } = setup();
  host.admit(context, "s")!("task");
  await host.run(run, async () => {
    host.request(request);
    expect(host.port.check(caller, "list_frames")).toBeUndefined();
    expect(host.port.check({ ...caller, agentRunId: "spoof" }, "screenshot")).toBe("forbidden");
    expect(host.port.check({ ...caller, sessionId: "different" }, "screenshot")).toBe("forbidden");
    host.request({ ...request, model: "text" });
    expect(host.port.check(caller, "recall_frame")).toBe("vision_required");
    expect(host.visible("s", "computer_use")).toBe(false);
    host.request(request);
    disable();
    expect(host.port.check(caller, "screenshot")).toBe("disabled");
  });
  expect(host.port.check(caller, "list_frames")).toBe("forbidden");
  await host.run(run, async () => {
    host.request(request);
    expect(host.port.check(caller, "list_frames")).toBe("forbidden");
  });
});

it.each(["cancel", "disconnect", "unload", "steer"])("revokes window authority upon %s", async kind => {
  const { host, context, run, request, caller, close, signal } = setup();
  expect((await host.control("select", context, "s", async () => "vision")).status).toBe("waiting");
  host.admit(context, "s")!("task");
  expect(close.size).toBe(1);
  await host.run(run, async () => {
    host.request(request);
    expect((await host.port.execute(caller, { action: "screenshot" })).ok).toBe(true);
    if (kind === "cancel") signal.abort();
    if (kind === "unload") await host.dispose();
    if (kind === "disconnect") for (const release of close) release();
    if (kind === "steer") host.supplement(["remote-task"]);
    expect((await host.port.execute(caller, { action: "screenshot" })).ok).toBe(false);
  });
});

it("binds a frame to original call, session, tool, plugin, bytes and current authorized request only", async () => {
  const store = await NodeArtifactStore.ephemeral();
  const { context, run, request } = setup();
  const host = new HostComputerUse(new FakeComputerUseProvider(), store, () => true, model => model === "vision");
  try {
    const owner = { sessionId: "s", callId: "capture", pluginId: "actspace.computer-use", name: "computer_use" };
    const artifact = await store.create({ bytes: Buffer.from("private pixels"), mediaType: "image/png", owner });
    const record = { ...owner, artifact, kind: "capture", limit: 3, frameId: "a", width: 1, height: 1, capturedAt: new Date().toISOString(), action: "screenshot", delivery: "not_sent" } as const;
    const id = artifact.artifactId;
    await expect(store.resolveForSession("s", id)).rejects.toThrow();
    await expect(store.readRangeForSession("s", id, 0, 1)).rejects.toThrow();
    await expect(store.copyForSession("s", "fork", id)).rejects.toThrow();
    await expect(store.readForSession("s", id)).rejects.toThrow();
    host.admit(context, "s")!("task");
    await host.run(run, async () => {
      host.request(request);
      for (const extra of [{ sessionId: "other" }, { callId: "other" }, { pluginId: "other" }, { name: "other" }, { artifact: { ...artifact, sha256: "0".repeat(64) } }]) {
        await expect(host.resolveImage("s", id, { ...record, ...extra })).rejects.toThrow();
      }
      await expect(host.readModelArtifact("s", id)).rejects.toThrow();
      await expect(host.resolveImage("s", id, record)).resolves.toMatchObject({ mediaType: "image/png" });
      await expect(host.readModelArtifact("s", id)).resolves.toMatchObject({ mediaType: "image/png" });
      await expect(store.readForSession("s", id)).rejects.toThrow();
      host.request({ ...request, model: "text-only" });
      await expect(host.readModelArtifact("s", id)).rejects.toThrow();
      await expect(host.resolveImage("s", id, record)).rejects.toThrow();
    });
  } finally { await host.dispose(); await store.dispose(); }
});

it("authorizes the current effective model only on explicit image input and rechecks live policy changes", async () => {
  const { run, request, caller, context } = setup();
  const settings = await fixture({ id: "relay", type: "openai-responses", baseUrl: "https://example.invalid", key: "fixture", models: ["unknown"] });
  const key = settings.current.models.taskBindings.defaultChat!;
  const host = createHostComputerUse(new FakeComputerUseProvider(), settings, new NodeArtifactStore(settings.root));
  expect(host.admit(context, "s")).toBeUndefined();
  await settings.commit(settings.revision, ["tools"], ({ settings }) => { settings.tools.plugins = { "computer-use": true }; });
  host.admit(context, "s")!("task");
  await host.run(run, async () => {
    host.request({ ...request, model: key });
    expect(host.port.check(caller, "list_frames")).toBe("vision_required");
    await settings.commit(settings.revision, ["models"], ({ settings: { models } }) => {
      models.overrides = { [key]: { input: ["text", "image"] satisfies ModelInputKind[] } };
    });
    expect(host.port.check(caller, "list_frames")).toBeUndefined();
    await settings.commit(settings.revision, ["tools"], ({ settings }) => { settings.tools.disabledTools = ["computer_use"]; });
    expect(host.port.check(caller, "list_frames")).toBe("disabled");
  });
  await host.dispose();
});

it("omits all setup and control methods from an unconfigured or unsupported Host", () => {
  const rpc = fixtureRpc({ state: () => "ready", application: {} } as unknown as HostRpcOptions);
  expect(Object.keys(rpc.capabilities()).filter(key => key.startsWith("computerUse."))).toEqual([]);
});

it("enforces local main-session IPC, private frame downloads and immediate control release", async () => {
  const { host, context } = setup();
  const store = await NodeArtifactStore.ephemeral();
  const sessionId = "s", paired = { ...context, localDesktop: undefined };
  const artifacts = new HostArtifacts(new HostUploads(store.root + "/uploads"), store);
  const rpc = fixtureRpc({
    state: () => "ready", config: { workspaces: [{ id: "main", path: "/workspace" }], providers: [] },
    application: { inspectSession: async (id: string) => ({ sessionId: id, permissionMode: "full-access", agentForm: "agent",
      accessState: "read-write", modelSelection: { model: id === "text" ? "text" : "vision" }, lineage: id === "child" ? { origin: "delegation" } : null, ownerAgentId: "agt_main" }) },
    computerUse: host, artifacts, resolveArtifact: store.resolveForSession.bind(store),
  } as unknown as HostRpcOptions);
  try {
    await expect(rpc.dispatch("computerUse.select", { sessionId }, paired)).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(rpc.dispatch("computerUse.select", { sessionId: "child" }, context)).rejects.toMatchObject({ kind: "FORBIDDEN" });
    await expect(rpc.dispatch("computerUse.select", { sessionId, windowId: 5 }, context)).rejects.toThrow();
    await expect(rpc.dispatch("computerUse.select", { sessionId: "text" }, context))
      .resolves.toMatchObject({ status: "unavailable", reason: "vision_required" });
    for (const [action, status] of [["select", "waiting"], ["pause", "paused"], ["resume", "waiting"], ["stop", "idle"]] as const)
      await expect(rpc.dispatch(`computerUse.${action}`, { sessionId }, context)).resolves.toMatchObject({ status });
    const artifact = await store.create({ bytes: Buffer.from("mock png"), mediaType: "image/png",
      owner: { sessionId, callId: "capture", pluginId: "actspace.computer-use", name: "computer_use" } });
    const ref = { sessionId, artifactId: artifact.artifactId };
    const chunk = { ...ref, offset: 0, length: 8 };
    await expect(rpc.dispatch("artifacts.describe", ref, context)).resolves.toMatchObject({ id: artifact.artifactId });
    await expect(rpc.dispatch("artifacts.read", chunk, context)).resolves.toMatchObject({ size: 8 });
    await expect(rpc.dispatch("artifacts.resolvePath", ref, context)).rejects.toThrow();
    await expect(rpc.dispatch("artifacts.describe", ref, paired)).rejects.toThrow();
    await expect(rpc.dispatch("artifacts.read", chunk, paired)).rejects.toThrow();
    await expect(rpc.dispatch("artifacts.read", { ...chunk, sessionId: "other" }, context)).rejects.toThrow();
  } finally { rpc.dispose(); await store.dispose(); await host.dispose(); }
});

it("does not strand the local owner after a failed attempt to acquire an external desktop lock", async () => {
  const { context, host, provider } = setup();
  const other = new HostComputerUse(provider, new NodeArtifactStore(""), () => true, () => true);
  const select = vi.spyOn(provider, "select");
  expect((await other.control("select", context, "external", async () => "vision")).status).toBe("waiting");
  expect((await host.control("select", context, "unlucky", async () => "vision")).status).toBe("busy");
  expect(select).toHaveBeenCalledTimes(2);
  await other.release();
  expect((await host.control("select", context, "other", async () => "vision")).status).toBe("waiting");
  expect((await host.control("select", context, "unlucky", async () => "vision")).status).toBe("busy");
  expect(select).toHaveBeenCalledTimes(3);
  await host.dispose();
  await other.dispose();
});

function controlFixture(fixture = setup(), registry = new HostMethodRegistry()) {
  const inspect = vi.fn(async (sessionId: string) => ({
    sessionId, accessState: "read-write", agentMode: "agent", ownerAgentId: "agt_main", modelSelection: { model: "vision" },
  }));
  const acquire = vi.fn<NonNullable<HostRpcOptions["acquireSession"]>>(async () => ({ getService: () => ({}), release() {} }));
  const rpc = fixtureRpc({
    registry, computerUse: fixture.host, state: () => "ready", config: { dataRoot: "/data" },
    application: { inspectSession: inspect }, acquireSession: acquire,
  } as unknown as HostRpcOptions);
  const control = (action: "select" | "getState" | "pause" | "resume" | "stop", sessionId = "s", context = fixture.context) =>
    rpc.dispatch(`computerUse.${action}`, { sessionId }, context);
  function delayInspection() {
    const entered = Promise.withResolvers<void>(), allow = Promise.withResolvers<void>();
    const original = inspect.getMockImplementation()!;
    inspect.mockImplementationOnce(async id => { entered.resolve(); await allow.promise; return original(id); });
    return { entered: entered.promise, finish: allow.resolve };
  }
  return { ...fixture, rpc, control, delayInspection, inspect, acquire, unmount: () => rpc.dispose(),
    dispose: async () => { rpc.dispose(); await fixture.host.dispose(); } };
}

it("accepts a mode only on local selection and binds it before asynchronous inspection", async () => {
  const f = controlFixture();
  const select = vi.spyOn(f.provider, "select");
  const params = { sessionId: "s", mode: "foreground" } as const;
  try {
    for (const mode of ["auto", null, false, 1]) {
      await expect(f.rpc.dispatch("computerUse.select", { ...params, mode }, f.context)).rejects.toThrow();
    }
    for (const action of ["getState", "pause", "resume", "stop"] as const) {
      await expect(f.rpc.dispatch(`computerUse.${action}`, params, f.context)).rejects.toThrow();
    }
    await expect(f.rpc.dispatch("computerUse.select", params, { ...f.context, localDesktop: undefined })).rejects.toMatchObject({ kind: "FORBIDDEN" });
    expect(f.inspect).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();

    const wait = f.delayInspection();
    const pending = f.control("select");
    await wait.entered;
    expect(await f.rpc.dispatch("computerUse.select", params, f.context)).toEqual({ status: "selecting" });
    wait.finish();
    expect(await pending).toMatchObject({ status: "waiting", mode: "background" });
    expect(await f.rpc.dispatch("computerUse.select", params, f.context)).toMatchObject({ status: "waiting", mode: "background" });
    expect(select).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ mode: "background" }));
    expect(await f.control("getState", "s", { ...f.context, connectionId: "other" })).toEqual({ status: "busy", reason: "busy" });
    await f.control("stop");
    expect(await f.rpc.dispatch("computerUse.select", params, f.context)).toMatchObject({ status: "waiting", mode: "foreground" });
    expect(await f.control("pause")).toMatchObject({ status: "paused", mode: "foreground" });
    expect(await f.control("resume")).toMatchObject({ status: "waiting", mode: "foreground" });
    expect(select).toHaveBeenLastCalledWith(expect.objectContaining({ mode: "foreground" }));
    expect(select).toHaveBeenCalledTimes(2);
  } finally { await f.dispose(); }
});

it("reports a background pause through the owning service and only resumes in the original mode", async () => {
  const f = controlFixture();
  try {
    await f.rpc.dispatch("computerUse.select", { sessionId: "s", mode: "background" }, f.context);
    f.host.admit(f.context, "s")!("task");
    await f.host.run(f.run, async () => {
      f.host.request(f.request);
      const observe = () => f.host.port.execute(f.caller, { action: "screenshot" });
      expect((await observe()).ok).toBe(true);
      f.provider.emit("target_in_use");
      expect(await observe()).toMatchObject({ code: "target_in_use", delivery: "not_sent" });
      expect(await f.control("getState")).toMatchObject({ status: "paused", mode: "background", reason: "target_in_use" });
      expect(await f.control("resume")).toMatchObject({ status: "waiting", mode: "background" });
      expect((await observe()).ok).toBe(true);
      expect(await f.control("getState")).toMatchObject({ status: "active", mode: "background" });
      expect(f.provider.captures).toEqual([0, 0]);
      expect(f.provider.selections).toBe(1);
    });
  } finally { await f.dispose(); }
});

it.each(["stop", "disconnect", "disable", "cancel", "unmount", "dispose"])("invalidates a selecting session during inspection on %s", async event => {
  const f = controlFixture();
  try {
    const wait = f.delayInspection();
    const select = f.control("select");
    await wait.entered;
    if (event === "stop") await f.control("stop");
    if (event === "disconnect") for (const close of f.close) close();
    if (event === "disable") await f.host.release(); // Settings subscriber revokes even if re-enabled before inspection returns.
    if (event === "unmount") f.unmount();
    if (event === "dispose") await f.host.dispose();
    if (event === "cancel") {
      f.host.admit(f.context, "s")!("task");
      await f.host.run(f.run, async () => f.signal.abort());
    }
    const result = await Promise.race([select, new Promise(resolve => setImmediate(() => resolve("stalled")))]);
    wait.finish();
    expect(result).toMatchObject({ status: "idle", reason: "cancelled" });
    await select;
    expect(f.provider.selections).toBe(0);
    expect(f.provider.inputs).toHaveLength(0);
  } finally { await f.dispose(); }
});

it("unregisters once across profile cleanup and RPC disposal, preserving the replacement grant", async () => {
  const registry = new HostMethodRegistry();
  const removals = vi.spyOn(registry, "ownMethods");
  const fixture = setup();
  const old = controlFixture(fixture, registry);
  try {
    await old.control("select");
    const cleanup = removals.mock.calls.find(([name]) => name === "computer-use")![1];
    cleanup();
    expect(fixture.provider.releases).toBe(1);
    await expect(old.control("select")).rejects.toMatchObject({ kind: "MISSING_CAPABILITY" });
    const next = controlFixture(fixture);
    try {
      expect(await next.control("select")).toMatchObject({ status: "waiting" });
      old.unmount();
      expect(await next.control("getState")).toMatchObject({ status: "waiting" });
      expect(fixture.provider.releases).toBe(1);
    } finally { next.unmount(); }
  } finally { await old.dispose(); }
});

it("bounds stalled inspection and ignores its eventual success", async () => {
  vi.useFakeTimers();
  const f = controlFixture();
  const wait = f.delayInspection();
  try {
    const select = f.control("select");
    await wait.entered;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await f.control("getState")).toMatchObject({ status: "idle" });
    expect(await select).toMatchObject({ status: "idle", reason: "timeout" });
    expect(await f.control("select", "other")).toMatchObject({ status: "waiting" });
    wait.finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.provider.selections).toBe(1);
  } finally { wait.finish(); await f.dispose(); vi.useRealTimers(); }
});

it("releases a late lease without reading a cancelled Session or changing the new selection", async () => {
  const f = controlFixture();
  const lease = Promise.withResolvers<Awaited<ReturnType<typeof f.acquire>>>(), release = vi.fn();
  try {
    f.acquire.mockReturnValueOnce(lease.promise);
    const select = f.control("select");
    await f.control("stop");
    await f.control("select", "other");
    const getService = vi.fn();
    lease.resolve({ getService, release });
    await select;
    expect(getService).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    expect(f.inspect.mock.calls).toEqual([["other"]]);
    expect(await f.control("getState", "other")).toMatchObject({ status: "waiting" });
    expect(f.provider.selections).toBe(1);
  } finally { await f.dispose(); }
});

it.each(["select", "resume"] as const)("requires the Session factory exactly once for %s and releases a refused lease", async action => {
  const f = controlFixture();
  try {
    if (action === "resume") {
      await f.control("select");
      await f.control("pause");
    }
    f.acquire.mockClear();
    f.inspect.mockClear();
    const lease = { getService: vi.fn(() => undefined), release: vi.fn() };
    f.acquire.mockResolvedValueOnce(lease);
    await expect(f.control(action)).rejects.toMatchObject({ kind: "MISSING_CAPABILITY" });
    expect(f.acquire).toHaveBeenCalledExactlyOnceWith("s", `computerUse.${action}`);
    expect(lease.getService).toHaveBeenCalledExactlyOnceWith("actspace.agent.factory");
    expect(lease.getService.mock.contexts[0]).toBe(lease);
    expect(lease.release).toHaveBeenCalledTimes(1);
    expect(f.inspect).not.toHaveBeenCalled();
    expect(f.provider.selections).toBe(action === "resume" ? 1 : 0);
    expect(await f.control(action)).toMatchObject({ status: "waiting" });
  } finally { await f.dispose(); }
});

it("lets stop cancel selection while the Session lease is releasing", async () => {
  const f = controlFixture();
  const releasing = Promise.withResolvers<void>(), done = Promise.withResolvers<void>();
  const release = vi.fn(() => { releasing.resolve(); return done.promise; });
  try {
    f.acquire.mockResolvedValueOnce({ getService: () => ({}), release });
    const select = f.control("select");
    await releasing.promise;
    expect(f.provider.selections).toBe(0);
    await f.control("stop");
    expect(await select).toMatchObject({ status: "idle", reason: "cancelled" });
    expect(await f.control("select")).toMatchObject({ status: "waiting" });
    done.resolve();
    await new Promise(resolve => setImmediate(resolve));
    expect(f.provider.selections).toBe(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(await f.control("getState")).toMatchObject({ status: "waiting" });
  } finally { done.resolve(); await f.dispose(); }
});

it.each(["stop", "unmount"])("releases an active target on %s even after losing Session access", async event => {
  const f = controlFixture();
  try {
    await f.control("select");
    f.host.admit(f.context, "s")!("task");
    await f.host.run(f.run, async () => {
      f.host.request(f.request);
      expect((await f.host.port.execute(f.caller, { action: "screenshot" })).ok).toBe(true);
      f.acquire.mockRejectedValue(new Error("unavailable"));
      expect(await f.control("getState")).toMatchObject({ status: "active" });
      if (event === "unmount") f.unmount();
      else await f.control("stop");
      expect(f.provider.releases).toBe(1);
      expect((await f.host.port.execute(f.caller, { action: "screenshot" })).ok).toBe(false);
    });
  } finally { await f.dispose(); }
});

it("reserves pending selection synchronously, without blocking revoke or polling on the Session", async () => {
  const f = controlFixture();
  try {
    const wait = f.delayInspection(), select = f.control("select");
    await wait.entered;
    const results = await Promise.all([f.control("getState"), f.control("select"), f.control("select", "other"),
      f.control("stop", "other"), f.control("stop", "s", { ...f.context, connectionId: "other" })]);
    wait.finish();
    await select;
    expect(results).toMatchObject([{ status: "selecting" }, { status: "selecting" }, { status: "busy" }, { status: "busy" }, { status: "busy" }]);
    expect(f.provider.selections).toBe(1);
    expect(f.inspect).toHaveBeenCalledTimes(1);
    expect(f.acquire).toHaveBeenCalledTimes(1);
    for (const action of ["getState", "pause", "stop"] as const) await f.control(action);
    expect(f.inspect).toHaveBeenCalledTimes(1);
    expect(f.acquire).toHaveBeenCalledTimes(1);
    expect(f.provider.releases).toBe(1);
  } finally { await f.dispose(); }
});

it("cannot apply a delayed resume to a replacement grant even in the same Session", async () => {
  const f = controlFixture();
  try {
    await f.control("select");
    await f.control("pause");
    const wait = f.delayInspection(), resume = f.control("resume");
    await wait.entered;
    await f.control("stop");
    await f.control("select");
    await f.control("pause");
    wait.finish();
    await resume;
    expect(await f.control("getState")).toMatchObject({ status: "paused" });
    expect(f.provider.selections).toBe(2);
  } finally { await f.dispose(); }
});

it("keeps the Session admission checks for window selection and recovers after refusal", async () => {
  const f = controlFixture();
  try {
    const base = await f.inspect("s");
    for (const patch of [{ harnessEngineer: true }, { workspaceRoot: "/data/harness/evolution/runs/h1" },
      { agentMode: "chat" }, { ownerAgentId: "other" }, { accessState: "read-only" }, { space: {} }, { lineage: {} }]) {
      f.inspect.mockResolvedValueOnce({ ...base, ...patch });
      await expect(f.control("select")).rejects.toMatchObject({ kind: "FORBIDDEN" });
    }
    f.acquire.mockRejectedValueOnce(new Error("unavailable"));
    await expect(f.control("select")).rejects.toThrow("unavailable");
    expect(f.provider.selections).toBe(0);
    expect(await f.control("select", "other")).toMatchObject({ status: "waiting" });
  } finally { await f.dispose(); }
});
