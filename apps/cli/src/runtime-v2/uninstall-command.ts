import { execFileSync } from "node:child_process";
import { lstat, readlink, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export async function runUninstallCommand(argv: readonly string[]): Promise<number> {
  if (argv.length === 1 && ["--help", "-h"].includes(argv[0]!)) {
    process.stdout.write("Usage: actspace-agent uninstall [--purge]\nStop and remove the service and command; --purge also deletes ~/.actspace data.\n");
    return 0;
  }
  if (argv.some(arg => arg !== "--purge") || argv.length > 1) throw new Error("Usage: actspace-agent uninstall [--purge]");
  if (process.platform !== "linux") throw new Error("Uninstall supports the Linux systemd installation only.");
  const home = homedir();
  const root = join(home, ".actspace");
  const system = process.getuid?.() === 0;
  const unit = system ? "/etc/systemd/system/actspace-agent.service" : join(home, ".config/systemd/user/actspace-agent.service");
  const flags = system ? [] : ["--user"];
  // Stop failures must not delete a running installation. Already removed units are idempotent.
  if (await lstat(unit).then(() => true, error => { if (error.code === "ENOENT") return false; throw error; })) {
    execFileSync("systemctl", [...flags, "disable", "--now", "actspace-agent.service"], { stdio: "inherit" });
    await rm(unit);
    execFileSync("systemctl", [...flags, "daemon-reload"], { stdio: "inherit" });
  }
  const link = join(home, ".local/bin/actspace-agent");
  const target = await readlink(link).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT" || error.code === "EINVAL") return undefined; throw error; });
  if (target === join(root, "actspace-agent")) await rm(link);
  if (argv.includes("--purge")) await rm(root, { recursive: true, force: true });
  process.stdout.write(argv.includes("--purge") ? "ActSpace service, command and data removed.\n" : `ActSpace service and command removed. Data retained in ${root}; use --purge to delete it.\n`);
  return 0;
}
