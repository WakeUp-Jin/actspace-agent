import { execFileSync, spawnSync } from "node:child_process";
import { delimiter, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** Use Git for Windows directly, independent of .sh file associations and WSL.
 * Its bin/sh launcher prepends system utilities ahead of the install tests' fixtures.
 */
export function posixShell() {
  if (process.platform !== "win32") return { sh: "sh", bash: "bash", env: process.env };
  const gitExec = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim();
  const usrBin = resolve(gitExec, "../../../usr/bin");
  const env = { ...process.env };
  delete env.Path;
  env.PATH = [usrBin, resolve(gitExec, "../../bin"), process.env.PATH].join(delimiter);
  return { sh: join(usrBin, "sh.exe"), bash: join(usrBin, "bash.exe"), env };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { bash, env } = posixShell();
  const result = spawnSync(bash, process.argv.slice(2), { env, stdio: "inherit" });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
