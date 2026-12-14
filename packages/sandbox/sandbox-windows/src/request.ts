import { win32 } from "node:path";
import { isCredentialEnvValue, isLexicallyInside } from "@actspace/shared";
import type { SandboxPolicy } from "@actspace/sandbox/types";

// MXC transports the request via argv. Never serialize the whole Host environment.
const ENV_NAMES = new Set([
  "PATH", "PATHEXT", "SYSTEMROOT", "COMSPEC", "WINDIR", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432",
  "PROGRAMDATA", "APPDATA", "LOCALAPPDATA", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "TEMP", "TMP", "TMPDIR",
  "HOME", "LANG", "LC_ALL", "TZ", "TERM", "PSMODULEPATH", "ACTSPACE_SCRATCH", "ACTSPACE_PYTHON", "ACTSPACE_PYTHON_EXT",
]);
const PROXY_NAMES = new Set(["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"]);

function plainProxy(value: string): boolean {
  if (!value) return true;
  try {
    const url = new URL(value.includes("://") ? value : "http://" + value);
    return ["http:", "https:", "socks:", "socks4:", "socks5:", "socks5h:"].includes(url.protocol)
      && !!url.hostname && !url.username && !url.password && !url.search && !url.hash && (!url.pathname || url.pathname === "/");
  } catch { return false; }
}

function toolEnvironment(policy: SandboxPolicy): string[] {
  const env: string[] = [];
  const present = new Set<string>();
  for (const [key, value] of Object.entries(policy.env)) {
    if (value === undefined) continue;
    const name = key.toUpperCase();
    if (PROXY_NAMES.has(name)) {
      if (policy.network.mode === "blocked") continue;
      if (name === "NO_PROXY" ? /[@/?#]/.test(value.replace(/\/\d+\b/g, "")) : !plainProxy(value)) {
        throw new Error("Windows sandbox requires a proxy address without credentials.");
      }
    } else if (!ENV_NAMES.has(name)) continue;
    if (value.includes("\0") || isCredentialEnvValue(name, value)) throw new Error("Invalid Windows sandbox environment.");
    if (value) present.add(name);
    env.push(key + "=" + value);
  }
  for (const required of ["SYSTEMROOT", "LOCALAPPDATA"]) {
    if (!present.has(required)) throw new Error("Windows ProcessContainer requires " + required + " in the tool environment.");
  }
  return env;
}

// Serialize argv for CreateProcessW, never for cmd.exe. A run of backslashes
// before a quote (including the closing quote) must itself be escaped.
function quote(arg: string): string {
  if (arg.includes("\0")) throw new Error("Windows arguments cannot contain NUL.");
  const escaped = arg.replace(/\\+|"/g, (run: string, offset: number) => {
    if (run === '"') return '\\"';
    const next = arg[offset + run.length];
    return next === undefined || next === '"' ? run + run : run;
  });
  return '"' + escaped + '"';
}

export function windowsRequest(policy: SandboxPolicy): readonly string[] {
  if (policy.isolation !== "sandboxed" || policy.network.mode === "allowlist" ||
      policy.filesystem.read.mode !== "all" || (policy.limits && Object.keys(policy.limits).length)) {
    throw new Error("Unsupported Windows sandbox policy.");
  }
  const { readWrite, denyRead, denyWrite } = policy.filesystem;
  const program = policy.argv[0];
  if (!program || !/^[a-z]:[\\/]/i.test(program)) throw new Error("Windows sandbox requires an absolute executable.");
  // BaseContainer lets an explicit grant under a denied parent win. Reject
  // conflicting grants. A write prohibition is tightened to a full denial.
  const deniedPaths = [...new Set([...denyRead, ...denyWrite])];
  const bin = win32.dirname(program);
  // Git for Windows launches usr/bin/bash.exe through its bin/bash.exe shim.
  const gitBash = win32.basename(program).toLowerCase() === "bash.exe" && win32.basename(bin).toLowerCase() === "bin";
  const readonlyPaths = [gitBash ? win32.dirname(bin) : bin];
  for (const path of [...readWrite, ...readonlyPaths]) {
    if (win32.parse(path).root === path ||
        deniedPaths.some(root => isLexicallyInside(win32, root, path, { includeRoot: true }))) {
      throw new Error("Windows sandbox cannot grant a volume root or a path inside a denial.");
    }
  }
  const env = toolEnvironment(policy);
  const action = policy.network.mode === "blocked" ? "deny" : "allow";
  const request = {
    version: "1.0.0", containment: "processcontainer",
    filesystem: { readonlyPaths, readwritePaths: readWrite, deniedPaths },
    network: { egress: { default: action }, ingress: { default: action, hostLoopback: action } },
    process: { commandLine: policy.argv.map(quote).join(" "), cwd: policy.cwd, env, inheritDefaultEnv: false },
    telemetry: { enabled: false },
  };
  const payload = Buffer.from(JSON.stringify(request), "utf8").toString("base64");
  // Reserve room for the Host's Windows process-tracking launcher and helper path.
  if (payload.length > 30_000) throw new Error("Windows sandbox request exceeds the command-line limit.");
  return ["--config-base64", payload];
}
