import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { win32 } from "node:path";
import type { BackendProbe, CapabilityLevels, SandboxBackend, SandboxHostPort, SandboxPolicy } from "@actspace/sandbox/types";
import { windowsRequest } from "./request.js";

const SHA256 = "9c2b91cee2a44e11b0b34a625effdbdfc241352385f720f2b309309289425f81";
const VERSION = "mxc-1.2.0";
const missing = (reason: string): BackendProbe => ({ available: false, reason });

/** MXC can exit zero even when PSEC is absent. A missing fact never grants a capability. */
export function readProbe(result: Awaited<ReturnType<SandboxHostPort["run"]>>): BackendProbe {
  if (result.error !== undefined) return missing("Windows sandbox probe could not run.");
  let info: {
    tier?: unknown;
    error?: unknown;
    needsDaclAugmentation?: unknown;
    probes?: { baseContainerApiPresent?: unknown; baseContainerSupportsDenyPaths?: unknown };
  } | null;
  try { info = JSON.parse(result.stdout); }
  catch { return missing("Windows sandbox probe returned invalid JSON."); }
  if (result.exitCode !== 0 || info?.error !== undefined || info?.tier !== "base-container" ||
      info.needsDaclAugmentation === true || info.probes?.baseContainerApiPresent !== true) {
    return missing("Windows ProcessContainer (PSEC) is unavailable or cannot enforce the requested policy.");
  }
  const deny = info.probes.baseContainerSupportsDenyPaths === true ? "full" : "unsupported";
  const capabilities: CapabilityLevels = Object.freeze({
    "filesystem.write": "full", "filesystem.read-deny": deny, "filesystem.write-deny": deny,
    "process.inherit": "full", "process.resource-limits": "unsupported",
    "network.blocked": "full", "network.allowlist": "unsupported", "network.local-ports": "unsupported",
    "network.upstream-proxy": "unsupported", "network.credential-injection": "unsupported",
  });
  return { available: true, version: VERSION, capabilities };
}

export function createWindowsBackend(host: SandboxHostPort): SandboxBackend {
  const executable = host.resources.windowsSandboxPath;
  const probe = async (args: readonly string[] = []): Promise<BackendProbe> => {
    if (host.platform !== "win32") return missing("Windows ProcessContainer requires a Windows Host.");
    if (!executable || !/^[A-Za-z]:[\\/]/.test(executable)) return missing("Bundled wxc-exec.exe is missing.");
    try {
      // Verify the pinned artifact per launch with bounded memory, independent of session history.
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(executable)) hash.update(chunk);
      if (hash.digest("hex") !== SHA256) {
        return missing("Bundled wxc-exec.exe failed integrity verification.");
      }
      return readProbe(await host.run({
        command: executable, args: ["--probe", ...args], cwd: win32.dirname(executable), env: {}, timeoutMs: 5_000,
      }));
    } catch { return missing("Could not verify the Windows sandbox executable or its probe response."); }
  };
  return Object.freeze({
    id: "windows", priority: 100,
    probe: () => probe(),
    async prepare(policy: SandboxPolicy) {
      if (!executable || host.platform !== "win32") throw new Error("Windows sandbox is unavailable.");
      const args = windowsRequest(policy);
      // Status is cached by the manager. Recheck the actual request before each launch.
      const report = await probe(args);
      if (!report.available) throw new Error(report.reason);
      for (const name of policy.requiredCapabilities) {
        if (report.capabilities[name] !== "full") throw new Error("Windows sandbox cannot enforce " + name);
      }
      // MXC owns the one-shot container. No writable policy file or persistent ACL change.
      return { spawn: { command: executable, args, cwd: win32.dirname(executable), env: {} }, async dispose() {} };
    },
  });
}
