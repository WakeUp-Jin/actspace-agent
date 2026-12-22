import { mkdtemp, mkdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CordisContextClass } from "@actspace/cordis-adapter";
import type { SandboxHostPort, SandboxRequest, SandboxResult, SandboxService } from "@actspace/sandbox/types";
import type { BackgroundTaskHost } from "@actspace/background-tasks";
import { grantCoversProcess, ToolRuntime, type ToolExecutionContext, type ToolPreparedEnvironment } from "@actspace/tool-runtime";
import { discoverPowerShell, PowerShellProbeError, probeVersion, type PowerShell } from "../interpreter.js";
import { permissionContract, type Args } from "../permission.js";
import { apply, interpreterProbe, registerTools } from "../plugin.js";
import { createPowerShellExecutor } from "../execution.js";
import { readLog } from "../output.js";

const shell = { path: "D:\\Apps\\PowerShell\\7\\pwsh.exe", version: "7.5.1", identity: "fixed" };
const args = { command: "Get-Location", intent: "确认工作区" };
const roots: string[] = [];
async function temporary() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pwsh 测试 ")));
  roots.push(root);
  return root;
}
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 3 });
});

describe("Interpreter selection on the executing Host", () => {
  it.each(["darwin", "linux"] as const)("does not probe or advertise on %s", async platform => {
    const probe = vi.fn(async () => shell);
    expect(await discoverPowerShell(platform, {}, probe)).toBeUndefined();
    expect(probe).not.toHaveBeenCalled();
  });

  it("prefers 7 in a non-system drive, avoids relative PATH and only falls back during detection", async () => {
    const env = { Path: '.;tools;"D:\\Apps\\PowerShell\\7"', SystemRoot: "C:\\Windows" };
    const root = await temporary();
    for (const file of ["pwsh.exe", "pwsh.dll", "pwsh.runtimeconfig.json", "pwsh.deps.json", "System.Management.Automation.dll"]) {
      await writeFile(join(root, file), "");
    }
    const installed = { ...shell, path: join(root, "pwsh.exe") };
    const probe = vi.fn(async path => path === shell.path ? installed : undefined);
    expect(await discoverPowerShell("win32", env, probe)).toEqual(installed);
    expect(probe).toHaveBeenCalledTimes(1);
    const fallback = { path: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", version: "5.1.19041.1", identity: "legacy" };
    expect(await discoverPowerShell("win32", env, async path => path === fallback.path ? fallback : undefined)).toEqual(fallback);
    expect(await discoverPowerShell("win32", env, async () => undefined)).toBeUndefined();
  });

  it("skips a version-reporting shim and records why 5.1 was selected", async () => {
    const root = await temporary();
    const shim = { ...shell, path: join(root, "pwsh.exe") };
    await writeFile(shim.path, "");
    const env = { Path: "D:\\Scoop\\shims" };
    const probe = async (path: string) => path.endsWith("pwsh.exe") ? shim : { path, version: "5.1.123", identity: "legacy" };
    expect(await discoverPowerShell("win32", env, probe)).toMatchObject({
      version: "5.1.123", fallbackReason: expect.stringContaining("pwsh.dll"),
    });
    await mkdir(join(root, "pwsh.dll"));
    expect(await discoverPowerShell("win32", env, probe)).toMatchObject({ version: "5.1.123" });
    expect(await discoverPowerShell("win32", env, async () => shim)).toBeUndefined();
  });

  it("tells an installed interpreter that failed its probe from a missing one", async () => {
    const env = { Path: "D:\\Apps\\PowerShell\\7", SystemRoot: "C:\\Windows" };
    const inbox = { path: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", version: "5.1.19041.1", identity: "legacy" };
    const slow = (path: string) => `${path} could not be checked: timed out after 20000ms.`;
    const failing = async (path: string): Promise<PowerShell | undefined> => { throw new PowerShellProbeError(slow(path)); };
    // A slow 7 still leaves 5.1 usable, and the result says why 7 was passed over.
    expect(await discoverPowerShell("win32", env, path => path === inbox.path ? Promise.resolve(inbox) : failing(path)))
      .toEqual({ ...inbox, fallbackReason: slow(shell.path) });
    // With nothing selected, every installed interpreter that failed is named.
    const none = discoverPowerShell("win32", env, failing);
    await expect(none).rejects.toBeInstanceOf(PowerShellProbeError);
    await expect(none).rejects.toThrow(`${slow(shell.path)} ${slow(inbox.path)}`);
    // Anything else a probe throws is a bug, and is not reported as an interpreter that failed.
    const bug = new Error("probe bug");
    await expect(discoverPowerShell("win32", env, async () => { throw bug; })).rejects.toBe(bug);
  });

  it("reports a candidate that could not start or did not answer as a probe failure, not as missing", async () => {
    const path = join(await temporary(), "pwsh.exe");
    await writeFile(path, "");
    const probe = (result: { exitCode?: number | null; stdout?: string; error?: string }) =>
      probeVersion(path, undefined, 1_000, async () => ({ exitCode: 0, stdout: "", stderr: "", ...result }));
    expect(await probe({ stdout: "7.5.1\r\n" })).toMatchObject({ path, version: "7.5.1" });
    // Something is installed there, and it is not a PowerShell that can be used.
    expect(await probe({ stdout: "hello" })).toBeUndefined();
    expect(await probe({ exitCode: 1, stdout: "7.5.1" })).toBeUndefined();
    for (const error of ["timed out after 1000ms", `spawn ${path} EPERM`]) {
      const failed = probe({ exitCode: null, error });
      await expect(failed).rejects.toBeInstanceOf(PowerShellProbeError);
      await expect(failed).rejects.toThrow(`${path} could not be checked: ${error}.`);
    }
    const run = vi.fn<SandboxHostPort["run"]>(async () => ({ exitCode: 0, stdout: "5.1.19041.1", stderr: "" }));
    expect(await probeVersion(join(await temporary(), "pwsh.exe"), undefined, 1_000, run)).toBeUndefined();
    expect(run).not.toHaveBeenCalled();
    await probeVersion(path, undefined, 1_000, run);
    expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ command: path, timeoutMs: 1_000 }));
    // The first Windows PowerShell 5.1 start after boot took up to 10.2 s on CI runners, so the default stays at 20 s or more.
    await probeVersion(path, undefined, undefined, run);
    expect(run.mock.lastCall?.[0].timeoutMs).toBeGreaterThanOrEqual(20_000);
  });

  it("tries no other candidate once its signal aborts, and hands the signal to each probe", async () => {
    const env = { Path: "D:\\Apps\\PowerShell\\7", SystemRoot: "C:\\Windows" };
    const stopped = new AbortController();
    // The first candidate is stopped while it starts, and its probe reports it as failed.
    const probe = vi.fn(async (path: string, _signal?: AbortSignal): Promise<PowerShell | undefined> => {
      stopped.abort();
      throw new PowerShellProbeError(`${path} could not be checked: cancelled.`);
    });
    await expect(discoverPowerShell("win32", env, probe, stopped.signal)).rejects.toThrow(`${shell.path} could not be checked: cancelled.`);
    expect(probe.mock.calls).toEqual([[shell.path, stopped.signal]]);
    // Aborted before the first candidate: none is started.
    expect(await discoverPowerShell("win32", env, probe, stopped.signal)).toBeUndefined();
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("hands its signal to the run that starts the candidate, and reports a stopped candidate as a probe failure", async () => {
    const path = join(await temporary(), "pwsh.exe");
    await writeFile(path, "");
    const stopped = new AbortController();
    const run = vi.fn<SandboxHostPort["run"]>(async () => ({ exitCode: null, stdout: "", stderr: "", error: "cancelled" }));
    const probe = probeVersion(path, stopped.signal, 1_000, run);
    await expect(probe).rejects.toBeInstanceOf(PowerShellProbeError);
    await expect(probe).rejects.toThrow(`${path} could not be checked: cancelled.`);
    expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ command: path, signal: stopped.signal }));
  });

  it("keeps the Windows tool definition across upgrades and missing interpreters", async () => {
    const definitions = (interpreter?: PowerShell) => {
      const runtime = new ToolRuntime();
      registerTools(runtime, interpreterProbe(async () => interpreter ? { shell: interpreter, executor: { execute: vi.fn() } } : { unavailable: "missing" }));
      return runtime.registry.listDefinitions();
    };
    const baseline = definitions(shell);
    expect(baseline).toHaveLength(1);
    expect(baseline[0]!.description).not.toContain(shell.version);
    expect(definitions({ ...shell, version: "7.6.0" })).toEqual(baseline);
    expect(definitions()).toEqual(baseline);
  });

  it("hides PowerShell without the Host process grant while preserving old calls", async () => {
    const ctx = new CordisContextClass();
    const runtime = new ToolRuntime();
    ctx.provide("tools.runtime", runtime);
    ctx.provide("actspace.host.session", { dataRoot: await temporary() });
    await ctx.plugin({ apply: inner => apply(inner as never) });
    expect(runtime.registry.listDefinitions()).toEqual([]);
    const registration = runtime.registry.capture("pwsh");
    expect(await registration.permission.evaluate(args, [], {} as never)).toMatchObject({
      kind: "deny", code: "CAPABILITY_UNAVAILABLE", reason: expect.stringContaining("PowerShell 7"),
    });
    await ctx.fiber.dispose();
    expect(() => runtime.registry.capture("pwsh")).toThrow();
  });
});

function runtimeEnv(workspaceRoot: string): ToolPreparedEnvironment {
  return {
    workspaceRoot, permissionMode: "default", hostCapabilities: new Set(["process"]),
    capabilitySet: { ids: ["process"], has: () => true, get: <T>() => ({}) as T },
    journal: { recordDispatch: async () => {}, checkpointBeforeBody: async () => {}, commitResult: async () => {} },
    createArtifact: async () => { throw new Error("unexpected artifact"); },
  };
}

function context(workspaceRoot: string, mode: "full-access" | "default" = "default") {
  return { workspaceRoot, mode, canonicalizeFile: async () => { throw new Error("unexpected"); }, hostCapabilities: ["process"] };
}

const available = { status: async () => ({ available: true, isolation: "sandboxed", reasons: [] }) } as SandboxService;

describe("PowerShell admission", () => {
  it("exposes agent mode without a probed version, denies unapproved execution without dispatch", async () => {
    const runtime = new ToolRuntime();
    const execute = vi.fn(async () => { throw new Error("should not run"); });
    const [registration] = registerTools(runtime, interpreterProbe(async () => ({ shell, executor: { execute } })));
    try {
      expect(runtime.registry.listDefinitions()).toMatchObject([{ name: "pwsh", modes: ["agent"], description: expect.not.stringContaining(shell.version) }]);
      expect(runtime.registry.listDefinitions()[0].description).toMatch(/AppContainer.*exit 0.*deletions and renames/i);
      const run = async (argv: Args) => runtime.executeBatch([{
        name: "pwsh", callId: "call", arguments: argv, sessionId: "s", agentRunId: "r", turnId: "t", stepId: "step",
      }], runtimeEnv(await temporary()));
      expect((await run(args))[0]).toMatchObject({ status: "denied", failure: { code: "APPROVAL_REQUIRED" } });
      expect((await run({ ...args, command: "Remove-Item -Recurse ." }))[0]).toMatchObject({ failure: { code: "PWSH_COMMAND_DENIED" } });
      expect((await run({ command: "Get-Location" }))[0]).toMatchObject({ failure: { code: "INVALID_ARGUMENTS" } });
      expect(execute).not.toHaveBeenCalled();
    } finally { await registration.handle.dispose(); }
  });

  it("keeps Bash grants separate and binds command, executable, cwd and isolation", async () => {
    const status = vi.fn<SandboxService["status"]>(async (_purpose, tool) => ({ available: tool === "pwsh", isolation: "sandboxed", reasons: [] }));
    const policy = permissionContract(shell, { ...available, status });
    const root = await temporary();
    await mkdir(join(root, "sub"));
    const env = context(root);
    const [primary] = await policy.extractResources(args, env);
    if (primary.kind !== "process") throw new Error("missing process");
    expect(primary.noSandbox).toBe(false);
    expect(status).toHaveBeenCalledWith("tool", "pwsh");
    expect(policy.grantAudience?.permissionDomain).toBe("pwsh");
    expect(policy.suggestGrants).toBeUndefined();
    expect(grantCoversProcess({ action: "process.execute", access: "execute", selector: { kind: "command_prefix", prefix: ["Get-Location"], cwdRoot: root } }, primary)).toBe(false);
    expect(await policy.evaluate(args, [primary], env)).toMatchObject({ kind: "ask", reusable: false, reason: expect.stringContaining(shell.version) });
    for (const change of [{ cwd: "sub" }, { command: "Get-Date" }, { justification: "need access", sandbox_permissions: "require_escalated" }]) {
      const [other] = await policy.extractResources({ ...args, ...change }, env);
      expect(other).not.toMatchObject({ commandDigest: primary.commandDigest });
    }
    const changedShell = permissionContract({ ...shell, identity: "updated" }, available);
    expect((await changedShell.extractResources(args, env))[0]).not.toMatchObject({ commandDigest: primary.commandDigest });
  });

  it("rejects malformed escalation and prohibited commands in all permission modes", async () => {
    const root = await temporary();
    const policy = permissionContract(shell);
    for (const env of [context(root), context(root, "full-access")]) {
      for (const invalid of [
        { justification: "why" }, { sandbox_permissions: "require_escalated" },
        { sandbox_permissions: "require_escalated", justification: " " },
        { command: "iex $text" }, { command: "Get-Date > ../outside.txt" }, { command: "DEL ." },
      ]) {
        const call = { ...args, ...invalid };
        expect(await policy.evaluate(call, await policy.extractResources(call, env), env)).toMatchObject({ kind: "deny" });
      }
    }
    const escalated = { ...args, sandbox_permissions: "require_escalated", justification: "specific reason" };
    const env = context(root);
    const resources = await policy.extractResources(escalated, env);
    expect(resources).toMatchObject([{ noSandbox: true }]);
    expect(await policy.evaluate(escalated, resources, env)).toMatchObject({ kind: "ask", reusable: false, reason: expect.stringContaining("specific reason") });
  });

  it("rejects traversal and a directory link outside the workspace before approval", async () => {
    const base = await temporary();
    const root = join(base, "workspace");
    await mkdir(root);
    await symlink(base, join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
    const policy = permissionContract(shell);
    for (const cwd of ["..", "escape"]) {
      const input = { ...args, cwd };
      const env = context(root);
      expect(await policy.evaluate(input, await policy.extractResources(input, env), env)).toMatchObject({ code: "WORKSPACE_BOUNDARY_DENIED" });
    }
  });
});

async function setup(result?: SandboxResult, mode: "default" | "full-access" = "default") {
  const root = await temporary();
  // Ordinary synthetic file stands in for the selected executable. No OS command is launched.
  const path = join(root, "pwsh.exe");
  await writeFile(path, "binary");
  const file = await stat(path, { bigint: true });
  const selected: PowerShell = { ...shell, path, identity: [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join(":") };
  const run = vi.fn((_request: SandboxRequest) => ({
    onOutput() {}, terminate() {}, forceTerminate() {},
    result: Promise.resolve(result ?? { outcome: { status: "prepare_failed", reasons: ["unavailable"] }, facts: { isolation: "sandboxed", cleanup: "ok" } } as const),
  }));
  const sandbox = { ...available, run };
  const background = { runningCount: vi.fn(() => 0) } as unknown as BackgroundTaskHost;
  const executor = createPowerShellExecutor({ shell: selected, dataRoot: root, grant: { workspaceRoot: root, tmpRoot: root }, sandbox, background });
  const admittedResources = await permissionContract(selected, sandbox).extractResources(args, context(root, mode));
  const control = new AbortController();
  const invoke = (input: Args = args) => executor.execute(input, {
    sessionId: "s", callId: "c", workspaceRoot: root, signal: control.signal, admittedResources,
  } as ToolExecutionContext);
  return { run, control, executor, invoke, background, path };
}

it.each([
  { status: "exited", exitCode: 1, signal: null },
  { status: "exited", exitCode: null, signal: "SIGTERM" },
  { status: "timed_out", exitCode: null, signal: "SIGKILL", residual: false },
  { status: "cancelled", exitCode: null, signal: "SIGTERM", residual: false },
] as const)("explains discarded changes on $status ($signal) only with writeback facts", async outcome => {
  const facts = { isolation: "sandboxed", cleanup: "ok" } as const;
  const staged = await setup({ outcome, facts: { ...facts, writeback: { status: "discarded" } } });
  const direct = await setup({ outcome, facts });
  try {
    const result = await staged.invoke();
    const notice = expect.stringMatching(/discarded.*workspace.*unchanged/i);
    expect(result).toMatchObject({ status: "failed", summary: notice, failure: { message: notice }, modelOutput: [{ text: notice }] });
    expect((await direct.invoke()).summary).not.toMatch(/discarded/i);
  } finally { await staged.executor.dispose(); await direct.executor.dispose(); }
});

it("lists skipped paths and rename pairs with bounded output", async () => {
  const skipped = [{ path: "workspace/a", renamedTo: "workspace/b" }, { path: "workspace/dist", reason: "generated" as const }, ...Array.from({ length: 30 }, (_, i) => ({ path: "workspace/removed-" + i }))];
  const { invoke, executor } = await setup({
    outcome: { status: "exited", exitCode: 0, signal: null },
    facts: { isolation: "sandboxed", cleanup: "ok", writeback: { status: "committed", skipped } },
  });
  try {
    const result = await invoke();
    expect(result.status).toBe("completed");
    expect(result.summary).toMatch(/still exist.*workspace\/a → workspace\/b.*workspace\/dist \(generated\).*workspace\/removed-0.*22 more/);
    expect(result.summary).not.toContain("removed-29");
    expect(result.modelOutput).toEqual([{ type: "text", text: result.summary }]);
  } finally { await executor.dispose(); }
});

it("does not fall back when the sandbox rejects preparation", async () => {
  const { invoke, run, executor } = await setup();
  try {
    expect(await invoke()).toMatchObject({ failure: { code: "SANDBOX_PREPARE_FAILED" } });
    expect(run).toHaveBeenCalledTimes(1);
    const request = run.mock.calls[0][0];
    expect(request).toMatchObject({ tool: "pwsh", isolation: "sandboxed" });
    const session = request.env.ACTSPACE_SCRATCH;
    expect(session).toBe(join(request.cwd, "scripts", "s"));
    expect(request.scratchDir).toBe(session);
    expect(request.env).toMatchObject({ TEMP: session, TMP: session, TMPDIR: session });
    expect(request.filesystem?.readWrite).toEqual([request.cwd, session]);
  } finally { await executor.dispose(); }
});

it("uses the same persistent session directory outside the sandbox", async () => {
  const { invoke, run, executor } = await setup(undefined, "full-access");
  try { await invoke(); } finally { await executor.dispose(); }
  const request = run.mock.calls[0][0];
  const session = join(request.cwd, "scripts", "s");
  expect(request).toMatchObject({ isolation: "none", scratchDir: session,
    env: { TEMP: session, TMP: session, TMPDIR: session, ACTSPACE_SCRATCH: session } });
  expect(request.filesystem).toBeUndefined();
  expect((await stat(session)).isDirectory()).toBe(true);
});

it("never starts a changed, replaced or cancelled command", async () => {
  const { invoke, run, control, executor, path } = await setup();
  try {
    expect(await invoke({ ...args, command: "Get-Date" })).toMatchObject({ failure: { code: "PWSH_ADMISSION_CHANGED" } });
    await writeFile(path, "different executable");
    expect(await invoke()).toMatchObject({ failure: { code: "PWSH_INTERPRETER_CHANGED" } });
    control.abort();
    expect(await invoke()).toMatchObject({ failure: { code: "TOOL_ABORTED" } });
    expect(run).not.toHaveBeenCalled();
  } finally { await executor.dispose(); }
});

it("shares the per-session command limit", async () => {
  const { invoke, run, executor, background } = await setup();
  vi.mocked(background.runningCount).mockImplementation((_session, kind) => kind === "bash" ? 3 : 2);
  try {
    expect(await invoke()).toMatchObject({ failure: { code: "PWSH_TASK_LIMIT" } });
    expect(run).not.toHaveBeenCalled();
  } finally { await executor.dispose(); }
});

it("pages output by byte offset without splitting UTF-8", async () => {
  const log = join(await temporary(), "output.log");
  const text = "测".repeat(15_000);
  await writeFile(log, text);
  const first = await readLog(log, 0);
  const second = await readLog(log, first.nextOffset);
  expect(first.text + second.text).toBe(text);
  expect(second.nextOffset).toBe(Buffer.byteLength(text));
});
