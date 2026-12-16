import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Pin the archive before unpacking. The backend verifies the executable independently before use.
const url = "https://registry.npmjs.org/@microsoft/mxc-sdk/-/mxc-sdk-1.2.0.tgz";
const integrity = "8WxW0V+vEEMhINVF5/qxKqIwSPk97QoqMRYHiFfTDp5MiFG1RUVPufFpik1elGchxxZQpYKe+8gqz2l8ZDTdAg==";
const digest = "9c2b91cee2a44e11b0b34a625effdbdfc241352385f720f2b309309289425f81";
const output = fileURLToPath(new URL("../dist/sandbox-components/win32-x64/", import.meta.url));
const temporary = await mkdtemp(join(tmpdir(), "actspace-mxc-"));
const archive = join(temporary, "mxc.tgz");
function run(name, args, timeout = 120_000) {
  const tool = process.platform === "win32" ? join(process.env.SystemRoot, "System32", name + ".exe") : name;
  execFileSync(tool, args, { windowsHide: true, timeout, stdio: "inherit" });
}
try {
  // Verify and extract the same private copy, including when supplied by an offline build.
  if (process.env.ACTSPACE_MXC_ARCHIVE) await copyFile(process.env.ACTSPACE_MXC_ARCHIVE, archive);
  else run("curl", ["--fail", "--silent", "--show-error", "--retry", "3", "--connect-timeout", "30", "--proto", "=https", "-o", archive, url], 600_000);
  if (createHash("sha512").update(await readFile(archive)).digest("base64") !== integrity) throw new Error("MXC archive integrity mismatch");
  const executable = "package/bin/x64/wxc-exec.exe";
  run("tar", ["-xzf", archive, "-C", temporary, executable, "package/LICENSE.md"]);
  const source = join(temporary, executable);
  if (createHash("sha256").update(await readFile(source)).digest("hex") !== digest) throw new Error("MXC executable integrity mismatch");
  await mkdir(output, { recursive: true });
  await copyFile(join(temporary, "package/LICENSE.md"), join(output, "LICENSE.md"));
  await copyFile(source, join(output, "wxc-exec.exe"));
  console.log("Verified Windows sandbox component and license in", output);
} finally {
  await rm(temporary, { recursive: true, force: true, maxRetries: 3 });
}
