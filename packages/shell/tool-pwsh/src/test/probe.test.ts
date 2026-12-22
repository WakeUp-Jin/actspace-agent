import { getEventListeners } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { CordisContextClass } from "@actspace/cordis-adapter";
import { PROCESS_HOST_PORT_ID, ToolRuntime, type ProcessHostGrant, type ToolExecutionContext } from "@actspace/tool-runtime";
import { createPowerShellExecutor } from "../execution.js";
import { discoverPowerShell, PowerShellProbeError, type PowerShell } from "../interpreter.js";
import { permissionContract } from "../permission.js";
import { apply } from "../plugin.js";

// Only discovery is replaced: a real probe needs Windows and a PowerShell that is too slow to answer.
vi.mock("../interpreter.js", async importOriginal => ({
  ...await importOriginal<typeof import("../interpreter.js")>(), discoverPowerShell: vi.fn(),
}));
// The real executor, unless a test hands out its own.
vi.mock("../execution.js", async importOriginal => {
  const actual = await importOriginal<typeof import("../execution.js")>();
  return { ...actual, createPowerShellExecutor: vi.fn(actual.createPowerShellExecutor) };
});

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.mocked(discoverPowerShell).mockReset();
  vi.mocked(createPowerShellExecutor).mockReset();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** `null` mounts on a Host that may not start processes. */
async function mount(grant: Partial<ProcessHostGrant> | null = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pwsh-probe-")));
  roots.push(root);
  const ctx = new CordisContextClass();
  const runtime = new ToolRuntime();
  ctx.provide("tools.runtime", runtime);
  ctx.provide("actspace.host.session", { dataRoot: root });
  if (grant) ctx.provide(PROCESS_HOST_PORT_ID, {
    workspaceRoot: root, tmpRoot: root,
    scratch: { root, directory: () => join(root, "session"), share: () => () => {} },
    ...grant,
  });
  const mounted = Promise.resolve(ctx.plugin({ apply: inner => apply(inner as never) })).then(() => "mounted" as const);
  return { ctx, runtime, root, mounted, pwsh: () => runtime.registry.capture("pwsh") };
}

const args = { command: "Get-Location", intent: "确认工作区" };
const shell: PowerShell = { path: "C:\\Program Files\\PowerShell\\7\\pwsh.exe", version: "7.5.1", identity: "fixed" };
const slow = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe could not be checked: timed out after 20000ms.";
const unloaded = "PowerShell is unavailable: the pwsh tool was unloaded while PowerShell was starting.";
const unavailable = (reason: string) => ({ kind: "deny", code: "CAPABILITY_UNAVAILABLE", reason });
const extraction = (workspaceRoot: string) => ({ workspaceRoot, mode: "default" as const, canonicalizeFile: async () => { throw new Error("unused"); } });
const evaluation = (workspaceRoot: string) => ({ workspaceRoot, mode: "default" as const, hostCapabilities: ["process"] });
/** What the promise settled to, or "pending" when it has not settled `ms` later. */
const within = <T>(value: T | PromiseLike<T>, ms: number) => Promise.race([value, delay(ms, "pending" as const)]);
/** A discovery that answers when the test says so. */
function pendingProbe() {
  let answer!: (found: PowerShell | undefined) => void;
  vi.mocked(discoverPowerShell).mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
  return (found: PowerShell | undefined) => answer(found);
}

it("mounts without waiting for the probe, and every call waits for the one probe that is running", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const answer = pendingProbe();
  const { ctx, root, mounted, pwsh } = await mount();
  expect(await within(mounted, 1_000)).toBe("mounted");
  // The probe is already running, so a call made later usually finds it finished.
  expect(discoverPowerShell).toHaveBeenCalledTimes(1);
  const { permission } = pwsh();
  expect(permission.grantAudience).toEqual(permissionContract(shell).grantAudience);
  const first = permission.extractResources(args, extraction(root));
  expect(await within(first, 50)).toBe("pending");
  // However long the probe takes, a second one never runs beside it.
  vi.advanceTimersByTime(3_600_000);
  const second = permission.extractResources(args, extraction(root));
  answer(shell);
  const selected = await permissionContract(shell).extractResources(args, extraction(root));
  expect(await first).toEqual(selected);
  expect(await second).toEqual(selected);
  expect(await permission.evaluate(args, selected, evaluation(root)))
    .toMatchObject({ kind: "ask", reason: expect.stringContaining(`PowerShell ${shell.version} (${shell.path})`) });
  expect(discoverPowerShell).toHaveBeenCalledTimes(1);
  await ctx.fiber.dispose();
});

it("checks again a minute after a probe that selected nothing, and keeps the interpreter it then finds", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.mocked(discoverPowerShell).mockRejectedValueOnce(new PowerShellProbeError(slow)).mockResolvedValueOnce(shell);
  const { ctx, root, mounted, pwsh } = await mount();
  await mounted;
  const { permission } = pwsh();
  expect(await permission.extractResources(args, extraction(root))).toEqual([]);
  vi.advanceTimersByTime(59_000);
  expect(await permission.extractResources(args, extraction(root))).toEqual([]);
  expect(discoverPowerShell).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1_000);
  const selected = await permissionContract(shell).extractResources(args, extraction(root));
  expect(await permission.extractResources(args, extraction(root))).toEqual(selected);
  expect(discoverPowerShell).toHaveBeenCalledTimes(2);
  // An approval is bound to the selected interpreter, so it is not probed again.
  vi.advanceTimersByTime(3_600_000);
  expect(await permission.extractResources(args, extraction(root))).toEqual(selected);
  expect(discoverPowerShell).toHaveBeenCalledTimes(2);
  await ctx.fiber.dispose();
});

it("decides a call with the answer its resources came from, not with a probe started since", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.mocked(discoverPowerShell).mockRejectedValueOnce(new PowerShellProbeError(slow));
  const answer = pendingProbe();
  const { ctx, root, mounted, pwsh } = await mount();
  await mounted;
  const { permission } = pwsh();
  const early = await permission.extractResources(args, extraction(root));
  expect(early).toEqual([]);
  vi.advanceTimersByTime(60_000);
  const late = permission.extractResources(args, extraction(root));
  // Decided with the probe the late call started, the early one would be denied for a missing working directory.
  expect(await within(permission.evaluate(args, early, evaluation(root)), 1_000))
    .toEqual(unavailable(`PowerShell is unavailable: ${slow} Try again in a minute.`));
  answer(shell);
  expect(await permission.evaluate(args, await late, evaluation(root))).toMatchObject({ kind: "ask" });
  expect(discoverPowerShell).toHaveBeenCalledTimes(2);
  await ctx.fiber.dispose();
});

it("names the installed interpreter that failed its probe instead of suggesting an install", async () => {
  vi.mocked(discoverPowerShell).mockRejectedValueOnce(new PowerShellProbeError(slow));
  const { ctx, root, mounted, pwsh } = await mount();
  await mounted;
  const reason = `PowerShell is unavailable: ${slow} Try again in a minute.`;
  expect(await pwsh().permission.extractResources(args, extraction(root))).toEqual([]);
  expect(await pwsh().permission.evaluate(args, [], evaluation(root))).toEqual(unavailable(reason));
  expect(await pwsh().executor.execute(args, {} as ToolExecutionContext)).toMatchObject({
    status: "failed", failure: { code: "CAPABILITY_UNAVAILABLE", message: reason },
  });
  await ctx.fiber.dispose();
});

it("keeps the install hint when no PowerShell is installed", async () => {
  vi.mocked(discoverPowerShell).mockResolvedValueOnce(undefined);
  const { ctx, root, mounted, pwsh } = await mount();
  await mounted;
  const reason = "PowerShell is unavailable. On Windows, install PowerShell 7 or enable Windows PowerShell 5.1.";
  expect(await pwsh().permission.evaluate(args, [], evaluation(root))).toEqual(unavailable(reason));
  expect(await pwsh().executor.execute(args, {} as ToolExecutionContext)).toMatchObject({
    status: "failed", failure: { code: "CAPABILITY_UNAVAILABLE", message: reason },
  });
  await ctx.fiber.dispose();
});

it("starts no PowerShell on a Host without the process grant", async () => {
  const { ctx, root, mounted, pwsh } = await mount(null);
  await mounted;
  expect(await pwsh().permission.extractResources(args, extraction(root))).toEqual([]);
  expect(await pwsh().permission.evaluate(args, [], evaluation(root))).toMatchObject({ kind: "deny", code: "CAPABILITY_UNAVAILABLE" });
  expect(discoverPowerShell).not.toHaveBeenCalled();
  await ctx.fiber.dispose();
});

it("fails the call with an unexpected discovery error instead of reporting PowerShell as unavailable", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.mocked(discoverPowerShell).mockRejectedValueOnce(new Error("probe bug")).mockResolvedValueOnce(shell);
  const { ctx, root, mounted, pwsh } = await mount();
  expect(await mounted).toBe("mounted");
  await expect(pwsh().permission.extractResources(args, extraction(root))).rejects.toThrow("probe bug");
  await expect(pwsh().permission.evaluate(args, [], evaluation(root))).rejects.toThrow("probe bug");
  await expect(pwsh().executor.execute(args, {} as ToolExecutionContext)).rejects.toThrow("probe bug");
  // Like any probe that selected nothing, it is tried again a minute later.
  vi.advanceTimersByTime(60_000);
  expect(await pwsh().permission.extractResources(args, extraction(root)))
    .toEqual(await permissionContract(shell).extractResources(args, extraction(root)));
  expect(discoverPowerShell).toHaveBeenCalledTimes(2);
  await ctx.fiber.dispose();
});

it("unmounts without waiting for a probe that is still running, and makes no executor when it answers", async () => {
  const answer = pendingProbe();
  const { ctx, mounted, pwsh } = await mount();
  await mounted;
  const call = pwsh().executor.execute(args, {} as ToolExecutionContext);
  expect(await within(Promise.resolve(ctx.fiber.dispose()).then(() => "unmounted" as const), 1_000)).toBe("unmounted");
  answer(shell);
  expect(await call).toMatchObject({ status: "failed", failure: { code: "CAPABILITY_UNAVAILABLE", message: unloaded } });
  expect(createPowerShellExecutor).not.toHaveBeenCalled();
});

it("refuses a call that was waiting for the probe when the plugin unmounted, without asking for approval", async () => {
  const answer = pendingProbe();
  const { ctx, runtime, root, mounted } = await mount();
  await mounted;
  const requestApproval = vi.fn();
  const call = runtime.executeBatch([{
    name: "pwsh", callId: "call", arguments: args, sessionId: "s", agentRunId: "r", turnId: "t", stepId: "step",
  }], {
    workspaceRoot: root, permissionMode: "default", hostCapabilities: new Set(["process"]),
    capabilitySet: { ids: ["process"], has: () => true, get: <T>() => ({}) as T },
    journal: { recordDispatch: async () => {}, checkpointBeforeBody: async () => {}, commitResult: async () => {} },
    createArtifact: async () => { throw new Error("unexpected artifact"); },
    approvalBroker: { requestApproval },
  });
  expect(await within(call, 50)).toBe("pending");
  const unmounted = ctx.fiber.dispose();
  // The unmount has begun once the registration takes no new calls.
  await vi.waitFor(() => expect(() => runtime.registry.capture("pwsh")).toThrow());
  answer(shell);
  expect((await call)[0]).toMatchObject({ status: "denied", failure: { code: "CAPABILITY_UNAVAILABLE", message: unloaded } });
  await unmounted;
  expect(requestApproval).not.toHaveBeenCalled();
  expect(createPowerShellExecutor).not.toHaveBeenCalled();
});

/** One `pwsh` call through the runtime, the way the Agent makes it. */
function runCall(runtime: ToolRuntime, root: string, signal?: AbortSignal) {
  const requestApproval = vi.fn();
  const result = runtime.executeBatch([{
    name: "pwsh", callId: "call", arguments: args, sessionId: "s", agentRunId: "r", turnId: "t", stepId: "step", signal,
  }], {
    workspaceRoot: root, permissionMode: "default", hostCapabilities: new Set(["process"]),
    capabilitySet: { ids: ["process"], has: () => true, get: <T>() => ({}) as T },
    journal: { recordDispatch: async () => {}, checkpointBeforeBody: async () => {}, commitResult: async () => {} },
    createArtifact: async () => { throw new Error("unexpected artifact"); },
    approvalBroker: { requestApproval },
  });
  return { result, requestApproval };
}

// A discovery that only ends once its signal aborts, like a PowerShell that hangs while it starts.
it.each([
  ["reports the interpreter it was starting as failed", (): Promise<PowerShell | undefined> => Promise.reject(new PowerShellProbeError(`${shell.path} could not be checked: cancelled.`))],
  ["had not started an interpreter yet", (): Promise<PowerShell | undefined> => Promise.resolve(undefined)],
])("stops the probe when the plugin unmounts, and refuses the call that waited for it (the stopped probe %s)", async (_, stoppedAs) => {
  vi.mocked(discoverPowerShell).mockImplementationOnce((_platform, _env, _probe, signal) => new Promise((resolve) => {
    signal?.addEventListener("abort", () => resolve(stoppedAs()));
  }));
  const { ctx, runtime, root, mounted } = await mount();
  await mounted;
  const { result, requestApproval } = runCall(runtime, root);
  expect(await within(result, 50)).toBe("pending");
  // The unmount does not wait out the 20 s an interpreter may take: it ends the probe, and with it the call.
  expect(await within(Promise.resolve(ctx.fiber.dispose()).then(() => "unmounted" as const), 1_000)).toBe("unmounted");
  expect((await result)[0]).toMatchObject({ status: "denied", failure: { code: "CAPABILITY_UNAVAILABLE", message: unloaded } });
  expect(requestApproval).not.toHaveBeenCalled();
  expect(createPowerShellExecutor).not.toHaveBeenCalled();
});

it("returns a cancelled call without waiting for the probe, and leaves the probe running for the calls that follow", async () => {
  const answer = pendingProbe();
  const { ctx, runtime, root, mounted, pwsh } = await mount();
  await mounted;
  const cancelled = new AbortController();
  const { result, requestApproval } = runCall(runtime, root, cancelled.signal);
  expect(await within(result, 50)).toBe("pending");
  cancelled.abort();
  expect(await within(result, 1_000)).toMatchObject([{ status: "aborted", failure: { code: "TOOL_ABORTED" } }]);
  expect(requestApproval).not.toHaveBeenCalled();
  // Only this call stopped waiting. The probe is not stopped: the interpreter it selects serves the next call.
  const probing = vi.mocked(discoverPowerShell).mock.calls[0]![3];
  expect(probing?.aborted).toBe(false);
  answer(shell);
  const next = new AbortController();
  expect(await pwsh().permission.extractResources(args, { ...extraction(root), signal: next.signal }))
    .toEqual(await permissionContract(shell).extractResources(args, extraction(root)));
  expect(discoverPowerShell).toHaveBeenCalledTimes(1);
  // A call that got its answer no longer listens for its own cancellation.
  expect(getEventListeners(next.signal, "abort")).toHaveLength(0);
  await ctx.fiber.dispose();
});

it("hands the Host one process control at mount, which reaches the executor once an interpreter is selected", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const answer = pendingProbe();
  const forceTerminate = vi.fn();
  vi.mocked(createPowerShellExecutor).mockReturnValueOnce({ execute: vi.fn(), forceTerminate, dispose: async () => {} });
  const onProcesses = vi.fn<NonNullable<ProcessHostGrant["onProcesses"]>>();
  // The Host is only told about PowerShell processes where the tool is offered.
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  try {
    const { ctx, root, mounted, pwsh } = await mount({ onProcesses });
    await mounted;
    expect(onProcesses).toHaveBeenCalledTimes(1);
    const control = onProcesses.mock.calls[0]![0];
    // A forced shutdown during the probe has no PowerShell command to kill.
    control.forceTerminate();
    answer(shell);
    await pwsh().permission.extractResources(args, extraction(root));
    control.forceTerminate();
    expect(forceTerminate).toHaveBeenCalledTimes(1);
    expect(onProcesses).toHaveBeenCalledTimes(1);
    await ctx.fiber.dispose();
  } finally { Object.defineProperty(process, "platform", platform); }
});
