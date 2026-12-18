import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CordisContextClass } from "@actspace/cordis-adapter";
import { createNodeSandboxHostPort, createSandboxService, SANDBOX_HOST_PORT_ID, SANDBOX_SERVICE_ID, type SandboxHostPort, type SandboxPolicy } from "@actspace/sandbox";
import { describe, expect, it, vi } from "vitest";
import { apply, createAppContainerBackend, manifest } from "../index.js";
import { interpreter, stageRuntime } from "../powershell.js";

it("records the local OS and architecture without inferring backend capabilities", () => {
  const host = createNodeSandboxHostPort();
  expect(host.system).toMatchObject({ arch: process.arch, release: expect.any(String) });
  if (process.platform === "win32") expect(host.system?.build).toBe(Number(host.system?.release.split(".")[2]));
  else expect(host.system?.build).toBeUndefined();
});

it("refuses unrelated interpreters and mode switching flags", () => {
  const flags = ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "echo hi"];
  expect(interpreter(["C:\\Programs\\pwsh.exe", ...flags])).toBe("7");
  expect(() => interpreter(["pwsh.exe", ...flags])).toThrow();
  expect(() => interpreter(["C:\\test\\powershell.exe", ...flags])).toThrow();
  expect(() => interpreter(["C:\\test\\pwsh.exe", "-File", ...flags])).toThrow();
});

it("rechecks the PowerShell installation before staging", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pwsh-stage-")));
  try {
    const exe = join(root, "pwsh.exe");
    await writeFile(exe, "");
    await expect(stageRuntime(exe, root)).rejects.toThrow(/Incomplete pwsh runtime.*pwsh.dll/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("requires an actual success probe, checks the digest again and never runs a changed helper", async () => {
  const root = await mkdtemp(join(tmpdir(), "appcontainer-probe-"));
  const path = join(root, "appcontainer.exe");
  const run = vi.fn<SandboxHostPort["run"]>().mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
  const host = { ...createNodeSandboxHostPort({ appContainerPath: path }), run, platform: "win32" as const,
    system: { arch: "x64", release: "10.0.19045", build: 19045 } };
  const backend = createAppContainerBackend(host);
  async function fixture(value: string) {
    await writeFile(path, value);
    await writeFile(path + ".sha256", createHash("sha256").update(value).digest("hex"));
  }
  try {
    await fixture("original");
    await writeFile(path, "corrupted");
    expect(await backend.probe()).toMatchObject({ available: false });
    expect(run).not.toHaveBeenCalled();
    await fixture("original");
    expect(await createAppContainerBackend({ ...host, platform: "darwin" }).probe()).toMatchObject({ available: false });
    expect(run).not.toHaveBeenCalled();
    expect(await backend.probe()).toMatchObject({ available: false });
    await expect(backend.prepare({} as SandboxPolicy)).rejects.toThrow(/not probed/);
    expect(run.mock.calls.map(([spec]) => spec.args[0])).toEqual(["--probe", "--cleanup"]);
    run.mockResolvedValue({ exitCode: 0, stdout: "appcontainer-v1", stderr: "" });
    const service = createSandboxService({ host });
    service.register(backend);
    expect((await service.status("tool", "bash")).available).toBe(false);
    expect((await service.status("tool", "pwsh")).backend?.id).toBe("appcontainer");
    await fixture("replacement");
    await expect(backend.prepare({} as SandboxPolicy)).rejects.toThrow(/changed/);
    expect(run).toHaveBeenCalledTimes(3);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

describe("sandbox-appcontainer lifecycle", () => {
  it("declares the two service dependencies and requires both", () => {
    expect(manifest.behaviors[0]).toMatchObject({ entryId: "sandbox-appcontainer", provides: [], injects: [SANDBOX_SERVICE_ID, SANDBOX_HOST_PORT_ID] });
    expect(() => apply(new CordisContextClass() as never)).toThrow("sandbox-appcontainer requires");
  });
  it.each(["win32", "darwin", "linux"] as const)("registers only on a Windows Host and cleans up on %s", async platform => {
    const host = { ...createNodeSandboxHostPort(), platform };
    const sandbox = createSandboxService({ host });
    const ctx = new CordisContextClass();
    ctx.provide(SANDBOX_SERVICE_ID, sandbox);
    ctx.provide(SANDBOX_HOST_PORT_ID, host);
    await ctx.plugin({ inject: [SANDBOX_SERVICE_ID, SANDBOX_HOST_PORT_ID], apply: inner => apply(inner as never) });
    const none = ["No sandbox backend is registered."];
    expect((await sandbox.status()).reasons).toEqual(platform === "win32" ? [expect.stringContaining("appcontainer:")] : none);
    await ctx.fiber.dispose();
    expect((await sandbox.status()).reasons).toEqual(none);
  });
});
