import { spawn } from "node:child_process";
import { join } from "node:path";

/** The packaged installer is also the upgrade path: same registry resolution and service restart. */
export async function runUpgradeCommand(argv: readonly string[]): Promise<number> {
  if (argv.length === 1 && ["--help", "-h"].includes(argv[0]!)) {
    process.stdout.write("Usage: actspace-agent upgrade\nInstall the latest version and restart the service.\n");
    return 0;
  }
  if (argv.length) throw new Error("Usage: actspace-agent upgrade");
  if (process.platform !== "linux") throw new Error("The installer supports Linux with glibc only.");
  const installer = join(__dirname, "../../scripts/install.sh");
  return new Promise((resolve, reject) => {
    const child = spawn("sh", [installer], { stdio: "inherit", env: process.env });
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  });
}
