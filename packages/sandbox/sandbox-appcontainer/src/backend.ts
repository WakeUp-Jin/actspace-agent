import { createHash, randomUUID } from "node:crypto";
import { lstat, open } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import type { CapabilityLevels, SandboxBackend, SandboxHostPort } from "@actspace/sandbox/types";
import { interpreter, stageRuntime } from "./powershell.js";
import { stagePython } from "./python.js";
import { prepareWorkspace } from "./workspace.js";

const capabilities: CapabilityLevels = Object.freeze({
  "filesystem.write": "full", "filesystem.read-deny": "full", "filesystem.write-deny": "full",
  "network.blocked": "full", "network.allowlist": "unsupported", "network.local-ports": "unsupported",
  "network.upstream-proxy": "unsupported", "network.credential-injection": "unsupported",
  "process.inherit": "full", "process.resource-limits": "unsupported",
});

async function readResource(path: string) {
  const file = await open(path, "r");
  try {
    const opened = await file.stat({ bigint: true });
    const entry = await lstat(path, { bigint: true });
    if (!entry.isFile() || entry.dev !== opened.dev || entry.ino !== opened.ino) throw new Error("Invalid AppContainer resource.");
    return await file.readFile();
  } finally { await file.close(); }
}

async function verify(command: string) {
  if (!isAbsolute(command) || basename(command) !== "appcontainer.exe") throw new Error("Invalid AppContainer resource.");
  const digest = createHash("sha256").update(await readResource(command)).digest("hex");
  if (digest !== (await readResource(command + ".sha256")).toString("ascii").trim()) throw new Error("AppContainer checksum mismatch.");
  return digest;
}

function helper(command: string, args: string[]) {
  // The helper needs the real Host's profile and Temp, never the environment of a tool request.
  const env: NodeJS.ProcessEnv = {};
  for (const name of ["SystemRoot", "WINDIR", "ProgramFiles", "LOCALAPPDATA", "USERPROFILE", "TEMP", "TMP"]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return { command, cwd: dirname(command), args, env };
}

const nonce = () => randomUUID().replaceAll("-", "");
const version = "appcontainer-v1";

export function createAppContainerBackend(host: SandboxHostPort): SandboxBackend {
  const windows = host.resources.windowsSandboxPath;
  const command = host.resources.appContainerPath ?? (windows && isAbsolute(windows) ? join(dirname(windows), "appcontainer.exe") : "");
  let verified: string | undefined;
  async function cleanup(id: string, expected = verified) {
    if (!expected || await verify(command) !== expected) throw new Error("AppContainer changed before cleanup.");
    const result = await host.run({ ...helper(command, ["--cleanup", id]), timeoutMs: 5000 });
    if (result.exitCode !== 0 || result.error) throw new Error("AppContainer profile cleanup failed.");
  }
  return {
    id: "appcontainer", priority: 50, tools: ["pwsh"],
    async probe() {
      verified = undefined;
      if (host.platform !== "win32" || (host.system && host.system.arch !== "x64") || !command) {
        return { available: false, reason: "Requires the Windows x64 AppContainer component." };
      }
      const id = nonce();
      try {
        const expected = await verify(command);
        const result = await host.run({ ...helper(command, ["--probe", id]), timeoutMs: 15_000 });
        if (result.exitCode !== 0 || result.error || result.stdout.trim() !== version) {
          await cleanup(id, expected);
          return { available: false, reason: result.error || result.stderr.trim() || "AppContainer probe failed." };
        }
        verified = expected;
        return { available: true, version, capabilities };
      } catch (error) {
        return { available: false, reason: String(error) };
      }
    },
    async prepare(policy) {
      if (!verified || await verify(command) !== verified) throw new Error("AppContainer component changed or not probed.");
      if (policy.isolation !== "sandboxed" || policy.network.mode === "allowlist" || policy.filesystem.read.mode !== "all" ||
          policy.requiredCapabilities.some(key => capabilities[key] !== "full")) throw new Error("Unsupported AppContainer policy.");
      const shell = interpreter(policy.argv);
      const stage = await prepareWorkspace(policy);
      const base = dirname(stage.root);
      const id = nonce();
      try {
        if (shell === "7") await stageRuntime(policy.argv[0], base);
        if (host.resources.pythonShim && /\b(?:actspace-python|ACTSPACE_PYTHON)\b/i.test(policy.argv[5])) {
          await stagePython(host.resources.pythonShim, base, policy.filesystem);
        }
        return {
          spawn: helper(command, ["--run", id, basename(base), relative(stage.root, stage.cwd), shell, policy.argv[5]]),
          commit: stage.commit,
          async dispose() {
            // Termination can interrupt the helper's finally block. Deleting an absent profile is safe.
            try { await cleanup(id); } finally { await stage.dispose(); }
          },
        };
      } catch (error) {
        await stage.dispose();
        throw error;
      }
    },
  };
}
