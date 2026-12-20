import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { CordisContextClass } from "@actspace/cordis-adapter";
import { PROCESS_HOST_PORT_ID, ToolRuntime, type ToolExecutionContext } from "@actspace/tool-runtime";
import { discoverPowerShell, PowerShellProbeError } from "../interpreter.js";
import { apply, type PwshToolsService } from "../plugin.js";

// Only discovery is replaced: a real probe needs Windows and a PowerShell that is too slow to answer.
vi.mock("../interpreter.js", async importOriginal => ({
  ...await importOriginal<typeof import("../interpreter.js")>(), discoverPowerShell: vi.fn(),
}));

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function mount() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pwsh-probe-")));
  roots.push(root);
  const ctx = new CordisContextClass();
  const runtime = new ToolRuntime();
  ctx.provide("tools.runtime", runtime);
  ctx.provide("actspace.host.session", { dataRoot: root });
  ctx.provide(PROCESS_HOST_PORT_ID, {
    workspaceRoot: root, tmpRoot: root,
    scratch: { root, directory: () => join(root, "session"), share: () => () => {} },
  });
  return { ctx, runtime, plugin: ctx.plugin({ apply: inner => apply(inner as never) }) };
}

const args = { command: "Get-Location", intent: "确认工作区" };

it("names the installed interpreter that failed its probe instead of suggesting an install", async () => {
  const failure = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe could not be checked: timed out after 20000ms.";
  vi.mocked(discoverPowerShell).mockRejectedValueOnce(new PowerShellProbeError(failure));
  const { ctx, runtime, plugin } = await mount();
  await plugin;
  const reason = `PowerShell is unavailable: ${failure} ActSpace checks again the next time it starts.`;
  expect((ctx.get("tools.pwsh-tools") as PwshToolsService).unavailableReason).toBe(reason);
  const registration = runtime.registry.capture("pwsh");
  expect(await registration.permission.evaluate(args, [], {} as never)).toEqual({ kind: "deny", code: "CAPABILITY_UNAVAILABLE", reason });
  expect(await registration.executor.execute(args, {} as ToolExecutionContext)).toMatchObject({
    status: "failed", failure: { code: "CAPABILITY_UNAVAILABLE", message: reason },
  });
  await ctx.fiber.dispose();
});

it("keeps the install hint when no PowerShell is installed", async () => {
  vi.mocked(discoverPowerShell).mockResolvedValueOnce(undefined);
  const { ctx, runtime, plugin } = await mount();
  await plugin;
  const reason = "PowerShell is unavailable. On Windows, install PowerShell 7 or enable Windows PowerShell 5.1.";
  expect((ctx.get("tools.pwsh-tools") as PwshToolsService).unavailableReason).toBe(reason);
  expect(await runtime.registry.capture("pwsh").permission.evaluate(args, [], {} as never)).toMatchObject({ kind: "deny", reason });
  await ctx.fiber.dispose();
});

it("does not turn an unexpected discovery error into an unavailable tool", async () => {
  vi.mocked(discoverPowerShell).mockRejectedValueOnce(new Error("probe bug"));
  const { ctx, runtime, plugin } = await mount();
  await expect(plugin).rejects.toThrow("probe bug");
  expect(() => runtime.registry.capture("pwsh")).toThrow();
  await ctx.fiber.dispose();
});
