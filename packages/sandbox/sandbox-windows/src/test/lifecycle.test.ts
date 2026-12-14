import { fileURLToPath } from "node:url";
import { CordisContextClass } from "@actspace/cordis-adapter";
import { createNodeSandboxHostPort, createSandboxService, SANDBOX_HOST_PORT_ID, SANDBOX_SERVICE_ID, type SandboxHostPort, type SandboxPolicy } from "@actspace/sandbox";
import { describe, expect, it, vi } from "vitest";
import { createWindowsBackend, readProbe } from "../backend.js";
import { apply, manifest } from "../index.js";
import { windowsRequest } from "../request.js";

const native = { tier: "base-container", probes: { baseContainerApiPresent: true, baseContainerSupportsDenyPaths: true } };
const response = (value: unknown) => ({ exitCode: 0, stderr: "", stdout: JSON.stringify(value) });
const policy: SandboxPolicy = {
  purpose: "tool", isolation: "sandboxed", fingerprint: "fixture",
  argv: ["C:\\Power Shell\\pwsh.exe", "-Command", 'Write-Output "你好"', "", "C:\\test\\"],
  cwd: "D:\\项目 A", scratchDir: "D:\\scratch", env: { SystemRoot: "C:\\Windows", LOCALAPPDATA: "C:\\Local", LANG: "", TERM: undefined },
  filesystem: { read: { mode: "all" }, readWrite: ["D:\\项目 A"], denyRead: ["C:\\private"], denyWrite: ["D:\\项目 A\\.git\\hooks"] },
  network: { mode: "blocked" }, requiredCapabilities: ["filesystem.write", "filesystem.read-deny", "filesystem.write-deny", "process.inherit"],
};
function decode(input: SandboxPolicy) {
  const [key, payload] = windowsRequest(input);
  expect(key).toBe("--config-base64");
  return JSON.parse(Buffer.from(payload, "base64").toString("utf8"));
}

describe("Windows sandbox policy", () => {
  it("preserves UTF-8, CreateProcessW argument boundaries, denials and the supplied environment", () => {
    expect(decode(policy)).toEqual({
      version: "1.0.0", containment: "processcontainer",
      process: {
        commandLine: '"C:\\Power Shell\\pwsh.exe" "-Command" "Write-Output \\"你好\\"" "" "C:\\test\\\\"',
        cwd: policy.cwd, env: ["SystemRoot=C:\\Windows", "LOCALAPPDATA=C:\\Local", "LANG="], inheritDefaultEnv: false,
      },
      filesystem: { readonlyPaths: ["C:\\Power Shell"], readwritePaths: policy.filesystem.readWrite,
        deniedPaths: [...policy.filesystem.denyRead, ...policy.filesystem.denyWrite] },
      network: { egress: { default: "deny" }, ingress: { default: "deny", hostLoopback: "deny" } },
      telemetry: { enabled: false },
    });
  });

  it("keeps only the tool environment and prevents proxy credentials from reaching argv or errors", () => {
    const env = { ...policy.env, API_KEY: "synthetic", OTHER: "confidential", ACTSPACE_SCRATCH: policy.scratchDir,
      Path: "C:\\tools", http_proxy: "http://127.0.0.1:7890", NO_PROXY: "localhost,10.0.0.0/8" };
    const open = { ...policy, env, network: { mode: "unrestricted" as const } };
    const entries = decode(open).process.env;
    expect(entries).toEqual(expect.arrayContaining(["ACTSPACE_SCRATCH=" + policy.scratchDir, "Path=C:\\tools", "http_proxy=http://127.0.0.1:7890"]));
    expect(JSON.stringify(entries)).not.toMatch(/synthetic|confidential/);
    expect(JSON.stringify(decode({ ...policy, env }).process.env)).not.toMatch(/proxy/i);
    for (const value of ["http://user:private@example.org", "http://example.org/?token=private", "private@example.org:80"]) {
      expect(() => decode({ ...open, env: { ...env, http_proxy: value } })).toThrow("Windows sandbox requires a proxy address without credentials.");
    }
  });

  it("allows Git for Windows to read its bundled tools through the bash shim", () => {
    const request = decode({ ...policy, argv: ["C:\\Program Files\\Git\\bin\\bash.exe", "-c", "pwd"], network: { mode: "unrestricted" } });
    expect(request.filesystem.readonlyPaths).toEqual(["C:\\Program Files\\Git"]);
    expect(request.network).toEqual({ egress: { default: "allow" }, ingress: { default: "allow", hostLoopback: "allow" } });
  });

  it("rejects unsupported policies or missing data instead of widening access", () => {
    const cases: Partial<SandboxPolicy>[] = [
      { isolation: "none" }, { network: { mode: "allowlist", domains: ["example.com"] } }, { limits: { cpuSeconds: 1 } },
      { filesystem: { ...policy.filesystem, read: { mode: "only", paths: [policy.cwd] } } },
      { filesystem: { ...policy.filesystem, readWrite: ["D:\\"] } },
      { filesystem: { ...policy.filesystem, readWrite: ["c:\\PRIVATE\\child"] } },
      { argv: ["C:\\private\\pwsh.exe"] }, { argv: ["pwsh.exe"] }, { argv: [...policy.argv, "\0"] },
      { argv: [...policy.argv, "x".repeat(30_000)] }, { env: { SYSTEMROOT: "C:\\Windows" } }, { env: {} },
    ];
    for (const input of cases) expect(() => windowsRequest({ ...policy, ...input })).toThrow();
  });
});

describe("Windows sandbox probe", () => {
  it("requires a confirmed native tier and treats a zero exit with a PSEC error as unavailable", () => {
    for (const result of [
      response(null), response({}), response({ ...native, error: "PSEC is not enabled" }),
      response({ ...native, tier: "appcontainer-dacl" }), response({ ...native, needsDaclAugmentation: true }),
      response({ ...native, probes: {} }), { ...response(native), stdout: "not JSON" },
      { ...response(native), exitCode: 1 }, { ...response(native), error: "timed out" },
    ]) expect(readProbe(result)).toMatchObject({ available: false, reason: expect.any(String) });
  });

  it("reports only the capabilities that the runner can enforce", () => {
    expect(readProbe(response(native))).toMatchObject({ available: true, capabilities: {
      "filesystem.write": "full", "filesystem.read-deny": "full", "filesystem.write-deny": "full",
      "network.blocked": "full", "network.allowlist": "unsupported", "network.local-ports": "unsupported",
      "network.upstream-proxy": "unsupported", "network.credential-injection": "unsupported",
      "process.inherit": "full", "process.resource-limits": "unsupported",
    } });
    expect(readProbe(response({ ...native, probes: { baseContainerApiPresent: true } }))).toMatchObject({
      available: true, capabilities: { "filesystem.read-deny": "unsupported", "filesystem.write-deny": "unsupported" },
    });
  });

  it("never starts an unverified binary or falls through to the shell", async () => {
    const run = vi.fn<SandboxHostPort["run"]>();
    const spawn = vi.fn<SandboxHostPort["spawn"]>();
    for (const resources of [{}, { windowsSandboxPath: "wxc-exec.exe" }, { windowsSandboxPath: fileURLToPath(import.meta.url) }]) {
      const host: SandboxHostPort = { platform: "win32", homeDir: "C:\\Users\\test", resources, run, spawn };
      const backend = createWindowsBackend(host);
      expect(await backend.probe()).toMatchObject({ available: false });
      await expect(backend.prepare(policy)).rejects.toThrow();
    }
    expect(run).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe("sandbox-windows lifecycle", () => {
  it("declares the two service dependencies and requires both", () => {
    expect(manifest.behaviors[0]).toMatchObject({ entryId: "sandbox-windows", provides: [], injects: [SANDBOX_SERVICE_ID, SANDBOX_HOST_PORT_ID] });
    expect(() => apply(new CordisContextClass() as never)).toThrow("sandbox-windows requires");
  });
  it.each(["win32", "darwin", "linux"] as const)("registers only on a Windows Host and cleans up on %s", async platform => {
    const host = { ...createNodeSandboxHostPort(), platform };
    const sandbox = createSandboxService({ host });
    const ctx = new CordisContextClass();
    ctx.provide(SANDBOX_SERVICE_ID, sandbox);
    ctx.provide(SANDBOX_HOST_PORT_ID, host);
    await ctx.plugin({ inject: [SANDBOX_SERVICE_ID, SANDBOX_HOST_PORT_ID], apply: inner => apply(inner as never) });
    const none = ["No sandbox backend is registered."];
    expect((await sandbox.status()).reasons).toEqual(platform === "win32" ? [expect.stringContaining("windows:")] : none);
    await ctx.fiber.dispose();
    expect((await sandbox.status()).reasons).toEqual(none);
  });
});
