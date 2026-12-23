import { execFile } from "node:child_process";
import { access, realpath, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { engineCommandEnv, nvmBins } from "./engine-nvm.js";
import { readEnginePreference, type EnginePreference } from "./engine-paths.js";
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
    async detect(engine, opts = {}) {
      const { name, key: base } = detectionKey(engine, opts);
      const preference: EnginePreference = opts.env ? { revision: "" } : await readEnginePreference(engine);
      if (preference.error) return { available: false, reason: preference.error };
      // A launcher may be moved, removed or upgraded without a change to the stored choice.
      const file = preference.command && isAbsolute(preference.command)
        ? await stat(preference.command).catch(() => undefined)
        : undefined;
      const key = JSON.stringify([base, preference.command, preference.revision, file?.ino, file?.ctimeMs]);
      const cached = cache.get(key);
      if (cached && cached.expires > Date.now()) return cached.result;
      const result = opts.env ? lookup(name, opts.env, true) : detectPreferred(engine, preference);
      if (cache.size >= 32) cache.delete(cache.keys().next().value!);
      cache.set(key, { expires: Date.now() + 60_000, result });
      return result;
    },
  };
}
/** 不缓存的一次查找。需要缓存时用 `createEngineDetector()`。 */
export async function detectEngine(engine: EngineId, opts: { env?: NodeJS.ProcessEnv } = {}): Promise<EngineAvailability> {
  if (opts.env) return lookup(detectionKey(engine, opts).name, opts.env, true);
  return detectPreferred(engine, await readEnginePreference(engine));
}
function detectPreferred(engine: EngineId, preference: EnginePreference): Promise<EngineAvailability> {
  if (preference.error) return Promise.resolve({ available: false, reason: preference.error });
  if (preference.command !== undefined) return checkEngineCommand(engine, preference.command);
  return lookup(detectionKey(engine, {}).name, process.env, false);
}

/** Desktop-only inspection. The Host protocol never returns a local executable path. */
export async function inspectEnginePath(engine: EngineId, desktopRoot: string) {
  const preference = await readEnginePreference(engine, desktopRoot);
  const status = await detectPreferred(engine, preference);
  return {
    custom: preference.command !== undefined || !!preference.error,
    path: preference.command ?? status.command,
    reason: status.available ? undefined : preference.error ?? (preference.command !== undefined ? status.reason : "未找到可用的命令。"),
  };
}

// A copied Windows environment is a plain object, without process.env's case-insensitive lookup.
function searchVariable(env: NodeJS.ProcessEnv, name: "PATH" | "PATHEXT"): string | undefined {
  if (process.platform !== "win32" || env[name] !== undefined) return env[name];
  const key = Object.keys(env).find((key) => key.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
}
function detectionKey(engine: EngineId, opts: { env?: NodeJS.ProcessEnv }): { name: string; key: string } {
  const env = opts.env ?? process.env;
  const name = engine === "claude-code" ? "claude" : "codex";
  const path = searchVariable(env, "PATH");
  const pathExt = searchVariable(env, "PATHEXT");
  return { name, key: [name, env.SHELL, path, pathExt, env.HOME, env.NVM_DIR, opts.env ? "injected" : "login"].join("\0") };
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
function version(command: string, env: NodeJS.ProcessEnv, expected?: EngineId): Promise<string | undefined> {
  return new Promise<string | undefined>((resolveVersion) => {
    execFile(
      command,
      ["--version"],
      { env, windowsHide: true, timeout: 5000, encoding: "utf8", maxBuffer: 64 * 1024 },
      (error, stdout, stderr) => {
        if (error) return resolveVersion(firstLine(stderr.trim() || stdout.trim() || error));
        if (expected) {
          const marker = expected === "codex" ? /\bcodex(?:-cli)?\b/i : /\bclaude code\b/i;
          if (!marker.test(stdout + "\n" + stderr)) return resolveVersion("unexpected CLI");
        }
        resolveVersion(undefined);
      },
    );
  }).catch(firstLine); // Synchronous spawn errors must not stop the search.
}
/** Preserve the selected launcher (including symlinks) across updates. Never interpret a shell command. */
export async function checkEngineCommand(engine: EngineId, command: string): Promise<EngineAvailability> {
  const label = engine === "codex" ? "Codex" : "Claude Code";
  const unavailable = { available: false, reason: `指定路径无法运行 ${label}，请重新选择或恢复自动查找。` };
  if (!isAbsolute(command) || /[\0\r\n]/.test(command)) return unavailable;
  const target = await executable(command);
  if (!target || (process.platform === "win32" && (!/\.exe$/i.test(command) || !/\.exe$/i.test(target)))) return unavailable;
  if (await version(command, engineCommandEnv(command, process.env), engine)) return unavailable;
  return { available: true, command };
}

async function lookup(name: string, env: NodeJS.ProcessEnv, injected: boolean): Promise<EngineAvailability> {
  const useHostPaths = !injected && process.platform !== "win32";
  const path = useHostPaths ? await loginPath(env) : undefined;
  // Terminal PATH is also a fallback when a GUI login shell has a stale installation first.
  const dirs = new Set([...(path ?? "").split(delimiter), ...(searchVariable(env, "PATH") ?? "").split(delimiter)].filter(Boolean));
  if (useHostPaths && name === "claude" && env.HOME && isAbsolute(env.HOME)) {
    dirs.add(join(env.HOME, ".local", "bin"));
  }
  const extensions = process.platform === "win32" ? (searchVariable(env, "PATHEXT") || ".COM;.EXE;.BAT;.CMD").split(";") : [""];
  const seen = new Set<string>();
  let firstError: string | undefined;
  for (const dir of dirs) {
    for (const extension of extensions) {
      const command = await executable(resolve(dir, name + extension));
      if (!command || seen.has(command)) continue;
      seen.add(command);
      if (process.platform === "win32" && /\.(cmd|bat)$/i.test(command)) {
        firstError ??= `无法直接启动批处理脚本，请将 ${name}.exe 加入 PATH`;
        continue;
      }
      const error = await version(command, env);
      if (!error) return { available: true, command };
      firstError ??= error;
    }
  }
  // A GUI launch may never load the interactive shell that selects Node. Keep explicitly supplied PATHs isolated.
  if (useHostPaths) {
    for (const bin of await nvmBins(env)) {
      const command = resolve(bin, name);
      if (!(await executable(command))) continue;
      // Keep the bin symlink: its real path is usually a JS file in lib/node_modules.
      const error = await version(command, engineCommandEnv(command, env));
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
