import { existsSync, realpathSync, statSync } from "node:fs";
import { win32 } from "node:path";

// Resolve once per tool instance. Git for Windows normally exposes only Git\cmd
// on PATH; System32\bash.exe starts WSL and does not share the Windows cwd.
export function shellPath(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, exists = existsSync,
  resolveBash: (path: string) => string | undefined = installedBash): string | undefined {
  if (platform === "darwin") return "/bin/zsh";
  if (platform !== "win32") return "/bin/bash";
  const entries = (env.PATH ?? env.Path ?? "").split(";").map(dir => dir.replace(/^"|"$/g, ""));
  for (const dir of entries) {
    if (!win32.isAbsolute(dir) || !exists(win32.join(dir, "git.exe"))) continue;
    const bash = win32.resolve(dir, "..", "bin", "bash.exe");
    const installed = resolveBash(bash);
    if (installed) return installed;
  }
  for (const root of [env.ProgramFiles, env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, "Programs")]) {
    if (!root || !win32.isAbsolute(root)) continue;
    const bash = win32.join(root, "Git", "bin", "bash.exe");
    const installed = resolveBash(bash);
    if (installed) return installed;
  }
  return undefined;
}

// Resolve Host environment hints once. Never pass a relative path, a WSL shim
// or a link to another program to the process launcher.
function installedBash(candidate: string): string | undefined {
  if (!/^[a-z]:\\/i.test(candidate)) return;
  try {
    const path = realpathSync.native(candidate);
    if (/^[a-z]:\\.+\\bin\\bash\.exe$/i.test(path) && statSync(path).isFile()) return path;
  } catch { /* Missing or inaccessible Git installation. */ }
}
