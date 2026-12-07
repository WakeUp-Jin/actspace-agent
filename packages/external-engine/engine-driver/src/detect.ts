import { execFile } from "node:child_process";
import { access, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, resolve } from "node:path";
import { firstLine } from "./process.js";
import type { EngineAvailability, EngineId } from "./types.js";

// At most 32 shell/PATH environments, expiring after 60s; failed lookups expire too.
const cache = new Map<string, { expires: number; result: Promise<EngineAvailability> }>();
export function detectEngine(engine: EngineId, opts: { env?: NodeJS.ProcessEnv } = {}): Promise<EngineAvailability> {
  const env = opts.env ?? process.env;
  const name = engine === "claude-code" ? "claude" : "codex";
  const key = [name, env.SHELL, env.PATH, env.PATHEXT, env.HOME, opts.env ? "injected" : "login"].join("\0");
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.result;
  const result = lookup(name, env, opts.env !== undefined);
  if (cache.size >= 32) cache.delete(cache.keys().next().value!);
  cache.set(key, { expires: Date.now() + 60_000, result });
  return result;
}
async function executable(path: string): Promise<string | undefined> {
  try {
    await access(path, process.platform === "win32" ? constants.F_OK : constants.X_OK);
    return await realpath(path);
  } catch {
    return undefined;
  }
}
async function loginPath(env: NodeJS.ProcessEnv): Promise<string | undefined> {
  return new Promise((resolvePath) => {
    execFile(
      env.SHELL || "/bin/sh",
      ["-lc", "printf '%s\\n' \"$PATH\""],
      { env, timeout: 5000, encoding: "utf8", maxBuffer: 64 * 1024 },
      (error, stdout) => {
        resolvePath(error ? undefined : stdout.trim().split("\n").at(-1));
      },
    );
  });
}
function version(command: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  return new Promise((resolveVersion) => {
    execFile(
      command,
      ["--version"],
      { env, timeout: 5000, encoding: "utf8", maxBuffer: 64 * 1024 },
      (error, stdout, stderr) => {
        resolveVersion(error ? firstLine(stderr.trim() || stdout.trim() || error) : undefined);
      },
    );
  });
}
async function lookup(name: string, env: NodeJS.ProcessEnv, injected: boolean): Promise<EngineAvailability> {
  const path = !injected && process.platform !== "win32" ? await loginPath(env) : undefined;
  // Terminal PATH is also a fallback when a GUI login shell has a stale installation first.
  const dirs = new Set([...(path ?? "").split(delimiter), ...(env.PATH ?? "").split(delimiter)].filter(Boolean));
  const extensions = process.platform === "win32" ? (env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";") : [""];
  const seen = new Set<string>();
  let firstError: string | undefined;
  for (const dir of dirs) {
    for (const extension of extensions) {
      const command = await executable(resolve(dir, name + extension));
      if (!command || seen.has(command)) continue;
      seen.add(command);
      const error = await version(command, env);
      if (!error) return { available: true, command };
      firstError ??= error;
    }
  }
  return { available: false, reason: firstError ?? `本机没有找到 ${name} 命令` };
}
