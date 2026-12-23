import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
if (process.platform === "darwin") {
  const native = join(root, "packages/computer-use/computer-use-macos/native");
  const args = ["build", "--package-path", native, "-c", "release", "--product", "ActSpaceComputerUse"];
  execFileSync("swift", args, { stdio: "inherit" });
  const bin = execFileSync("swift", [...args, "--show-bin-path"], { encoding: "utf8" }).trim();
  const dir = join(process.argv[2] ? resolve(process.argv[2]) : join(root, "dist"), "computer-use");
  const output = join(dir, "ActSpaceComputerUse");
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(bin, "ActSpaceComputerUse"), output);
  chmodSync(output, 0o755);
  execFileSync("codesign", ["--force", "--sign", "-", "--timestamp=none", output], { stdio: "inherit" });
  execFileSync("codesign", ["--verify", "--strict", output]);
}
