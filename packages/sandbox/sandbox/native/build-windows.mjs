import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

async function build() {
  const dist = fileURLToPath(new URL("../dist/", import.meta.url));
  const compiler = join(process.env.windir ?? process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319/csc.exe");
  const source = fileURLToPath(new URL("WindowsJob.cs", import.meta.url));
  const name = "actspace-job.exe";
  const stamp = "actspace-job.json";
  const sourceHash = createHash("sha256").update(await readFile(source)).update(await readFile(new URL(import.meta.url))).digest("hex");
  const metadata = async dir => JSON.stringify({
    sourceHash, sha256: createHash("sha256").update(await readFile(join(dir, name))).digest("hex"),
  });
  // Windows locks a running executable. A typecheck or second dev launch must
  // not replace the same build while another session has a command in flight.
  try {
    if (await readFile(join(dist, stamp), "utf8") === await metadata(dist)) return;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  await mkdir(dist, { recursive: true });
  const stage = await mkdtemp(join(dist, ".job-"));
  try {
    execFileSync(compiler, ["/nologo", "/codepage:65001", "/platform:x64", "/optimize+", "/out:" + name, source],
      { cwd: stage, stdio: "inherit", windowsHide: true, timeout: 120_000 });
    await writeFile(join(stage, stamp), await metadata(stage));
    await rename(join(stage, name), join(dist, name));
    await rename(join(stage, stamp), join(dist, stamp));
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

if (process.platform === "win32" && process.arch === "x64") await build();
