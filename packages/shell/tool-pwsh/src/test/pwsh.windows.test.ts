import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { BackgroundTaskHost, BackgroundTaskSource } from "@actspace/background-tasks";
import { CordisContextClass } from "@actspace/cordis-adapter";
import { createNodeSandboxHostPort } from "@actspace/sandbox/node-ports";
import type { SandboxHostPort } from "@actspace/sandbox/types";
import { HostWritableRoots, PROCESS_HOST_PORT_ID, ToolRuntime, type ToolExecutionContext } from "@actspace/tool-runtime";
import { apply } from "../plugin.js";
import { discoverPowerShell, PowerShellProbeError, probeVersion, type PowerShell } from "../interpreter.js";
import { permissionContract, type Args } from "../permission.js";
import { createPowerShellExecutor } from "../execution.js";

// Every test here starts real PowerShell processes. The first Windows PowerShell 5.1 start after boot took up to
// 10 s on a busy CI runner, and the first script after it up to 6 s, so the limits leave room for a slow machine.
const LIMIT = 60_000;
// The groups below test execution, not how long the product waits for a first start, so they wait longer than it does.
const patientProbe = (path: string) => probeVersion(path, undefined, 45_000);
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); });

async function fixture(shell: PowerShell, subagentTimeoutMs?: number) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pwsh 中文 ")));
  cleanup.push(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const workspaceRoot = join(root, "工作 目录");
  await mkdir(workspaceRoot);
  const scratch = join(root, "临时 脚本");
  await mkdir(join(scratch, "parent"), { recursive: true });
  let source: BackgroundTaskSource | undefined;
  const background = {
    trackProcess: vi.fn(async () => async () => {}),
    runningCount: () => 0,
    register: vi.fn(async (value: BackgroundTaskSource) => { source = value; }),
    notifyOutputMatch: vi.fn(async () => {}),
  } as unknown as BackgroundTaskHost;
  const control = new AbortController();
  const executor = createPowerShellExecutor({
    shell, dataRoot: root, background, subagentTimeoutMs,
    grant: {
      workspaceRoot, tmpRoot: root,
      scratch: { root: scratch, directory: () => join(scratch, "parent"), share: () => () => {} },
      python: { shimDirectory: scratch, shim: join(scratch, "actspace-python.cmd"), version: "3", corePackages: [], extensionPackages: [] },
    },
  });
  cleanup.push(executor.dispose);
  const artifact = vi.fn(async ({ bytes }: { bytes: Uint8Array }) => ({ artifactId: "output", mediaType: "text/plain", sha256: "test", size: bytes.length }));
  async function run(command: string, options: Args = {}) {
    const args = { command, intent: "shell test", ...options };
    const policy = permissionContract(shell);
    const admittedResources = await policy.extractResources(args, { mode: "full-access", workspaceRoot, canonicalizeFile: async () => { throw new Error("unused"); } });
    expect(await policy.evaluate(args, admittedResources, { workspaceRoot, mode: "full-access", hostCapabilities: ["process"] })).toMatchObject({ kind: "allow" });
    return executor.execute(args, {
      workspaceRoot, sessionId: "session", callId: "call", admittedResources, signal: control.signal,
      backgroundAllowed: !subagentTimeoutMs, createArtifact: artifact,
    } as ToolExecutionContext);
  }
  return { run, source: () => source!, background, control, executor, workspaceRoot, artifact };
}

it.runIf(process.platform === "win32")("mounts independently of Bash and retains the Host's other scratch lease", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pwsh-plugin-")));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const ctx = new CordisContextClass();
  const tools = new ToolRuntime();
  const roots = new HostWritableRoots();
  const release = roots.acquire(root);
  const onProcesses = vi.fn();
  ctx.provide("tools.runtime", tools);
  ctx.provide("actspace.host.session", { dataRoot: root });
  ctx.provide("actspace.host-writable-roots", roots);
  ctx.provide(PROCESS_HOST_PORT_ID, {
    workspaceRoot: root, tmpRoot: root, onProcesses,
    scratch: { root, directory: () => join(root, "session"), share: () => () => {} },
  });
  try {
    await ctx.plugin({ apply: inner => apply(inner as never) });
    expect(tools.registry.listDefinitions().map(item => item.name)).toEqual(["pwsh"]);
    expect(onProcesses).toHaveBeenCalledTimes(1);
    // The mount left the probe running. The first call waits for it and is approved with what it found.
    const args = { command: "Get-Location", intent: "shell test" };
    const { permission } = tools.registry.capture("pwsh");
    const resources = await permission.extractResources(args, { mode: "default", workspaceRoot: root, canonicalizeFile: async () => { throw new Error("unused"); } });
    expect(await permission.evaluate(args, resources, { workspaceRoot: root, mode: "default", hostCapabilities: ["process"] }))
      .toMatchObject({ kind: "ask", reason: expect.stringMatching(/^Run once using PowerShell (7|5\.1)\.\d/) });
  } finally {
    await ctx.fiber.dispose();
  }
  expect(tools.registry.listDefinitions()).toEqual([]);
  expect(roots.has(join(root, "script.ps1"))).toBe(true);
  release();
  expect(roots.has(join(root, "script.ps1"))).toBe(false);
}, LIMIT);

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return false; throw error; }
};

describe.runIf(process.platform === "win32").each(["7", "5.1"])("PowerShell %s", version => {
  let shell: PowerShell;
  beforeAll(async () => {
    const found = await discoverPowerShell("win32", version === "7" ? process.env : { SystemRoot: process.env.SystemRoot }, patientProbe);
    if (version === "7" && found?.version.startsWith("5.") && !process.env.CI) return;
    expect(found?.version.startsWith(version + ".")).toBe(true);
    shell = found!;
  }, LIMIT);

  it("passes Chinese, quotes and line breaks through the Host gate and uses the shared scratch", async ({ skip }) => {
    if (!shell) return skip();
    const { run, background } = await fixture(shell);
    const result = await run("Write-Output '引号 \"中文\"'\nWrite-Output \"第二行 $(Get-Location)\"\nif ($env:TEMP -ne $env:ACTSPACE_SCRATCH -or $env:TMP -ne $env:TEMP -or $env:TMPDIR -ne $env:TEMP) { exit 42 }\n$env:ACTSPACE_SCRATCH\n$env:ACTSPACE_PYTHON");
    expect(result.status, JSON.stringify(result)).toBe("completed");
    const text = result.modelOutput[0];
    if (text.type !== "text") throw new Error("missing text");
    for (const value of ['引号 "中文"', "第二行", "工作 目录", "临时 脚本\\parent", "actspace-python.cmd"]) expect(text.text).toContain(value);
    expect(background.trackProcess).toHaveBeenCalledTimes(1);
  }, LIMIT);

  it("preserves explicit exit codes and captures PowerShell errors without retry", async ({ skip }) => {
    if (!shell) return skip();
    const { run, background } = await fixture(shell);
    expect(await run("exit 17")).toMatchObject({ status: "failed", failure: { code: "PWSH_EXIT_NONZERO" }, summary: expect.stringContaining("17") });
    expect(await run("node -e 'process.exit(23)'")).toMatchObject({ status: "failed", failure: { code: "PWSH_EXIT_NONZERO" }, summary: expect.stringContaining("23") });
    const failed = await run("throw '原生错误'");
    expect(failed.status).toBe("failed");
    expect(JSON.stringify(failed.modelOutput)).toContain("原生错误");
    expect(background.trackProcess).toHaveBeenCalledTimes(3);
  }, LIMIT);

  it("keeps long output as an artifact and supports a bounded inline preview", async ({ skip }) => {
    if (!shell) return skip();
    const { run, artifact } = await fixture(shell);
    const result = await run("Write-Output ('长' * 10000)");
    expect(result.status).toBe("completed");
    expect(result.artifacts).toMatchObject([{ artifactId: "output" }]);
    expect(artifact).toHaveBeenCalledTimes(1);
    expect(Buffer.from(artifact.mock.calls[0][0].bytes).toString("utf8").trim()).toBe("长".repeat(10_000));
    expect(JSON.stringify(result.modelOutput).length).toBeLessThan(9_000);
  }, LIMIT);

  it("cancels a live foreground process and verifies exit", async ({ skip }) => {
    if (!shell) return skip();
    const { run, workspaceRoot, control } = await fixture(shell);
    const running = run("$PID | Set-Content -Encoding ASCII process.txt; Start-Sleep 20");
    let pid = 0;
    await vi.waitFor(async () => {
      pid = Number(await readFile(join(workspaceRoot, "process.txt"), "utf8"));
      expect(pid).toBeGreaterThan(0);
    }, { timeout: 30_000 });
    control.abort();
    expect(await running).toMatchObject({ status: "failed", failure: { code: "TOOL_ABORTED" } });
    expect(alive(pid)).toBe(false);
  }, LIMIT);

  it("times a subagent out without registering a background task", async ({ skip }) => {
    if (!shell) return skip();
    const { run, background } = await fixture(shell, 350);
    expect(await run("Start-Sleep 20", { blockMs: 0 })).toMatchObject({ status: "failed", failure: { code: "PWSH_TIMEOUT" } });
    expect(background.register).not.toHaveBeenCalled();
  }, LIMIT);

  it("streams background output and disposes the live task exactly once", async ({ skip }) => {
    if (!shell) return skip();
    const { run, source, background, executor } = await fixture(shell);
    const result = await run("Write-Output \"就绪 $PID\"; Start-Sleep 20", { blockMs: 0, notifyOnOutput: { pattern: "就绪", reason: "ready" } });
    expect(result.status).toBe("completed");
    expect(source()).toMatchObject({ kind: "pwsh", sessionId: "session", pwsh: { sandboxed: false } });
    await vi.waitFor(() => expect(background.notifyOutputMatch).toHaveBeenCalledTimes(1), { timeout: 30_000 });
    const first = await source().output({ since: 0 });
    const pid = Number(first.text.trim().split(" ")[1]);
    expect(pid).toBeGreaterThan(0);
    expect(first.nextOffset).toBe(Buffer.byteLength(first.text));
    expect((await source().output({ since: first.nextOffset })).text).toBe("");
    await executor.dispose();
    await source().stop("again");
    expect(await source().done).toMatchObject({ status: "stopped" });
    expect(alive(pid)).toBe(false);
    expect(background.register).toHaveBeenCalledTimes(1);
  }, LIMIT);
});

it.runIf(process.platform === "win32")("stops a PowerShell that has not answered when its probe is cancelled", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pwsh-probe-")));
  cleanup.push(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const inbox = join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  // The version query is replaced by a script that outlasts the test, like a PowerShell that hangs while it starts.
  const hang: SandboxHostPort["run"] = spec => createNodeSandboxHostPort().run({
    ...spec, args: [...spec.args.slice(0, -1), `$PID | Set-Content -Encoding ASCII '${join(root, "process.txt")}'; Start-Sleep 120`],
  });
  const cancelled = new AbortController();
  const probe = probeVersion(inbox, cancelled.signal, 120_000, hang);
  probe.catch(() => {});
  let pid = 0;
  await vi.waitFor(async () => {
    pid = Number(await readFile(join(root, "process.txt"), "utf8"));
    expect(pid).toBeGreaterThan(0);
  }, { timeout: 30_000 });
  cancelled.abort();
  await expect(probe).rejects.toBeInstanceOf(PowerShellProbeError);
  await expect(probe).rejects.toThrow(/powershell\.exe could not be checked: cancelled\.$/i);
  expect(alive(pid)).toBe(false);
}, LIMIT);

// Last in the file: it stops a Windows PowerShell while it starts, which must not come before the starts measured above.
it.runIf(process.platform === "win32")("reports an installed PowerShell that does not answer within the probe's limit", async () => {
  const inbox = join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const probe = probeVersion(inbox, undefined, 1);
  await expect(probe).rejects.toBeInstanceOf(PowerShellProbeError);
  await expect(probe).rejects.toThrow(/powershell\.exe could not be checked: timed out after 1ms\.$/i);
}, LIMIT);
