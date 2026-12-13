import { execFile } from "node:child_process";
import { access, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, resolve } from "node:path";
import { codexCommandEnv, nvmCodexBins } from "./codex-nvm.js";
import { firstLine } from "./process.js";
import type { EngineAvailability, EngineId } from "./types.js";

export type EngineDetector = {
  detect(engine: EngineId, opts?: { env?: NodeJS.ProcessEnv }): Promise<EngineAvailability>;
};
/**
 * 查引擎命令行工具在哪。每个检测器自己持有一份缓存：最多 32 个 shell/PATH 环境，60 秒过期，失败的查找也过期。
 * 缓存不放在模块里：Harness 里的插件副本会得到另一份模块，由插件持有检测器，副本和原件才不会各查各的。
 */
export function createEngineDetector(): EngineDetector {
  const cache = new Map<string, { expires: number; result: Promise<EngineAvailability> }>();
  return {
    detect(engine, opts = {}) {
      const { name, key } = detectionKey(engine, opts);
      const cached = cache.get(key);
      if (cached && cached.expires > Date.now()) return cached.result;
      const result = lookup(name, opts.env ?? process.env, opts.env !== undefined);
      if (cache.size >= 32) cache.delete(cache.keys().next().value!);
      cache.set(key, { expires: Date.now() + 60_000, result });
      return result;
    },
  };
}
/** 不缓存的一次查找。需要缓存时用 `createEngineDetector()`。 */
export function detectEngine(engine: EngineId, opts: { env?: NodeJS.ProcessEnv } = {}): Promise<EngineAvailability> {
  return lookup(detectionKey(engine, opts).name, opts.env ?? process.env, opts.env !== undefined);
}
function detectionKey(engine: EngineId, opts: { env?: NodeJS.ProcessEnv }): { name: string; key: string } {
  const env = opts.env ?? process.env;
  const name = engine === "claude-code" ? "claude" : "codex";
  return { name, key: [name, env.SHELL, env.PATH, env.PATHEXT, env.HOME, env.NVM_DIR, opts.env ? "injected" : "login"].join("\0") };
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
  // A GUI launch may never load the interactive shell that selects Node. Keep explicitly supplied PATHs isolated.
  if (name === "codex" && !injected && process.platform !== "win32") {
    for (const bin of await nvmCodexBins(env)) {
      const command = resolve(bin, name);
      if (!(await executable(command))) continue;
      // Keep the bin symlink: its real path is usually a JS file in lib/node_modules.
      const error = await version(command, codexCommandEnv(command, env));
      if (!error) return { available: true, command };
      firstError ??= error;
    }
  }
  return { available: false, reason: firstError ?? `本机没有找到 ${name} 命令` };
}

export async function detectEngineCapabilities(engine:EngineId, opts:{env?:NodeJS.ProcessEnv; engineRunnable(engine:EngineId):Promise<boolean>}):Promise<import("@actspace/shared/host-protocol").HostEngineDetection> {
  const availability = await detectEngine(engine,opts);
  const runnable = !!availability.command && await opts.engineRunnable(engine);
  // Both drivers implement approval callbacks but neither exports native Space member tools.
  const reason = runnable ? undefined : availability.available ? "外部引擎未登录或无法确认登录状态。" : "未找到可用的外部引擎。";
  return {available:availability.available,reason,runnable,memberTools:[],approvals:runnable};
}
