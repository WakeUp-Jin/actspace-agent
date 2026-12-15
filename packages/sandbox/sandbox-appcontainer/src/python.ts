import { mkdir, opendir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { SandboxFilesystemPolicy } from "@actspace/sandbox/types";
import { Budget, checkName, inspect, inside, localPath, readSnapshot } from "./workspace-files.js";

// Only the Host's bundled runtime is a source. Neither the script nor its environment supplies a path.
export async function stagePython(shim: string, base: string, fs: SandboxFilesystemPolicy) {
  const root = dirname(dirname(localPath(shim)));
  if (shim !== join(root, "shim", "actspace-python.cmd")) throw new Error("Unexpected bundled Python shim.");
  const denied = [...fs.denyRead, ...fs.denyWrite];
  if (denied.some(path => inside(path, root) || inside(root, path)) || inside(root, base) || inside(base, root)) {
    throw new Error("AppContainer Python source overlaps a restricted path.");
  }
  const budget = new Budget();
  const required = new Set(["python.exe", "runtime.json", "shim/actspace-python.cmd", "Lib/encodings/__init__.py"]);
  const files: { from: string; to: string; relative: string }[] = [];
  async function collect(from: string, to: string, relative: string, depth: number) {
    budget.entry(depth);
    if (!(await inspect(from)).isDirectory()) throw new Error("Unexpected Python directory.");
    await mkdir(to);
    for await (const child of await opendir(from)) {
      const name = child.name;
      if (depth === 0 && !/^(?:python\.exe|python3\d*\.dll|vcruntime[\d_]+\.dll|Lib|DLLs|shim|runtime\.json)$/.test(name)) continue;
      if (name === "__pycache__" || name.toLowerCase() === ".git" || (relative === "shim" && name !== "actspace-python.cmd")) continue;
      checkName(name);
      const file = { from: join(from, name), to: join(to, name), relative: relative ? relative + "/" + name : name };
      if (child.isDirectory()) await collect(file.from, file.to, file.relative, depth + 1);
      else {
        budget.entry(depth + 1);
        files.push(file);
      }
    }
  }
  await collect(root, join(base, "python"), "", 0);
  // Bound open handles and peak memory. Wait for in-flight copies before disposing on failure.
  for (let offset = 0; offset < files.length; offset += 4) {
    const batch = await Promise.allSettled(files.slice(offset, offset + 4).map(async ({ from, to, relative }) => {
      const entry = await inspect(from);
      if (!entry.isFile()) throw new Error("Unexpected Python runtime file.");
      const { bytes } = await readSnapshot(from, entry, budget);
      if (relative === "runtime.json") {
        const manifest = JSON.parse(bytes.toString("utf8"));
        if (manifest.target !== "win-x64" || manifest.executable !== "python.exe" || manifest.shimDirectory !== "shim") {
          throw new Error("Unexpected bundled Python manifest.");
        }
      }
      await writeFile(to, bytes, { flag: "wx" });
      required.delete(relative);
    }));
    for (const result of batch) if (result.status === "rejected") throw result.reason;
  }
  if (required.size) throw new Error("Incomplete bundled Python.");
}
