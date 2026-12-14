import { existsSync } from "node:fs";
import { win32 } from "node:path";

// Resolve once per tool instance. Git for Windows normally exposes only Git\cmd
// on PATH; System32\bash.exe starts WSL and does not share the Windows cwd.
export function shellPath(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, exists = existsSync): string | undefined {
  if (platform === "darwin") return "/bin/zsh";
  if (platform !== "win32") return "/bin/bash";
  const entries = (env.PATH ?? env.Path ?? "").split(";").map(dir => dir.replace(/^"|"$/g, ""));
  for (const dir of entries) {
    if (!win32.isAbsolute(dir) || !exists(win32.join(dir, "git.exe"))) continue;
    const bash = win32.resolve(dir, "..", "bin", "bash.exe");
    if (exists(bash)) return bash;
  }
  for (const root of [env.ProgramFiles, env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, "Programs")]) {
    if (!root) continue;
    const bash = win32.join(root, "Git", "bin", "bash.exe");
    if (exists(bash)) return bash;
  }
  return undefined;
}
