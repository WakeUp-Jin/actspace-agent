import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "win32" || process.arch !== "x64") {
  throw new Error("AppContainer must be built on Windows x64.");
}

const compiler = join(process.env.windir ?? process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319/csc.exe");
const native = fileURLToPath(new URL("../packages/sandbox/sandbox-appcontainer/native/", import.meta.url));
const sources = (await readdir(native, { withFileTypes: true }))
  .filter(entry => entry.isFile() && entry.name.endsWith(".cs"))
  .map(entry => join(native, entry.name))
  .sort();
if (sources.length === 0) throw new Error("Missing AppContainer C# sources in " + native);

const output = fileURLToPath(new URL("../dist/sandbox-components/win32-x64/", import.meta.url));
await mkdir(output, { recursive: true });
// Compile separately so a failed build cannot hash an old executable or disturb MXC.
const temporary = await mkdtemp(join(output, ".appcontainer-"));
try {
  const executable = join(temporary, "appcontainer.exe");
  execFileSync(compiler, [
    "/nologo", "/codepage:65001", "/platform:x64", "/optimize+", "/out:" + executable, ...sources,
  ], { cwd: temporary, stdio: "inherit", windowsHide: true, timeout: 120_000 });
  const binary = await readFile(executable);
  if (!binary.length) throw new Error("AppContainer compiler returned an empty executable.");
  const digest = createHash("sha256").update(binary).digest("hex");
  await writeFile(executable + ".sha256", digest, "ascii");
  const target = join(output, "appcontainer.exe");
  await rename(executable, target);
  await rename(executable + ".sha256", target + ".sha256");
  console.log("Built AppContainer in", output);
} finally {
  await rm(temporary, { recursive: true, force: true, maxRetries: 3 });
}
