import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createNodeSandboxHostPort, createSandboxService, resolvePolicy, sandboxTemplate, type SandboxHostPort, type SandboxRequest } from "@actspace/sandbox";
import { describe, expect, it, vi } from "vitest";
import { createWindowsBackend } from "../backend.js";

const windowsSandboxPath = fileURLToPath(new URL("../../../../../dist/sandbox-components/win32-x64/wxc-exec.exe", import.meta.url));
const requireIsolation = process.env.ACTSPACE_TEST_WINDOWS_SANDBOX === "1";
const windows = process.platform === "win32" && process.arch === "x64";
const prepared = windows && existsSync(windowsSandboxPath);

// Exercise both the configured probe and one-shot executable against disposable fixtures.
describe.runIf(prepared || requireIsolation)("bundled Windows ProcessContainer", () => {
  it("checks the selected binary and the exact per-command policy before each launch", async () => {
    expect(prepared, "Run node scripts/prepare-windows-sandbox.mjs on Windows x64").toBe(true);
    const host = createNodeSandboxHostPort({ windowsSandboxPath });
    const success = {
      exitCode: 0, stderr: "", stdout: JSON.stringify({ tier: "base-container",
        probes: { baseContainerApiPresent: true, baseContainerSupportsDenyPaths: true } }),
    };
    const run = vi.fn<SandboxHostPort["run"]>().mockResolvedValue(success);
    const backend = createWindowsBackend({ ...host, run });
    const resolved = await resolvePolicy({
      purpose: "tool", isolation: "sandboxed", argv: [process.execPath, "--version"], cwd: process.cwd(),
      env: { SystemRoot: process.env.SystemRoot, LOCALAPPDATA: process.env.LOCALAPPDATA }, scratchDir: process.cwd(),
    }, sandboxTemplate("tool", host));
    if (!resolved.ok) throw new Error(resolved.reasons.join());
    expect(await backend.probe()).toMatchObject({ available: true });
    const launch = await backend.prepare(resolved.policy);
    expect(launch.spawn.command).toBe(windowsSandboxPath);
    expect(launch.spawn.env).toEqual({});
    expect(run.mock.calls[1][0]).toMatchObject({ command: windowsSandboxPath, args: ["--probe", ...launch.spawn.args], timeoutMs: 5_000 });
    await launch.dispose();
    run.mockResolvedValueOnce({ ...success, exitCode: 1 });
    await expect(backend.prepare(resolved.policy)).rejects.toThrow(/cannot enforce/);
    run.mockResolvedValueOnce({ ...success, stdout: JSON.stringify({ tier: "base-container", probes: { baseContainerApiPresent: true } }) });
    await expect(backend.prepare(resolved.policy)).rejects.toThrow(/filesystem.read-deny/);
  });

  it("isolates a parent and child, or refuses the request when PSEC support is missing", async () => {
    expect(prepared, "Run node scripts/prepare-windows-sandbox.mjs on Windows x64").toBe(true);
    const root = await realpath(await mkdtemp(join(tmpdir(), "actspace 沙箱 ")));
    try {
      const cwd = join(root, "workspace");
      const config = join(cwd, ".git", "config");
      const denied = join(root, "private.txt");
      const outside = join(root, "outside.txt");
      await mkdir(join(cwd, ".git"), { recursive: true });
      await writeFile(config, "original");
      await writeFile(denied, "fixture");
      await writeFile(outside, "outside");
      const port = createNodeSandboxHostPort({ windowsSandboxPath });
      const run = vi.fn(port.run);
      const spawn = vi.fn(port.spawn);
      const host = { ...port, run, spawn, homeDir: join(root, "home"), secretsPath: denied };
      const service = createSandboxService({ host });
      const backend = createWindowsBackend(host);
      service.register(backend);
      const status = await service.status();
      expect(run).toHaveBeenCalledTimes(1);
      const probe = await run.mock.results[0].value;
      expect(probe.exitCode).toBe(0);
      const info = JSON.parse(probe.stdout);
      // The same assertions must hold for a child process inside the container.
      const check = [
        "const fs = require('node:fs');",
        "function denied(op) { try { op(); } catch(e) { if (['EACCES','EPERM','ENOENT'].includes(e.code)) return; throw e; } process.exit(80); }",
        "denied(() => fs.readFileSync('../private.txt'));",
        "denied(() => fs.writeFileSync('.git/config', 'changed'));",
        "denied(() => fs.writeFileSync('../outside.txt', 'changed'));",
        "fs.writeFileSync(process.argv[1], 'verified');",
      ].join(" ");
      const script = check + " require('node:child_process').execFileSync(process.execPath, ['-e', " + JSON.stringify(check) + ", 'child.txt']);";
      const request: SandboxRequest = {
        purpose: "tool", isolation: "sandboxed", cwd, scratchDir: cwd, filesystem: { readWrite: [cwd] },
        argv: [process.execPath, "-e", script, "parent.txt"], timeoutMs: 10_000, network: { mode: "blocked" },
        env: { SystemRoot: process.env.SystemRoot, LOCALAPPDATA: process.env.LOCALAPPDATA, TEMP: cwd, TMP: cwd },
      };
      const result = await service.run(request).result;
      if (!status.available) {
        expect(info.probes).toBeDefined();
        expect(Boolean(info.error) || info.probes.baseContainerSupportsDenyPaths !== true).toBe(true);
        expect(result.outcome).toMatchObject({ status: "prepare_failed" });
        expect(spawn).not.toHaveBeenCalled();
        expect(existsSync(join(cwd, "parent.txt"))).toBe(false);
        const policy = await resolvePolicy(request, sandboxTemplate("tool", host));
        if (!policy.ok) throw new Error(policy.reasons.join());
        await expect(backend.prepare(policy.policy)).rejects.toThrow();
        const configured = await run.mock.results[1].value;
        expect(JSON.parse(configured.stdout).error).toBeTruthy();
        console.info("Windows sandbox unavailable on this host:", status.reasons.join(" "));
        expect(requireIsolation, "This worker must provide native PSEC and deny-path support").toBe(false);
        return;
      }
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(spawn.mock.calls[0][0].command).toBe(windowsSandboxPath);
      expect(result).toMatchObject({ outcome: { status: "exited", exitCode: 0 }, facts: { isolation: "sandboxed", backend: { id: "windows" }, cleanup: "ok" } });
      for (const name of ["parent.txt", "child.txt"]) expect(await readFile(join(cwd, name), "utf8")).toBe("verified");
      expect(await readFile(config, "utf8")).toBe("original");
      expect(await readFile(denied, "utf8")).toBe("fixture");
      expect(await readFile(outside, "utf8")).toBe("outside");
      console.info("Windows sandbox isolated both processes.");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);
});
